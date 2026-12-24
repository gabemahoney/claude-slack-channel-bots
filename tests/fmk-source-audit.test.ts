import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { requireSupportedPersona } from './test-helpers/persona-config.ts'

test('SR8 failure retention uses only bounded queue slots after both token gates', () => {
  const load = readFileSync(join(import.meta.dir, 'integration/lib/membership-load.sh'), 'utf8')
  const body = load.match(/^membership_retain_failure_evidence\(\) \{[\s\S]*?^\}/m)?.[0]
  expect(body).toBeDefined()
  expect(body).toContain('target="${MEMBERSHIP_RESULTS_DIR:-/test-results}/${TEST_NAME}.sh.sr8-failure-${slot}.jsonl"')
  expect(body).toContain('while (( slot <= 64 ))')
  expect(body).toContain('[[ -e "$target" || -L "$target" ]] || break')
  expect(body).toContain('set -o noclobber')
  const rawGate = body!.indexOf('membership_evidence_token_check || return 1')
  const reduce = body!.indexOf('bun "${E}" reduce-failure-queues')
  const reducedGate = body!.indexOf('[[ "$(count_token_like "${reduced}"/*.jsonl)" == 0 ]] || return 1')
  const copy = body!.indexOf('cat "${reduced}/${key}.queue.jsonl" > "$target"')
  expect(rawGate).toBeGreaterThan(0); expect(reduce).toBeGreaterThan(rawGate)
  expect(reducedGate).toBeGreaterThan(reduce); expect(copy).toBeGreaterThan(reducedGate)
  const fixture = readFileSync(join(import.meta.dir, 'integration/fixtures/sr8-evidence.ts'), 'utf8')
  for (const removed of ['freeze-failure-log', 'first-server.jsonl', 'FIRST_STOP_LOG_END']) {
    expect(load).not.toContain(removed); expect(fixture).not.toContain(removed)
  }
})
/**
 * fmk-source-audit.test.ts — One source audit over every `src/` file (
 * removed identifiers and process-start
 * rule source half).
 *
 * `auditSources` is a pure scanner over (path, text) pairs: the tree case
 * reads every `.ts` file under `src/` (recursively) and every planted case
 * hands it one synthetic source, so both run the same code. Each file is
 * passed through `stripComments`; a rule that must not be satisfied by text
 * in a literal locates its call in `maskLiterals` of that code. Every rule is
 * a pattern over the code, never a line number, so code added to `src/`
 * later is checked by the same rules. Each finding names the file and the
 * rule:
 *
 * - `client-delete`: a `delete` call on the agent-director client (a receiver
 *   whose last segment ends in `client`, a `getClient()` call, the CLI's
 *   `deps` or a `director…` receiver), with any spacing, optional chaining or
 *   the bracket form; a `destroy` call on a `director…` receiver. A bare
 *   `.delete(` on any other receiver (a `Map` or `Set`) is no finding.
 * - `delete-helper`: any of the row-delete names, in code or a string.
 * - `finished-row-option`: `include_finished` or `include-finished` anywhere.
 * - `ad-label`: `ad_owner` or `ad_pane` anywhere (HO rev 17).
 * - `tmux-process-start`: a process start whose command is `tmux` (a literal
 *   in any quote style or an absolute path ending `/tmux`), including compound
 *   shell strings and `-c` scripts split by the shared source-audit helper:
 *   separators, substitutions, utility wrappers and nested shell command strings.
 *   The process starts checked are `spawn`, `spawnSync`, `exec`, `execSync`,
 *   `execFile`, `execFileSync` (bare, aliased on import, or on any receiver),
 *   the CLI's `spawnDaemon`, `Bun.spawn` and `Bun.spawnSync` (array and object
 *   forms) and `Bun.$` or `$` templates.
 * - `unlisted-process-start`: a process start whose command is not a literal
 *   and that `NON_LITERAL_STARTS` does not list (by file, callee and command
 *   expression). `stale-process-start-entry`: a listed entry that matches no
 *   start, so the list can never outlive its sites. An agent-director client
 *   method (`client.spawn(`) and a method `exec(` (a regex or a database) are
 *   no process start.
 * - `raw-tmux-subcommand`: `kill-session`, `has-session` or `start-server`
 * anywhere (HO C1, C18, C20).
 * - `removed-identifier`: any of the contract removed names, approver
 * seam names and ladder kill clock seam, in code or a string.
 * - `agent-ownership`: an exact cooked Agent-name string/template literal,
 *   or an Agent comparison, switch/case or membership/lookup decision,
 *   outside `agent-profiles.ts`. Uses the TypeScript parser on the original
 *   text, including types, keys and executable template substitutions.
 *
 * Log text naming tmux sub-commands (`tmux attach -t`) is no process start.
 *
 * A second audit, `byNameFindings`, reads every `src/` file and the
 * agent-director stub (`tests/test-helpers/agent-director-stub.ts`) with the
 * TypeScript parser, so text in strings and comments never counts, and finds
 * any recognition of a class the client declares by name rather than by class
 * The class names are read from the installed
 * client's namespace (every subclass of its `AgentDirectorError`, the three
 * Phase-1-only classes in `PHASE1_ONLY_ERR_NAMES` among them), never listed
 * here. A name is the literal, a constant holding it, or an element of a
 * collection of them; its rules are listed at `byNameFindings`. The only
 * by-name uses kept are `SANCTIONED_BY_NAME`'s (`ErrAmbiguousRequest` in the
 * click handler, `ErrPermissionRequestNotFound` in the client module, the
 * system-install classes in the version gate, the GONE names in the checked
 * kill's log label, and the stub's two base-error builders), each checked to
 * be a client class still used there by its rule; no file and no declaration
 * is exempt otherwise. The same rows pin each rule with a planted violation,
 * at a synthetic path or at a real kill, sanctioned site's or
 * `src/agent-director-errors.ts`'s path, and the allowed uses (the name
 * constants and `PHASE1_ONLY_ERR_NAMES`, `REQUIRED_ERR_NAMES` and the
 * catalogue check, log labels, the stub's builders on the class bindings, the
 * A-13 and `UnknownError` rows, and the sanctioned comparisons).
 *
 * A third audit, with the same parser, holds the three Phase-1-only classes
 * and ErrCantSend to the pinned client's own:
 *
 * - `phase1ReExportFindings`: `src/agent-director-errors.ts` re-exports
 *   each of them by its own name in an `export { … } from 'agent-director'`
 *   declaration (not type-only, not aliased); a local binding exported in its
 *   place, a type-only or renamed re-export, a re-export from another module
 *   or `export *` is a finding.
 * - `phase1ReadFindings`: no file in `src/` or `tests/test-helpers/` reads
 *   one from agent-director other than by a named import or re-export: a
 *   property or element read through the namespace (a typed optional cast,
 *   a copy, a default or `import x = require` binding, or a dynamic
 *   `import()` or `require()` included), a destructuring, a read the audit
 *   cannot name, or the namespace passed to a call
 *   (`agentDirectorValueReads` and `agentDirectorNamespaceArguments`,
 *   `tests/test-helpers/ad-value-reads.ts`).
 * - `phase1StandInFindings`: no file in `src/` or `tests/test-helpers/`
 *   declares a class extending `AgentDirectorError` (or a client class) that
 *   is named one of the audited classes: by its declaration, the variable or property
 *   it is bound to, or a `name` it is given (`this.name = …` or
 *   `Object.defineProperty(…, 'name', …)`), a name the audit cannot read
 *   counting as one.
 *
 * Each rule is pinned with flagged and allowed synthetic rows, then run over
 * the tree.
 *
 * A fourth, `phase1TypesFindings`, holds `src/ad-phase1-types.ts` to type
 * aliases and type-only agent-director imports, with no interface, object
 * type literal or mapped type, so it declares no field the client declares
 * it is pinned the same way.
 *
 * Source audits read only the repository and installed client. Legacy
 * contract regressions run extracted declarations in an inert bash child
 * under a temporary HOME; they never source the harness or execute AD/tmux.
 *
 * SPDX-License-Identifier: MIT
 */

import * as agentDirectorClient from 'agent-director'
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { pathToFileURL } from 'node:url'
import { Client as MCPClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'

// Light list rows must be narrowed before the start sweep can consume them.
// The pinned client's ListRow is the Light Row. The sweep may use only these
// fields, so a list answer from an older supported binary, which still
// carries Full Row fields, never feeds the sweep.
const LIGHT_LIST_FIELDS = new Set([
  'instance_id', 'state', 'displayed_state', 'parent_id', 'labels', 'agent',
  'family_state', 'state_changed_at', 'prompt_marker', 'integration_mode',
])
function sweepListTypeFindings(source: string): string[] {
  const file = ts.createSourceFile('sweep.ts', source, ts.ScriptTarget.Latest, true)
  const findings: string[] = []
  function visit(node: ts.Node): void {
    if (ts.isTypeReferenceNode(node) && node.typeName.getText(file) === 'ListRow') {
      const pick = node.parent
      if (!ts.isTypeReferenceNode(pick) || pick.typeName.getText(file) !== 'Pick' || pick.typeArguments?.[0] !== node) findings.push(node.getText(file))
      else {
        const keys = pick.typeArguments?.[1]
        for (const key of keys && ts.isUnionTypeNode(keys) ? keys.types : keys ? [keys] : []) {
          if (!ts.isLiteralTypeNode(key) || !ts.isStringLiteral(key.literal) || !LIGHT_LIST_FIELDS.has(key.literal.text)) findings.push(key.getText(file))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return findings
}

/** Resolve inferred row types against the pinned client, without compiling unrelated application code. */
function sweepListReadFindings(source: string): string[] {
  const filename = join(import.meta.dir, 'sweep-light-list-audit.ts')
  const text = "import type { Client, ListRow, GetResult } from 'agent-director'; declare function getClient(): Client;\n" + source
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [], skipLibCheck: true }
  const host = ts.createCompilerHost(options)
  const originalGetSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (path, languageVersion, onError, shouldCreateNewSourceFile) => path === filename
    ? ts.createSourceFile(path, text, languageVersion, true)
    : originalGetSourceFile(path, languageVersion, onError, shouldCreateNewSourceFile)
  const program = ts.createProgram([filename], options, host)
  const file = program.getSourceFile(filename)!
  const checker = program.getTypeChecker()
  const findings: string[] = []
  function isListRow(type: ts.Type): boolean {
    const present = checker.getNonNullableType(type)
    return present.getSymbol()?.getName() === 'ListRow' || (present.isUnionOrIntersection() && present.types.some(isListRow))
  }
  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined
      if ((key === undefined || !LIGHT_LIST_FIELDS.has(key)) && isListRow(checker.getTypeAtLocation(node.expression))) findings.push(node.getText(file))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return findings
}

function startSweepSource(): string {
  const source = readFileSync(join(import.meta.dir, '../src/session-manager.ts'), 'utf8')
  const start = source.indexOf('function emptySweepResult(')
  const end = source.indexOf('// startupSessionManager', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('start sweep consumes narrowed Light Rows, never dropped fields from ListRow', () => {
  test('the sweep has no raw ListRow or dropped Pick key', () => {
    expect(sweepListTypeFindings(startSweepSource())).toEqual([])
  })

  test('the real sweep has no inferred dropped-field read from list', () => {
    expect(sweepListReadFindings(startSweepSource())).toEqual([])
  })

  test.each([
    'const inferred = r.spawns[0]!; void inferred.cwd',
    'for (const inferred of r.spawns) void inferred.tmux_session_name',
    'const inferredRows = r.spawns; void inferredRows[0]!["liveness_note"]',
  ])('flags an inferred list-row read planted in the real sweep: %s', (violation) => {
    const source = startSweepSource()
    const planted = source.replace('listed = r.spawns', `listed = r.spawns; ${violation}`)
    expect(planted).not.toBe(source)
    expect(sweepListReadFindings(planted)).toHaveLength(1)
  })

  test('the same cwd field read from an inferred get result passes', () => {
    const source = startSweepSource().replace('listed = r.spawns', 'listed = r.spawns; const full = await client.get({ instance_id: r.spawns[0]!.instance_id }); void full.cwd')
    expect(sweepListReadFindings(source)).toEqual([])
  })

  test.each([
    'cwd', 'tmux_session_name', 'relay_mode', 'process_liveness', 'confirmations',
    'idle_screen_availability', 'started_at', 'last_seen_at', 'ended_at',
    'launch_started_at', 'liveness_note', 'liveness_checked_at', 'liveness_source',
    'permission_requests', 'agent_defaults',
  ])('rejects dropped field %s, both directly and in a projection', (field) => {
    expect(sweepListTypeFindings(`function sweep(row: ListRow) { return row.${field} }`)).toHaveLength(1)
    expect(sweepListTypeFindings(`type Light = Pick<ListRow, 'instance_id' | '${field}'>`)).toHaveLength(1)
  })

  test('permits Light Row keys and independently typed Full Row details', () => {
    expect(sweepListTypeFindings("type Light = Pick<ListRow, 'instance_id' | 'state' | 'labels'>; type SweepRow = Light & Pick<GetResult, 'cwd' | 'tmux_session_name'>")).toEqual([])
  })
})
import type { PersonaConfigInput } from '../src/config.ts'
import { createSharedChannelAuthority } from '../src/shared-channels.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { abandonMessageTermsIn } from './test-helpers/abandon-message-terms.ts'
import { clearLatchTermsIn } from './test-helpers/clear-latch-terms.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { isProcessStopped } from './test-helpers/descendant-exit.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { textHash } from './integration/fixtures/stub-submission-audit.ts'
import { _assignFixture, configBytes, fixtureThreadHybridSince, makeSharedAuthority, readSharedState } from './test-helpers/shared-channels.ts'

import { AD_ERROR_CLASS_CONFIG, AD_ERROR_CLASS_CONFLICT, AD_ERROR_CLASS_UNAVAILABLE, AD_ERROR_CLASS_UNCLASSIFIED, AD_ERROR_CLASS_UNUSABLE_NAME, classifyAdError, LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE, launchTimeoutFormOf } from '../src/ad-error-class.ts'
import { LAUNCH_TIMEOUT_PHRASE } from '../src/ad-description-phrases.ts'
import { AD_CALL_TRIES, AD_CALL_TRY_SPACING_MS } from '../src/ad-call-tries.ts'
import { LAUNCH_CALL_END_LAUNCH_TIMEOUT, launchCallWindowOf, thisLaunchRowOf } from '../src/session-manager.ts'
import { collided, makeRecoveryHarness, personaRow } from './test-helpers/recovery-harness.ts'
import { adConfigMalformedOnset } from '../src/outage-state.ts'
import { PANE_READ_GONE, paneReadFailureOf } from '../src/pane-read.ts'

import { AD_TMUX_TABLE } from '../src/ad-settings.ts'
import { CODEX_BOTS_FLOOR_VERSION, meetsCodexBotsFloor, buildBelowAgentDeliveryFloorMessage, buildBelowCodexBotsFloorMessage, AGENT_DELIVERY_FLOOR_VERSION, meetsAgentDeliveryFloor, buildSystemInstallTooOldMessage, compareAdVersions, FOUND_BY_RUNTIME_RECHECK, FOUND_BY_STARTUP_CHECK, meetsPhase1Floor, PHASE1_FLOOR_VERSION } from '../src/ad-version-gate.ts'
import { PHASE1_ONLY_ERR_NAMES } from '../src/agent-director-errors.ts'
import { decideLatchRecheckProbe, LATCH_CASE_OWN_ID, latchRecheckRoundLine, RECHECK_VERDICT_CLEARED, recogniseConflictCase } from '../src/conflict-latch.ts'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
import { percentile } from './integration/fixtures/transcript-receipts.ts'
import { renderInstallSkillInstructions } from '../src/install-skill-pointer.ts'
import { AD_NS, AGENT_DIRECTOR_MODULE, agentDirectorNamespaceArguments, agentDirectorValueReads, finding, moduleLoadOf } from './test-helpers/ad-value-reads.ts'
import { CLIENT_MIN_VERSION } from './test-helpers/agent-director-versions.ts'
import {
  balancedAfter,
  callArguments,
  DELETE_HELPERS,
  maskLiterals,
  REMOVED_IDENTIFIERS,
  runtimeSpecifiers,
  SOURCE_WORD_RULES,
  shellCommandArgv,
  shellCommands,
  sourceShellLiteral,
  splitTopLevel,
  stripComments,
} from './test-helpers/source-audit.ts'

describe('image recovery fixture import boundary', () => {
  const testsRoot = resolve(import.meta.dir)
  const entry = resolve(testsRoot, 'integration/fixtures/real-case-assertions.ts')

  // Images copy tests/ independently of the installed package. Follow only
  // this fixture's static runtime imports/re-exports; package code is loaded
  // dynamically through CSCB_PKG_DIR. Type-only imports load nothing.
  function inventory(read: (file: string) => string = file => readFileSync(file, 'utf8')) {
    const modules = new Map<string, string>(), outside: string[] = [], pending = [entry]
    for (const file of pending) {
      if (modules.has(file)) continue
      const source = read(file)
      modules.set(file, source)
      const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
      const declarations = parsed.statements.filter(node => ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      const imports = runtimeSpecifiers(stripComments(declarations.map(node => node.getText(parsed)).join('\n')))
      for (const specifier of imports) {
        if (specifier.startsWith('node:')) continue
        const target = resolve(dirname(file), specifier)
        if ((!specifier.startsWith('.') && !specifier.startsWith('/')) || !target.startsWith(testsRoot + '/')) {
          outside.push(`${relative(testsRoot, file)} -> ${specifier}`)
        } else pending.push(target)
      }
    }
    return { modules, outside }
  }

  test('static imports stay within tests', () => {
    expect(inventory().outside).toEqual([])
  })

  test.each(['integration/fixtures/real-case-assertions.ts', 'integration/fixtures/busy-proof.ts'])(
    'rejects a planted sibling-src import in a synthetic copy of %s', file => {
      const copy = new Map(inventory().modules), target = resolve(testsRoot, file)
      expect(copy.has(target)).toBe(true)
      copy.set(target, copy.get(target)! + "\nimport { CLAUDE_PROFILE } from '../../../src/agent-profiles.ts'\n")
      const result = inventory(path => {
        const source = copy.get(path)
        if (source === undefined) throw new Error(`missing synthetic fixture: ${path}`)
        return source
      })
      expect(result.outside).toEqual([`${file} -> ../../../src/agent-profiles.ts`])
    },
  )
})

// ---------------------------------------------------------------------------
// The scanner
// ---------------------------------------------------------------------------

// Decision 4: units reach the src-free population builders through the one
// Thread Memory helper; only the image evidence adapter loads them directly.
// Read syntax, including re-exports and dynamic loads, without importing it.
function populationEntryFindings(file: string, source: string): string[] {
  // Shell can pass the path through a variable to bun -e's dynamic import.
  // No shell entry is sanctioned, so even naming that module is a finding.
  if (file.endsWith('.sh')) return source.split('\n').flatMap((line, i) =>
    !/^\s*#/.test(line) && /(?:^|\/)thread-populations(?:\.ts)?(?:["'`]|$)/.test(line)
      ? [`${file}:${i + 1}: population-builder-entry`] : [])
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const findings: string[] = []
  const root = resolve(import.meta.dir, '..')
  const target = join(root, 'tests/test-helpers/thread-populations.ts')
  // shared-channels.ts loads only the pure channel builder that channelPopulation delegates to.
  const allowed = ['tests/test-helpers/thread-memory.ts', 'tests/test-helpers/shared-channels.ts', 'tests/integration/fixtures/sr8-evidence.ts']
  const visit = (node: ts.Node) => {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression :
      ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined
    const name = specifier && ts.isStringLiteralLike(specifier) ? specifier.text : moduleLoadOf(node)
    if (name && resolve(dirname(join(root, file)), name).replace(/(?:\.[cm]?[jt]sx?)?$/, '.ts') === target
      && !allowed.includes(file)) findings.push(`${file}:${finding(sf, node, 'population-builder-entry')}`)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return findings
}

describe('SR-8 population builder entry rule', () => {
  test('only thread-memory, shared-channels and sr8-evidence load thread-populations in the tests tree', () => {
    const files = (readdirSync(import.meta.dir, { recursive: true }) as string[])
      .filter(file => /\.(?:[cm]?[jt]sx?|sh)$/.test(file))
    const findings = files.flatMap(file => populationEntryFindings(`tests/${file}`, readFileSync(join(import.meta.dir, file), 'utf8')))
    expect(findings).toEqual([])
  })
  test.each([
    "import { populationJoins } from './test-helpers/thread-populations.ts'",
    "export * from './test-helpers/thread-populations.ts'",
    "const p = import('./test-helpers/thread-populations.ts')",
    "const p = require('./test-helpers/thread-populations')",
    "import p = require('./test-helpers/thread-populations.ts')",
    "type P = import('./test-helpers/thread-populations.ts').PopulationJoin",
  ])('rejects a direct unit entry: %s', source => {
    expect(populationEntryFindings('tests/planted.test.ts', source)).toHaveLength(1)
  })
  test('rejects another integration loader and ignores comments and strings', () => {
    expect(populationEntryFindings('tests/integration/fixtures/planted.ts', "await import('../../test-helpers/thread-populations.ts')")).toHaveLength(1)
    expect(populationEntryFindings('tests/planted.test.ts', "// import './test-helpers/thread-populations.ts'\nconst documentation = \"import('./test-helpers/thread-populations.ts')\"")).toEqual([])
    expect(populationEntryFindings('tests/integration/planted.sh', 'POPULATIONS="${SCENARIO_FIXTURES}/../../test-helpers/thread-populations.ts"')).toHaveLength(1)
    expect(populationEntryFindings('tests/integration/planted.sh', '# See /thread-populations.ts')).toEqual([])
  })
})

type Rule =
  | 'client-delete'
  | 'delete-helper'
  | 'finished-row-option'
  | 'ad-label'
  | 'tmux-process-start'
  | 'unlisted-process-start'
  | 'stale-process-start-entry'
  | 'raw-tmux-subcommand'
  | 'removed-identifier'
  | 'agent-ownership'

interface Finding {
  readonly file: string
  readonly rule: Rule
  /** The offending text, for the failure message only. */
  readonly at: string
}

/** A `src/` process start whose command is not a literal, listed with why it starts no tmux. */
interface NonLiteralStart {
  /** The file, relative to `src/`. */
  readonly file: string
  /** The callee as written, whitespace and optional chaining removed (`deps.spawnSync`). */
  readonly callee: string
  /** The command expression as written, whitespace removed (`process.execPath`). */
  readonly command: string
  readonly reason: string
}

// DELETE_HELPERS, REMOVED_IDENTIFIERS and the word rules (`SOURCE_WORD_RULES`)
// live in tests/test-helpers/source-audit.ts, so tests/shipped-docs.test.ts
// reads the same lists over the architecture doc and the engineering guide.

/** Callees that start a process (the CLI's `spawnDaemon` dependency included). */
const START_NAMES = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'spawnDaemon'])

/** Modules whose start functions and `$` count as process starts. */
const PROCESS_MODULE = /^(?:(?:node:)?child_process|bun)$/

const WORD_RULES: ReadonlyArray<readonly [Rule, RegExp]> = SOURCE_WORD_RULES

// The installed client's documented names, not CSCB's supported profiles.
const AUDITED_AGENT_NAMES = new Set(['claude', 'codex', 'cursor'])
const AGENT_RULE_OWNER = 'agent-profiles.ts' // paths in auditSources are relative to src/

/** A reference's final name, including cooked bracket keys and optional access. */
function agentMemberName(expr: ts.Expression): string | undefined {
  const inner = unwrap(expr)
  return ts.isElementAccessExpression(inner) ? literalOf(unwrap(inner.argumentExpression)) : memberName(inner)
}

const isAgentRead = (expr: ts.Expression): boolean => agentMemberName(expr) === 'agent'

/** Only syntax decisions, never raw reads, declarations or pass-through assignments. */
function isAgentDecision(node: ts.Node): boolean {
  if (ts.isBinaryExpression(node)) {
    return (EQUALITY_OPERATORS.has(node.operatorToken.kind) || node.operatorToken.kind === ts.SyntaxKind.InKeyword)
      && (isAgentRead(node.left) || isAgentRead(node.right))
  }
  if (ts.isSwitchStatement(node) || ts.isCaseClause(node)) return isAgentRead(node.expression)
  if (ts.isElementAccessExpression(node)) return isAgentRead(node.argumentExpression)
  if (!ts.isCallExpression(node)) return false
  const callee = unwrap(node.expression)
  const method = agentMemberName(callee) ?? ''
  if (!LOOKUP_METHODS.includes(method) && method !== 'hasOwn' && method !== 'hasOwnProperty') return false
  return node.arguments.some(isAgentRead)
    || ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) && isAgentRead(callee.expression))
}

/** Kept inside the one audit: only its Agent rule has a module allowance. */
function agentOwnershipFindings(file: string, text: string): Finding[] {
  if (file === AGENT_RULE_OWNER) return []
  const source = parseSource(file, text)
  const findings: Finding[] = []
  forEachNode(source, (node) => {
    if (!AUDITED_AGENT_NAMES.has(literalOf(node) ?? '') && !isAgentDecision(node)) return
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    findings.push({ file, rule: 'agent-ownership', at: `${line}: ${node.getText(source).replace(/\s+/g, ' ').slice(0, 120)}` })
  })
  return findings
}

const squash = (text: string): string => text.replace(/\s+/g, '').replace(/\?\./g, '.')

/**
 * The member chain that ends `before` (`this.client`, `getClient()`), with
 * whitespace and optional chaining removed; `<expr>` when it ends in some
 * other expression (a call with arguments, an index, a regex literal).
 */
function chainEnding(before: string): string {
  const m = /(?<![\w$])((?:[\w$]+(?:\s*\(\s*\))?\s*\??\.\s*)*[\w$]+(?:\s*\(\s*\))?)\s*$/.exec(before.slice(-300))
  return m ? squash(m[1]!) : '<expr>'
}

/** The receiver of the member call whose name starts at `at` in `mask`, or undefined for a bare call. */
function receiverOf(mask: string, at: number): string | undefined {
  const before = mask.slice(Math.max(0, at - 300), at).trimEnd()
  if (!before.endsWith('.')) return undefined
  return chainEnding(before.slice(0, before.endsWith('?.') ? -2 : -1))
}

const lastSegment = (receiver: string): string => receiver.split('.').at(-1)!
const isClientReceiver = (receiver: string): boolean => /client$/i.test(lastSegment(receiver)) || lastSegment(receiver) === 'getClient()'

/** Decoded shell text; retain every template span and a separate inventory head. */
const literalText = (expr: string): ReturnType<typeof sourceShellLiteral> => {
  const literal = sourceShellLiteral(expr)
  return literal?.end === expr.length ? literal : undefined
}

/** The command word of a command line: its first word past any `NAME=value` assignments, or undefined when that word is not all literal. */
function commandWordOf(literal: { text: string; whole: boolean }): string | undefined {
  const text = 'leading' in literal ? String(literal.leading) : literal.text
  const m = /^\s*(?:[A-Za-z_]\w*=\S*\s+)*(\S*)(\s|$)/.exec(text)!
  return m[2] !== '' || literal.whole ? m[1]! : undefined
}

/** The command word of the expression `expr` (a literal), or undefined when it is not a literal. */
const commandWord = (expr: string): string | undefined => {
  const literal = literalText(expr)
  return literal && commandWordOf(literal)
}

const isTmux = (word: string): boolean => word === 'tmux' || word.endsWith('/tmux')

/** The elements of the array literal `expr`, or undefined when it is none. */
const arrayElements = (expr: string): string[] | undefined => (/^\[[\s\S]*\]$/.test(expr) ? splitTopLevel(expr.slice(1, -1), true) : undefined)

/**
 * A start's command expression and the argv expressions after it, from its
 * call arguments: `(cmd, [args])`, `([cmd, …args])` or `({ cmd: [cmd, …args] })`.
 * Undefined for an object argument with no `cmd` (an agent-director call's params).
 */
function commandOf(args: string[]): { command: string; argv: string[] } | undefined {
  const first = args[0] ?? ''
  let elements = arrayElements(first)
  if (!elements && first.startsWith('{')) {
    const cmd = splitTopLevel(first.slice(1, -1), true)
      .map((p) => /^cmd(?:\s*:\s*([\s\S]*))?$/.exec(p))
      .find((m) => m)
    if (!cmd) return undefined
    const value = cmd[1] ?? 'cmd'
    elements = arrayElements(value) ?? [value]
  }
  if (elements) return { command: elements[0] ?? '', argv: elements.slice(1) }
  return { command: first, argv: arrayElements(args[1] ?? '') ?? [] }
}

/** How a file imports the process-start modules: local aliases of a start name or `$`, and namespace or default bindings. */
function processImports(code: string): { aliases: Map<string, string>; namespaces: Set<string> } {
  const aliases = new Map<string, string>()
  const namespaces = new Set(['Bun'])
  for (const m of code.matchAll(/\bimport\s+(?!type\b)([^'";]*?)\s*from\s*(['"])([^'"]+)\2/g)) {
    if (!PROCESS_MODULE.test(m[3]!)) continue
    const clause = m[1]!
    const ns = /\*\s*as\s+([\w$]+)/.exec(clause)?.[1] ?? /^([\w$]+)\s*(?:,|$)/.exec(clause)?.[1]
    if (ns) namespaces.add(ns)
    const named = /\{([^}]*)\}/.exec(clause)?.[1] ?? ''
    for (const spec of splitTopLevel(named)) {
      const s = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(spec)
      if (s && !spec.startsWith('type ') && (START_NAMES.has(s[1]!) || s[1] === '$')) aliases.set(s[2] ?? s[1]!, s[1]!)
    }
  }
  return { aliases, namespaces }
}

/**
 * One process start found in a file: its callee, its command expression (or
 * a shell `-c` script's) and whether it is tracked (a start whose non-literal
 * command must be listed).
 */
interface Start {
  readonly callee: string
  readonly command: string
  readonly tracked: boolean
  /** Decoded static template spans with opaque interpolation words. */
  readonly shell?: string
}

/** Every call and tagged template in `code` that may start a process. */
function startsIn(code: string, mask: string): Start[] {
  const { aliases, namespaces } = processImports(code)
  const starts: Start[] = []
  const names = [...START_NAMES, ...[...aliases].filter(([, imported]) => START_NAMES.has(imported)).map(([local]) => local)]
  for (const m of mask.matchAll(new RegExp(`(?<![\\w$])(${names.map((n) => n.replace('$', '\\$')).join('|')})\\s*\\(`, 'g'))) {
    const name = m[1]!
    const receiver = receiverOf(mask, m.index)
    if (receiver === undefined && /\bfunction\s*\*?\s*$/.test(mask.slice(Math.max(0, m.index - 40), m.index))) continue
    let args: string[]
    try {
      args = splitTopLevel(callArguments(code, m.index), true)
    } catch {
      args = ['<unparsed>']
    }
    if (/^[\w$]+\s*\??\s*:/.test(args[0] ?? '')) continue // a declaration's typed parameter, not a call
    const tracked = receiver === undefined || namespaces.has(receiver) || (name !== 'exec' && !isClientReceiver(receiver))
    const call = commandOf(args) ?? (tracked ? { command: args[0] ?? '', argv: [] } : undefined)
    if (!call) continue
    const callee = receiver === undefined ? name : `${receiver}.${name}`
    starts.push({ callee, command: call.command, tracked })
    call.argv.forEach((arg, i) => {
      const flag = literalText(arg)
      if (flag?.whole && /^-[A-Za-z]*c[A-Za-z]*$/.test(flag.text) && i + 1 < call.argv.length) starts.push({ callee, command: call.argv[i + 1]!, tracked })
    })
  }
  const tags = ['\\$', ...[...aliases].filter(([, imported]) => imported === '$').map(([local]) => local.replace('$', '\\$'))]
  for (const m of mask.matchAll(new RegExp(`(?<![\\w$])((?:[\\w$]+\\s*\\.\\s*)?)(${tags.join('|')})(?![\\w$])`, 'g'))) {
    let tick = m.index + m[0].length
    while (/\s/.test(code[tick] ?? '')) tick++
    if (code[tick] !== '`') continue
    const receiver = m[1] ? squash(m[1]).slice(0, -1) : undefined
    if (receiver !== undefined && (!namespaces.has(receiver) || m[2] !== '$')) continue
    const literal = sourceShellLiteral(code, tick)
    if (!literal) continue
    const word = commandWordOf(literal)
    // Preserve the existing inventory key for a nonliteral template head.
    const body = code.slice(tick + 1, literal.end - 1)
    const command = word !== undefined ? JSON.stringify(word) : body.slice(0, body.indexOf('}') + 1)
    starts.push({ callee: receiver === undefined ? m[2]! : `${receiver}.$`, command, tracked: true, shell: literal.text })
  }
  return starts
}

/**
 * The findings for `files` ([path relative to `src/`, source text]) against
 * the closed list `listed` of non-literal process starts. An entry that
 * matches no start in `files` is itself a finding.
 */
function auditSources(files: ReadonlyArray<readonly [string, string]>, listed: readonly NonLiteralStart[]): Finding[] {
  const findings: Finding[] = []
  const used = new Set<NonLiteralStart>()
  for (const [file, text] of files) {
    const code = stripComments(text)
    const mask = maskLiterals(code)
    const add = (rule: Rule, at: string): void => {
      findings.push({ file, rule, at })
    }
    for (const [rule, re] of WORD_RULES) for (const m of code.matchAll(re)) add(rule, m[0])
    findings.push(...agentOwnershipFindings(file, text))

    for (const m of mask.matchAll(/(?<![\w$])(delete|destroy)\s*(?:\?\.\s*)?\(/g)) {
      const receiver = receiverOf(mask, m.index)
      if (receiver !== undefined && isDeleteReceiver(receiver, m[1]!)) add('client-delete', `${receiver}.${m[1]}(`)
    }
    for (const m of code.matchAll(/(?:\?\.)?\s*\[\s*(['"`])(delete|destroy)\1\s*\]\s*(?:\?\.\s*)?\(/g)) {
      const bracket = m.index + m[0].indexOf('[')
      if (mask[bracket] !== '[') continue // inside a literal
      const receiver = chainEnding(mask.slice(0, m.index))
      if (isDeleteReceiver(receiver, m[2]!)) add('client-delete', `${receiver}[${m[2]}](`)
    }

    for (const start of startsIn(code, mask)) {
      const word = commandWord(start.command)
      const literal = literalText(start.command)
      const shell = start.shell ?? literal?.text
      const shellTmux = shell !== undefined && shellCommands(shell).some(command =>
        /^(?:['"])?(?:\/\S*\/)?tmux(?:['"])?(?:\s|$)/.test(command))
      if ((word !== undefined && isTmux(word)) || shellTmux) {
        add('tmux-process-start', `${start.callee}(${start.command})`)
      }
      if (word !== undefined) continue
      if (!start.tracked) continue
      const entry = listed.find((e) => e.file === file && e.callee === start.callee && e.command === squash(start.command))
      if (entry) used.add(entry)
      else add('unlisted-process-start', `${start.callee}(${start.command})`)
    }
  }
  for (const entry of listed) {
    if (!used.has(entry)) findings.push({ file: entry.file, rule: 'stale-process-start-entry', at: `${entry.callee}(${entry.command})` })
  }
  return findings
}

/** Whether `verb` on `receiver` is an agent-director delete: `delete` on the client or the CLI's director ops, `destroy` on a director. */
function isDeleteReceiver(receiver: string, verb: string): boolean {
  const last = lastSegment(receiver)
  if (verb === 'destroy') return /^director/i.test(last)
  return isClientReceiver(receiver) || last === 'deps' || /^director/i.test(last)
}

/**
 * The `src/` process starts whose command is not a literal (closed list, by
 * file, callee and command expression; never a line number). None starts tmux.
 */
const NON_LITERAL_STARTS: readonly NonLiteralStart[] = [
  {
    file: 'cli.ts',
    callee: 'deps.spawnDaemon',
    command: 'process.execPath',
    reason: '`start`: the Bun runtime re-running cli.ts `start` as the detached server daemon',
  },
  {
    file: 'cli.ts',
    callee: 'deps.spawnSync',
    command: 'process.execPath',
    reason: '`clean_restart`: stopping and then starting the server through its own CLI under the Bun runtime',
  },
  {
    file: 'cli.ts',
    callee: 'spawnSync',
    command: 'cmd',
    reason: 'the real CliDeps.spawnSync behind deps.spawnSync, whose callers pass process.execPath (listed above)',
  },
  {
    file: 'cli.ts',
    callee: 'spawn',
    command: 'cmd',
    reason: 'the real CliDeps.spawnDaemon behind deps.spawnDaemon, whose caller passes process.execPath (listed above)',
  },
]

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

const SRC_DIR = join(import.meta.dir, '..', 'src')

/** Every `.ts` file under a source root, recursively: [relative path, text]. */
function readSourceFiles(root: string): ReadonlyArray<readonly [string, string]> {
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => [name, readFileSync(join(root, name), 'utf-8')] as const)
}

const SRC_FILES = readSourceFiles(SRC_DIR)

describe('one source audit over every src/ file', () => {
  test('the real src/ has no finding, every listed non-literal start among them', () => {
    expect(SRC_FILES.map(([name]) => name)).toEqual(expect.arrayContaining(['cli.ts', 'session-manager.ts', 'server.ts', 'reply-reminder.ts', AGENT_RULE_OWNER,
      'busy-send-timing.ts', 'ad-busy-send-types.ts', 'covered-delivery-view.ts', 'delivery-call-budget.ts', 'clean-restart-intent.ts', 'delivery-shutdown.ts']))
    expect(auditSources(SRC_FILES, NON_LITERAL_STARTS)).toEqual([])
  })

  test('recursive discovery audits a new nested source, even one with the owner basename', () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-source-audit-'))
    const file = 'new/nested/agent-profiles.ts'
    try {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), 'const changed = before.agent !== after.agent')
      const discovered = readSourceFiles(root)
      expect(discovered.map(([name]) => name)).toEqual([file])
      expect(auditSources(discovered, []).map(({ file, rule }) => ({ file, rule }))).toEqual([{ file, rule: 'agent-ownership' }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// Planted violations and negative controls
// ---------------------------------------------------------------------------

/** Inert wrapper regressions use the real audit through all three shell carriers. */
function wrapperSources(scripts: readonly string[]): Array<readonly [string, string]> {
  return scripts.flatMap(script => [
    [`wrapper exec ${script}`, `exec(${JSON.stringify(script)})`] as const,
    [`wrapper shell ${script}`, `spawn('sh', ['-c', ${JSON.stringify(script)}])`] as const,
    [`wrapper template ${script}`, 'await Bun.$`' + script + '`'] as const,
  ])
}

const WRAPPER_GAPS = [
  'ionice -c 3 tmux ls', 'chrt 1 tmux ls', 'taskset 1 tmux ls',
  'flock /tmp/cscb-audit-lock tmux ls', 'runuser -u root -- tmux ls', "su -c 'tmux ls'",
  'time --fo %e tmux ls', 'time --out file tmux ls', 'nice --adj 5 tmux ls',
  'timeout --sig TERM 2 tmux ls', 'timeout --kill 1 2 tmux ls',
  'xargs --arg-f file tmux ls', 'xargs --del x tmux ls', 'xargs --max-a 1 tmux ls',
  'xargs --max-p 1 tmux ls', 'xargs --max-c 128 tmux ls', 'xargs --process-s SLOT tmux ls',
  'env --uns NAME tmux ls', 'env --chd /tmp tmux ls', 'env --arg name tmux ls',
  'sudo --us root tmux ls', 'sudo --gr wheel tmux ls', 'sudo --ho h tmux ls',
  'sudo --prom p tmux ls', 'sudo --chd /tmp tmux ls', 'sudo --chr /x tmux ls',
  'sudo --close 3 tmux ls', 'sudo --command-t 5 tmux ls', 'sudo --ro r tmux ls',
  'sudo --ty t tmux ls', "env --spl 'tmux ls'", "env --spl='tmux ls'",
]

/** [what is planted, the synthetic source (one line), the one rule it breaks]. */
const PLANTED: ReadonlyArray<readonly [string, string, Rule]> = [
  // Exact cooked Agent literals: all positions, not just values or comparisons.
  ['Agent single-quoted value', "const selected = 'claude'", 'agent-ownership'],
  ['Agent double-quoted value', 'const selected = "codex"', 'agent-ownership'],
  ['Agent no-substitution template', 'const selected = `cursor`', 'agent-ownership'],
  ['Agent escaped string', 'const selected = "cl\\u0061ude"', 'agent-ownership'],
  ['Agent escaped template', 'const selected = `co\\x64ex`', 'agent-ownership'],
  ['Agent code-point escape', 'const selected = "\\u{63}ursor"', 'agent-ownership'],
  ['Agent literal type', 'type Selected = "claude"', 'agent-ownership'],
  ['Agent union member', 'type Selected = "codex" | undefined', 'agent-ownership'],
  ['Agent property key', 'const handlers = { "cursor": handler }', 'agent-ownership'],
  ['Agent computed property key', 'const handlers = { [`claude`]: handler }', 'agent-ownership'],
  ['Agent type property key', 'interface Handlers { "codex": Handler }', 'agent-ownership'],
  ['Agent literal case label', 'switch (value) { case "cursor": break }', 'agent-ownership'],
  ['Agent literal comparison operand', 'const match = value === "claude"', 'agent-ownership'],
  ['Agent literal on left of comparison', 'const match = "codex" !== value', 'agent-ownership'],
  ['pagination Object.hasOwn exact literal', 'Object.hasOwn(args, "cursor")', 'agent-ownership'],
  ['pagination in exact literal', 'const supplied = "cursor" in args', 'agent-ownership'],
  ['pagination element exact literal', 'const next = args["cursor"]', 'agent-ownership'],
  ['pagination optional element exact literal', 'const next = args?.[`cursor`]', 'agent-ownership'],
  ['Agent literal in executable template interpolation', 'const text = `selected: ${"claude"}`', 'agent-ownership'],
  ['Agent literal in nested template interpolation', 'const text = `outer ${`inner ${"codex"}`}`', 'agent-ownership'],
  // No name literal is needed for Agent decisions. Each operator and access form is pinned.
  ['Agent bare strict equality to constant', 'const match = agent === DEFAULT_AGENT', 'agent-ownership'],
  ['Agent property strict inequality', 'const changed = before.agent !== after.agent', 'agent-ownership'],
  ['Agent optional loose equality on right', 'const match = DEFAULT_AGENT == row?.agent', 'agent-ownership'],
  ['Agent bracket loose inequality on right', 'const match = DEFAULT_AGENT != row["agent"]', 'agent-ownership'],
  ['Agent optional bracket comparison to profile', 'const match = row?.[`agent`] === CLAUDE_PROFILE.agent', 'agent-ownership'],
  ['Agent escaped bracket key', 'const match = row["a\\u0067ent"] !== name', 'agent-ownership'],
  ['Agent comparison through parentheses and cast', 'const match = (row.agent as string) === name', 'agent-ownership'],
  ['Agent comparison through non-null and satisfies', 'const match = (row.agent! satisfies string) !== name', 'agent-ownership'],
  ['Agent comparison through type assertion', 'const match = (<string>agent) === name', 'agent-ownership'],
  ['Agent comparison in executable template interpolation', 'const text = `changed: ${before.agent !== after.agent}`', 'agent-ownership'],
  ['Agent switch expression', 'switch (row.agent) { case DEFAULT_AGENT: break }', 'agent-ownership'],
  ['Agent case expression', 'switch (name) { case row.agent: break }', 'agent-ownership'],
  ['Agent in membership', 'const supported = agent in profiles', 'agent-ownership'],
  ['Agent on right of in', 'const supported = key in row.agent', 'agent-ownership'],
  ['Agent keyed dispatch', 'const handler = handlers[row.agent]', 'agent-ownership'],
  ['Agent optional keyed dispatch', 'const handler = handlers?.[row?.["agent"]]', 'agent-ownership'],
  ...['get', 'has', 'includes', 'indexOf', 'lastIndexOf', 'hasOwnProperty'].map((method): readonly [string, string, Rule] =>
    [`Agent ${method} lookup`, `const supported = choices.${method}(row.agent)`, 'agent-ownership']),
  ['Agent Object.hasOwn membership', 'const supported = Object.hasOwn(profiles, agent)', 'agent-ownership'],
  ['Agent Reflect.has membership', 'const supported = Reflect.has(profiles, row.agent)', 'agent-ownership'],
  ['Agent optional membership call', 'const supported = choices?.has?.(row?.agent)', 'agent-ownership'],
  ['Agent bracket membership call', 'const supported = choices["includes"](row["agent"])', 'agent-ownership'],
  ['Agent bare membership call', 'const supported = includes(agent)', 'agent-ownership'],
  ['Agent receiver membership', 'const match = row.agent.includes(name)', 'agent-ownership'],
  ['Agent bracket receiver membership', 'const match = row["agent"]["includes"](name)', 'agent-ownership'],
  ...wrapperSources([
    ...WRAPPER_GAPS,
    ...WRAPPER_GAPS.filter(script => /^\w+ --[\w-]+ [^'"\s]+ /.test(script))
      .map(script => script.replace(/^(\w+ --[\w-]+) /, '$1=')),
    ...['output', 'output-f', 'output-file'].flatMap(option => [
      `time --${option} /tmp/timing tmux ls`, `time --${option}=/tmp/timing tmux ls`,
    ]),
    ...['--5', '--0', '-5', '-+5', '-0', '-+0'].map(option => `nice ${option} tmux ls`),
    'nice -- tmux ls', 'nice -n 1 --0 tmux ls',
    'runuser tmux -u root ls', 'runuser -u root -- tmux --help',
    'runuser -u root -- tmux -c ls',
    ...['su', 'runuser'].flatMap(wrapper => [
      `${wrapper} -- root -c 'tmux ls'`, `${wrapper} root -- -c 'tmux ls'`,
      `${wrapper} -s /usr/bin/tmux root ls`, `${wrapper} --shell=/usr/bin/tmux root ls`,
      `${wrapper} -s /bin/bash root -- -lc 'tmux ls'`,
    ]),
    'ionice -tn7 -c2 tmux ls', 'ionice --classd=7 --class 2 tmux ls',
    'chrt -f -T 100 -P200 -D300 1 tmux ls', 'chrt --sched-r 100 1 tmux ls',
    'taskset -ac 0 tmux ls', 'taskset --cpu-l 0 tmux ls',
    'flock -w 1 -E2 /tmp/lock tmux ls', 'flock --time=1 /tmp/lock tmux ls',
    "flock /tmp/lock -c 'tmux ls'", "flock -- /tmp/lock --command 'tmux ls'",
    'flock --wait=1 /tmp/lock tmux ls', "runuser --comm 'tmux ls' root",
    "runuser root -c 'tmux ls'", "su root --command 'tmux ls'", "su --session-c='tmux ls' root",
    'runuser --us=root --gr wheel -- tmux ls', "su -c 'env --spl=\"taskset 1 tmux ls\"'",
    'env --ignore-s tmux ls', 'xargs --rep tmux ls', 'xargs --max-l=1 tmux ls',
    'sudo --preserve-e tmux ls', 'sudo -k tmux ls', 'sudo --reset-timestamp tmux ls',
    'sudo AUDIT=1 -u root tmux ls', 'ionice tmux --help', 'chrt 1 tmux --help',
    'taskset 1 tmux --help', 'setsid tmux --help',
    'doas -a style tmux ls',
  ]).map(([what, source]) => [what, source, 'tmux-process-start'] as const),
  // The agent-director client's delete.
  ['client.delete', 'await client.delete({ instance_id: id })', 'client-delete'],
  ['client . delete with spacing', 'await client . delete ({ instance_id: id })', 'client-delete'],
  ['client?.delete', 'await client?.delete({ instance_id: id })', 'client-delete'],
  ['client.delete?.()', 'await client.delete?.({ instance_id: id })', 'client-delete'],
  ["client['delete']", "await client['delete']({ instance_id: id })", 'client-delete'],
  ['client?.["delete"]', 'await client?.["delete"]({ instance_id: id })', 'client-delete'],
  ['this.client.delete', 'await this.client.delete({ instance_id: id })', 'client-delete'],
  ['deps.adClient.delete', 'await deps.adClient.delete({ instance_id: id })', 'client-delete'],
  ['getClient().delete', 'await getClient().delete({ instance_id: id })', 'client-delete'],
  ['getClient() . delete with spacing', 'await getClient( ) . delete ({ instance_id: id })', 'client-delete'],
  ['deps.delete', 'await deps.delete(id)', 'client-delete'],
  ['directorOps.delete', 'await directorOps.delete(id)', 'client-delete'],
  ['director.destroy', 'await director.destroy(id)', 'client-delete'],
  ...DELETE_HELPERS.flatMap((name): Array<readonly [string, string, Rule]> => [
    [`${name} in code`, `await deps.${name}(key)`, 'delete-helper'],
    [`${name} in a string`, `log('${name} failed')`, 'delete-helper'],
  ]),
  // finished-row-option: include_finished or include-finished.
  ['include_finished in code', 'await c.kill({ instance_id: id, include_finished: true })', 'finished-row-option'],
  ['include_finished in a string', "const key = 'include_finished'", 'finished-row-option'],
  ['include-finished in a string', 'const flag = "--include-finished"', 'finished-row-option'],
  ['include-finished in a template', 'const line = `kill --include-finished ${id}`', 'finished-row-option'],
  // agent-director's labels.
  ['ad_owner in code', 'const ad_owner = row.label', 'ad-label'],
  ['ad_owner in a string', "const option = '@ad_owner'", 'ad-label'],
  ['ad_pane in code', 'const { ad_pane } = row', 'ad-label'],
  ['ad_pane in a template', 'const option = `@ad_pane=${token}`', 'ad-label'],
  // A tmux process start, each form and quote style.
  ["spawn('tmux')", "spawn('tmux', ['ls'])", 'tmux-process-start'],
  ['spawn("tmux")', 'spawn("tmux", ["ls"])', 'tmux-process-start'],
  ['spawn(`tmux`)', 'spawn(`tmux`, [`ls`])', 'tmux-process-start'],
  ["spawnSync('tmux')", "spawnSync('tmux', ['ls'])", 'tmux-process-start'],
  ["execFile('tmux')", "execFile('tmux', ['ls'])", 'tmux-process-start'],
  ["execFileSync('tmux')", "execFileSync('tmux', ['ls'])", 'tmux-process-start'],
  ["exec('tmux ls')", "exec('tmux ls')", 'tmux-process-start'],
  ['execSync("tmux ls")', 'execSync("tmux ls")', 'tmux-process-start'],
  ['execSync(`tmux … ${…}`)', 'execSync(`tmux list-panes -t ${target}`)', 'tmux-process-start'],
  ["exec('NAME=value tmux ls')", "exec('TMUX_TMPDIR=/tmp/x tmux ls')", 'tmux-process-start'],
  ["Bun.spawn(['tmux'])", "Bun.spawn(['tmux', 'ls'])", 'tmux-process-start'],
  ['Bun.spawnSync(["tmux"])', 'Bun.spawnSync(["tmux", "ls"])', 'tmux-process-start'],
  ["Bun . spawn ( [ 'tmux' ] ) with spacing", "Bun . spawn ( [ 'tmux' , 'ls' ] )", 'tmux-process-start'],
  ["Bun.spawn({ cmd: ['tmux'] })", "Bun.spawn({ cmd: ['tmux', 'ls'], stdout: 'pipe' })", 'tmux-process-start'],
  ['Bun.spawnSync({ cmd: ["tmux"] })', 'Bun.spawnSync({ stderr: "pipe", cmd: ["tmux", "ls"] })', 'tmux-process-start'],
  ["spawn(['tmux']) imported from bun", "import { spawn } from 'bun'; spawn(['tmux', 'ls'])", 'tmux-process-start'],
  ['Bun.$`tmux`', 'await Bun.$`tmux ls`', 'tmux-process-start'],
  ['$`tmux` imported from bun', "import { $ } from 'bun'; await $`tmux ls`", 'tmux-process-start'],
  ['$ aliased on import from bun', "import { $ as sh } from 'bun'; await sh`tmux ls`", 'tmux-process-start'],
  ['a start aliased on import', "import { execFileSync as run } from 'node:child_process'; run('tmux', ['ls'])", 'tmux-process-start'],
  ['a child_process namespace', "import * as cp from 'node:child_process'; cp.execSync('tmux ls')", 'tmux-process-start'],
  ["deps.spawnSync('tmux') (an indirection by name)", "deps.spawnSync('tmux', ['ls'])", 'tmux-process-start'],
  ["deps.spawnDaemon('tmux')", "deps.spawnDaemon('tmux', ['ls'], opts)", 'tmux-process-start'],
  ["spawn('/usr/bin/tmux')", "spawn('/usr/bin/tmux', ['ls'])", 'tmux-process-start'],
  ["Bun.spawn(['/opt/homebrew/bin/tmux'])", "Bun.spawn(['/opt/homebrew/bin/tmux', 'ls'])", 'tmux-process-start'],
  ["spawn('sh', ['-c', 'tmux …'])", "spawn('sh', ['-c', 'tmux ls'])", 'tmux-process-start'],
  ["execFileSync('/bin/bash', ['-lc', 'tmux …'])", "execFileSync('/bin/bash', ['-lc', 'tmux list-sessions'])", 'tmux-process-start'],
  ["Bun.spawn(['sh', '-c', 'tmux …'])", "Bun.spawn(['sh', '-c', 'tmux ls'])", 'tmux-process-start'],
  // Compound shell strings must not hide a tmux start.
  ["compound exec semicolon", "exec(\"echo ready; tmux ls\")", 'tmux-process-start'],
  ["compound shell -c semicolon", "spawn(\"sh\", [\"-c\", \"echo ready; tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template semicolon", "await Bun.$`echo ready; tmux ls`", 'tmux-process-start'],
  ["compound exec and", "exec(\"true && tmux ls\")", 'tmux-process-start'],
  ["compound shell -c and", "spawn(\"sh\", [\"-c\", \"true && tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template and", "await Bun.$`true && tmux ls`", 'tmux-process-start'],
  ["compound exec pipe", "exec(\"printf x | tmux ls\")", 'tmux-process-start'],
  ["compound shell -c pipe", "spawn(\"sh\", [\"-c\", \"printf x | tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template pipe", "await Bun.$`printf x | tmux ls`", 'tmux-process-start'],
  ["compound exec substitution", "exec(\"echo $(tmux ls)\")", 'tmux-process-start'],
  ["compound shell -c substitution", "spawn(\"sh\", [\"-c\", \"echo $(tmux ls)\"])", 'tmux-process-start'],
  ["compound Bun template substitution", "await Bun.$`echo $(tmux ls)`", 'tmux-process-start'],
  ["compound exec nohup", "exec(\"nohup tmux ls\")", 'tmux-process-start'],
  ["compound shell -c nohup", "spawn(\"sh\", [\"-c\", \"nohup tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template nohup", "await Bun.$`nohup tmux ls`", 'tmux-process-start'],
  ["compound exec env", "exec(\"env MODE=test tmux ls\")", 'tmux-process-start'],
  ["compound shell -c env", "spawn(\"sh\", [\"-c\", \"env MODE=test tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template env", "await Bun.$`env MODE=test tmux ls`", 'tmux-process-start'],
  ["compound exec sudo", "exec(\"sudo -u root tmux ls\")", 'tmux-process-start'],
  ["compound shell -c sudo", "spawn(\"sh\", [\"-c\", \"sudo -u root tmux ls\"])", 'tmux-process-start'],
  ["compound Bun template sudo", "await Bun.$`sudo -u root tmux ls`", 'tmux-process-start'],
  ["compound exec single-string shell", "exec(\"sh -c \\\"echo ready; tmux ls\\\"\")", 'tmux-process-start'],
  ["compound shell -c single-string shell", "spawn(\"sh\", [\"-c\", \"sh -c \\\"echo ready; tmux ls\\\"\"])", 'tmux-process-start'],
  ["compound Bun template single-string shell", "await Bun.$`sh -c \"echo ready; tmux ls\"`", 'tmux-process-start'],
  ["compound exec spaced substitution", "exec(\"echo $( tmux ls)\")", 'tmux-process-start'],
  ["compound exec or", "exec(\"false || /usr/bin/tmux ls\")", 'tmux-process-start'],
  ["compound exec nested wrappers", "exec(\"nohup env MODE=test sudo -u root tmux ls\")", 'tmux-process-start'],
  ["compound exec shell script without separator", "exec('sh -c \"tmux ls\"')", 'tmux-process-start'],
  ["F1 quoted substitution parenthesis", "exec(\"echo $(printf ')'; tmux ls)\")", 'tmux-process-start'],
  ["F1 single quoted backslash", "exec(\"echo '\\\\'; tmux ls\")", 'tmux-process-start'],
  ["F1 comment apostrophe", "exec(\"echo ok # here's why\\ntmux ls\")", 'tmux-process-start'],
  ["F1 substitution comment", "exec(\"echo $(echo ok # ) ' ignored\\ntmux ls)\")", 'tmux-process-start'],
  ["F1 nested substitution", "exec(\"echo \\\"$(printf \\\")\\\"; echo $(tmux ls))\\\"\")", 'tmux-process-start'],
  ["F2 nested quoted executable", "exec(\"sh -c \\\"\\\\\\\"tmux\\\\\\\" ls\\\"\")", 'tmux-process-start'],
  ["F2 concatenated quoted executable", "exec(\"t'mu'x ls\")", 'tmux-process-start'],
  ["F2 escaped executable", "exec(\"t\\\\mux ls\")", 'tmux-process-start'],
  ["F4 sudo clustered operand", "exec(\"sudo -nu root tmux ls\")", 'tmux-process-start'],
  ["F4 sudo attached operand", "exec(\"sudo -nuroot tmux ls\")", 'tmux-process-start'],
  ["F4 env split string", "exec(\"env -S \\\"tmux ls\\\"\")", 'tmux-process-start'],
  ["F4 env long split string", "exec(\"env --split-string=\\\"tmux ls\\\"\")", 'tmux-process-start'],
  ["F4 shell clustered c flag", "exec(\"sh -ce \\\"tmux ls\\\"\")", 'tmux-process-start'],
  ["F5 compound subshell", "exec(\"true; (tmux ls)\")", 'tmux-process-start'],
  ["F5 nested grouping", "exec(\"true; ( (echo ok);(tmux ls))\")", 'tmux-process-start'],
  ["F3 Bun template tail", "await Bun.$`echo ${ready}; tmux ls`", 'tmux-process-start'],
  ["F3 exec template tail", "exec(`echo ${ready}; tmux ls`)", 'tmux-process-start'],
  ["F3 shell argv template tail", "spawn(\"sh\", [\"-ce\", `echo ${ready}; tmux ls`])", 'tmux-process-start'],
  ["F3 multiple template spans", "exec(`echo ${a} ${b}; tmux ls`)", 'tmux-process-start'],
  ["F3 nested template expression", "await Bun.$`echo ${`nested ${ready}`}; tmux ls`", 'tmux-process-start'],
  ["F1 literal template newline", "exec(`echo ok\ntmux ls`)", 'tmux-process-start'],
  ["F1 tagged newline after comment", "await Bun.$`echo ok # here's why\ntmux ls`", 'tmux-process-start'],
  ["F1 substitution quoted opener", "exec(\"echo $(printf '('; tmux ls)\")", 'tmux-process-start'],
  ["F1 backtick quoted punctuation", "exec(\"echo `printf ')'; tmux ls`\")", 'tmux-process-start'],
  ["F2 source unicode escape", "exec(\"echo x\\u000atmux ls\")", 'tmux-process-start'],
  ["F3 template escaped interpolation", "exec(`echo \\${ready}; tmux ls`)", 'tmux-process-start'],
  ["F4 env split following flags", "exec(\"env -i -S \\\"sudo -nu\\\" root tmux ls\")", 'tmux-process-start'],
  ["F4 shell option operand", "exec(\"bash --rcfile /dev/null -ce \\\"tmux ls\\\"\")", 'tmux-process-start'],
  ["F1 continued command word", "exec(\"t\\\\\\nmux ls\")", 'tmux-process-start'],
  ["F1 arithmetic substitution", "exec(\"echo $(( 1 + $(tmux ls) ))\")", 'tmux-process-start'],
  ["F4 env clustered split", "exec(\"env -iS\\\"tmux ls\\\"\")", 'tmux-process-start'],
  ["R2 env -S direct", "exec(\"env -S 'tmux ls'\")", 'tmux-process-start'],
  ["R2 env -S shell", "exec(\"env -S 'sh -c \\\"echo x; tmux ls\\\"'\")", 'tmux-process-start'],
  ["R2 env --split-string= direct", "exec(\"env --split-string='tmux ls'\")", 'tmux-process-start'],
  ["R2 env --split-string= shell", "exec(\"env --split-string='sh -c \\\"echo x; tmux ls\\\"'\")", 'tmux-process-start'],
  ["R2 env -iS direct", "exec(\"env -iS'tmux ls'\")", 'tmux-process-start'],
  ["R2 env -iS shell", "exec(\"env -iS'sh -c \\\"echo x; tmux ls\\\"'\")", 'tmux-process-start'],
  ["R2 env quoted executable", "exec(\"env -S '\\\"tmux\\\" ls'\")", 'tmux-process-start'],
  ["R2 env shell script in trailing argv", "exec(\"env -S 'sh -c' 'echo x; tmux ls'\")", 'tmux-process-start'],
  ["R2 env nested wrapper", "exec(\"env -S 'sudo -nu root tmux ls'\")", 'tmux-process-start'],
  ["R1 redirection fd output exec", "exec(\"echo ready; 2>/dev/null tmux ls\")", 'tmux-process-start'],
  ["R1 redirection fd output shell -c", "spawn(\"sh\", [\"-c\", \"echo ready; 2>/dev/null tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection fd output Bun template", "await Bun.$`echo ready; 2>/dev/null tmux ls`", 'tmux-process-start'],
  ["R1 redirection leading output exec", "exec(\"echo ready; >/tmp/cscb-audit tmux ls\")", 'tmux-process-start'],
  ["R1 redirection leading output shell -c", "spawn(\"sh\", [\"-c\", \"echo ready; >/tmp/cscb-audit tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection leading output Bun template", "await Bun.$`echo ready; >/tmp/cscb-audit tmux ls`", 'tmux-process-start'],
  ["R1 redirection attached output exec", "exec(\"echo ready; tmux>/dev/null\")", 'tmux-process-start'],
  ["R1 redirection attached output shell -c", "spawn(\"sh\", [\"-c\", \"echo ready; tmux>/dev/null\"])", 'tmux-process-start'],
  ["R1 redirection attached output Bun template", "await Bun.$`echo ready; tmux>/dev/null`", 'tmux-process-start'],
  ["R1 redirection append exec", "exec(\"2>>/dev/null tmux ls\")", 'tmux-process-start'],
  ["R1 redirection append shell -c", "spawn(\"sh\", [\"-c\", \"2>>/dev/null tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection append Bun template", "await Bun.$`2>>/dev/null tmux ls`", 'tmux-process-start'],
  ["R1 redirection input exec", "exec(\"</dev/null tmux ls\")", 'tmux-process-start'],
  ["R1 redirection input shell -c", "spawn(\"sh\", [\"-c\", \"</dev/null tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection input Bun template", "await Bun.$`</dev/null tmux ls`", 'tmux-process-start'],
  ["R1 redirection duplicate output exec", "exec(\"2>&1 tmux ls\")", 'tmux-process-start'],
  ["R1 redirection duplicate output shell -c", "spawn(\"sh\", [\"-c\", \"2>&1 tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection duplicate output Bun template", "await Bun.$`2>&1 tmux ls`", 'tmux-process-start'],
  ["R1 redirection duplicate input exec", "exec(\"3<&0 tmux ls\")", 'tmux-process-start'],
  ["R1 redirection duplicate input shell -c", "spawn(\"sh\", [\"-c\", \"3<&0 tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection duplicate input Bun template", "await Bun.$`3<&0 tmux ls`", 'tmux-process-start'],
  ["R1 redirection combined output exec", "exec(\"&>/dev/null tmux ls\")", 'tmux-process-start'],
  ["R1 redirection combined output shell -c", "spawn(\"sh\", [\"-c\", \"&>/dev/null tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection combined output Bun template", "await Bun.$`&>/dev/null tmux ls`", 'tmux-process-start'],
  ["R1 redirection combined append exec", "exec(\"&>>/dev/null tmux ls\")", 'tmux-process-start'],
  ["R1 redirection combined append shell -c", "spawn(\"sh\", [\"-c\", \"&>>/dev/null tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection combined append Bun template", "await Bun.$`&>>/dev/null tmux ls`", 'tmux-process-start'],
  ["R1 redirection clobber exec", "exec(\">|/tmp/cscb-audit tmux ls\")", 'tmux-process-start'],
  ["R1 redirection clobber shell -c", "spawn(\"sh\", [\"-c\", \">|/tmp/cscb-audit tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection clobber Bun template", "await Bun.$`>|/tmp/cscb-audit tmux ls`", 'tmux-process-start'],
  ["R1 redirection read write exec", "exec(\"3<>/tmp/cscb-audit tmux ls\")", 'tmux-process-start'],
  ["R1 redirection read write shell -c", "spawn(\"sh\", [\"-c\", \"3<>/tmp/cscb-audit tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection read write Bun template", "await Bun.$`3<>/tmp/cscb-audit tmux ls`", 'tmux-process-start'],
  ["R1 redirection here string exec", "exec(\"<<<'data' tmux ls\")", 'tmux-process-start'],
  ["R1 redirection here string shell -c", "spawn(\"sh\", [\"-c\", \"<<<'data' tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection here string Bun template", "await Bun.$`<<<'data' tmux ls`", 'tmux-process-start'],
  ["R1 redirection substitution operand exec", "exec(\">$(tmux ls) echo x\")", 'tmux-process-start'],
  ["R1 redirection substitution operand shell -c", "spawn(\"sh\", [\"-c\", \">$(tmux ls) echo x\"])", 'tmux-process-start'],
  ["R1 redirection substitution operand Bun template", "await Bun.$`>$(tmux ls) echo x`", 'tmux-process-start'],
  ["R1 redirection allocated fd exec", "exec(\"{output}>/tmp/cscb-audit tmux ls\")", 'tmux-process-start'],
  ["R1 redirection allocated fd shell -c", "spawn(\"sh\", [\"-c\", \"{output}>/tmp/cscb-audit tmux ls\"])", 'tmux-process-start'],
  ["R1 redirection allocated fd Bun template", "await Bun.$`{output}>/tmp/cscb-audit tmux ls`", 'tmux-process-start'],
  ["R1 eval literal exec", "exec(\"eval 'echo ready; tmux ls'\")", 'tmux-process-start'],
  ["R1 eval literal shell -c", "spawn(\"sh\", [\"-c\", \"eval 'echo ready; tmux ls'\"])", 'tmux-process-start'],
  ["R1 eval literal Bun template", "await Bun.$`eval 'echo ready; tmux ls'`", 'tmux-process-start'],
  ["R1 eval joined argv exec", "exec(\"eval 'echo ready;' 'tmux ls'\")", 'tmux-process-start'],
  ["R1 eval joined argv shell -c", "spawn(\"sh\", [\"-c\", \"eval 'echo ready;' 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 eval joined argv Bun template", "await Bun.$`eval 'echo ready;' 'tmux ls'`", 'tmux-process-start'],
  ["R1 eval terminator exec", "exec(\"eval -- 'tmux ls'\")", 'tmux-process-start'],
  ["R1 eval terminator shell -c", "spawn(\"sh\", [\"-c\", \"eval -- 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 eval terminator Bun template", "await Bun.$`eval -- 'tmux ls'`", 'tmux-process-start'],
  ["R1 eval command wrapper exec", "exec(\"command eval 'tmux ls'\")", 'tmux-process-start'],
  ["R1 eval command wrapper shell -c", "spawn(\"sh\", [\"-c\", \"command eval 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 eval command wrapper Bun template", "await Bun.$`command eval 'tmux ls'`", 'tmux-process-start'],
  ["R1 eval nested exec", "exec(\"eval \\\"eval 'tmux ls'\\\"\")", 'tmux-process-start'],
  ["R1 eval nested shell -c", "spawn(\"sh\", [\"-c\", \"eval \\\"eval 'tmux ls'\\\"\"])", 'tmux-process-start'],
  ["R1 eval nested Bun template", "await Bun.$`eval \"eval 'tmux ls'\"`", 'tmux-process-start'],
  ["R1 plus errexit exec", "exec(\"sh +e -c 'tmux ls'\")", 'tmux-process-start'],
  ["R1 plus errexit shell -c", "spawn(\"sh\", [\"-c\", \"sh +e -c 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 plus errexit Bun template", "await Bun.$`sh +e -c 'tmux ls'`", 'tmux-process-start'],
  ["R1 plus named option exec", "exec(\"bash +o history -c 'tmux ls'\")", 'tmux-process-start'],
  ["R1 plus named option shell -c", "spawn(\"sh\", [\"-c\", \"bash +o history -c 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 plus named option Bun template", "await Bun.$`bash +o history -c 'tmux ls'`", 'tmux-process-start'],
  ["R1 plus shopt option exec", "exec(\"bash +O extglob -c 'tmux ls'\")", 'tmux-process-start'],
  ["R1 plus shopt option shell -c", "spawn(\"sh\", [\"-c\", \"bash +O extglob -c 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 plus shopt option Bun template", "await Bun.$`bash +O extglob -c 'tmux ls'`", 'tmux-process-start'],
  ["R1 plus clustered flags exec", "exec(\"sh +ex -ce 'tmux ls'\")", 'tmux-process-start'],
  ["R1 plus clustered flags shell -c", "spawn(\"sh\", [\"-c\", \"sh +ex -ce 'tmux ls'\"])", 'tmux-process-start'],
  ["R1 plus clustered flags Bun template", "await Bun.$`sh +ex -ce 'tmux ls'`", 'tmux-process-start'],
  ["R2w time bare exec", "exec(\"time tmux ls\")", 'tmux-process-start'],
  ["R2w time bare shell -c", "spawn(\"sh\", [\"-c\", \"time tmux ls\"])", 'tmux-process-start'],
  ["R2w time bare Bun template", "await Bun.$`time tmux ls`", 'tmux-process-start'],
  ["R2w nice bare exec", "exec(\"nice tmux ls\")", 'tmux-process-start'],
  ["R2w nice bare shell -c", "spawn(\"sh\", [\"-c\", \"nice tmux ls\"])", 'tmux-process-start'],
  ["R2w nice bare Bun template", "await Bun.$`nice tmux ls`", 'tmux-process-start'],
  ["R2w setsid bare exec", "exec(\"setsid tmux ls\")", 'tmux-process-start'],
  ["R2w setsid bare shell -c", "spawn(\"sh\", [\"-c\", \"setsid tmux ls\"])", 'tmux-process-start'],
  ["R2w setsid bare Bun template", "await Bun.$`setsid tmux ls`", 'tmux-process-start'],
  ["R2w xargs bare exec", "exec(\"xargs tmux ls\")", 'tmux-process-start'],
  ["R2w xargs bare shell -c", "spawn(\"sh\", [\"-c\", \"xargs tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs bare Bun template", "await Bun.$`xargs tmux ls`", 'tmux-process-start'],
  ["R2w doas bare exec", "exec(\"doas tmux ls\")", 'tmux-process-start'],
  ["R2w doas bare shell -c", "spawn(\"sh\", [\"-c\", \"doas tmux ls\"])", 'tmux-process-start'],
  ["R2w doas bare Bun template", "await Bun.$`doas tmux ls`", 'tmux-process-start'],
  ["R2w time flags exec", "exec(\"time -pav tmux ls\")", 'tmux-process-start'],
  ["R2w time flags shell -c", "spawn(\"sh\", [\"-c\", \"time -pav tmux ls\"])", 'tmux-process-start'],
  ["R2w time flags Bun template", "await Bun.$`time -pav tmux ls`", 'tmux-process-start'],
  ["R2w time format exec", "exec(\"time -f '%e' tmux ls\")", 'tmux-process-start'],
  ["R2w time format shell -c", "spawn(\"sh\", [\"-c\", \"time -f '%e' tmux ls\"])", 'tmux-process-start'],
  ["R2w time format Bun template", "await Bun.$`time -f '%e' tmux ls`", 'tmux-process-start'],
  ["R2w time output exec", "exec(\"time -o output tmux ls\")", 'tmux-process-start'],
  ["R2w time output shell -c", "spawn(\"sh\", [\"-c\", \"time -o output tmux ls\"])", 'tmux-process-start'],
  ["R2w time output Bun template", "await Bun.$`time -o output tmux ls`", 'tmux-process-start'],
  ["R2w time long format exec", "exec(\"time --format '%e' tmux ls\")", 'tmux-process-start'],
  ["R2w time long format shell -c", "spawn(\"sh\", [\"-c\", \"time --format '%e' tmux ls\"])", 'tmux-process-start'],
  ["R2w time long format Bun template", "await Bun.$`time --format '%e' tmux ls`", 'tmux-process-start'],
  ["R2w time long output exec", "exec(\"time --output output tmux ls\")", 'tmux-process-start'],
  ["R2w time long output shell -c", "spawn(\"sh\", [\"-c\", \"time --output output tmux ls\"])", 'tmux-process-start'],
  ["R2w time long output Bun template", "await Bun.$`time --output output tmux ls`", 'tmux-process-start'],
  ["R2w time joined format exec", "exec(\"time --format='%e' tmux ls\")", 'tmux-process-start'],
  ["R2w time joined format shell -c", "spawn(\"sh\", [\"-c\", \"time --format='%e' tmux ls\"])", 'tmux-process-start'],
  ["R2w time joined format Bun template", "await Bun.$`time --format='%e' tmux ls`", 'tmux-process-start'],
  ["R2w time joined output exec", "exec(\"time --output=output tmux ls\")", 'tmux-process-start'],
  ["R2w time joined output shell -c", "spawn(\"sh\", [\"-c\", \"time --output=output tmux ls\"])", 'tmux-process-start'],
  ["R2w time joined output Bun template", "await Bun.$`time --output=output tmux ls`", 'tmux-process-start'],
  ["R2w nice adjustment exec", "exec(\"nice -n 5 tmux ls\")", 'tmux-process-start'],
  ["R2w nice adjustment shell -c", "spawn(\"sh\", [\"-c\", \"nice -n 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w nice adjustment Bun template", "await Bun.$`nice -n 5 tmux ls`", 'tmux-process-start'],
  ["R2w nice numeric exec", "exec(\"nice -5 tmux ls\")", 'tmux-process-start'],
  ["R2w nice numeric shell -c", "spawn(\"sh\", [\"-c\", \"nice -5 tmux ls\"])", 'tmux-process-start'],
  ["R2w nice numeric Bun template", "await Bun.$`nice -5 tmux ls`", 'tmux-process-start'],
  ["R2w nice long adjustment exec", "exec(\"nice --adjustment 5 tmux ls\")", 'tmux-process-start'],
  ["R2w nice long adjustment shell -c", "spawn(\"sh\", [\"-c\", \"nice --adjustment 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w nice long adjustment Bun template", "await Bun.$`nice --adjustment 5 tmux ls`", 'tmux-process-start'],
  ["R2w nice joined adjustment exec", "exec(\"nice --adjustment=5 tmux ls\")", 'tmux-process-start'],
  ["R2w nice joined adjustment shell -c", "spawn(\"sh\", [\"-c\", \"nice --adjustment=5 tmux ls\"])", 'tmux-process-start'],
  ["R2w nice joined adjustment Bun template", "await Bun.$`nice --adjustment=5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout duration exec", "exec(\"timeout 5s tmux ls\")", 'tmux-process-start'],
  ["R2w timeout duration shell -c", "spawn(\"sh\", [\"-c\", \"timeout 5s tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout duration Bun template", "await Bun.$`timeout 5s tmux ls`", 'tmux-process-start'],
  ["R2w timeout signal exec", "exec(\"timeout -s KILL 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout signal shell -c", "spawn(\"sh\", [\"-c\", \"timeout -s KILL 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout signal Bun template", "await Bun.$`timeout -s KILL 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout kill after exec", "exec(\"timeout -k 2 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout kill after shell -c", "spawn(\"sh\", [\"-c\", \"timeout -k 2 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout kill after Bun template", "await Bun.$`timeout -k 2 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout long signal exec", "exec(\"timeout --signal KILL 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout long signal shell -c", "spawn(\"sh\", [\"-c\", \"timeout --signal KILL 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout long signal Bun template", "await Bun.$`timeout --signal KILL 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout long kill after exec", "exec(\"timeout --kill-after 2 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout long kill after shell -c", "spawn(\"sh\", [\"-c\", \"timeout --kill-after 2 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout long kill after Bun template", "await Bun.$`timeout --kill-after 2 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout joined signal exec", "exec(\"timeout --signal=KILL 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout joined signal shell -c", "spawn(\"sh\", [\"-c\", \"timeout --signal=KILL 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout joined signal Bun template", "await Bun.$`timeout --signal=KILL 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout joined kill after exec", "exec(\"timeout --kill-after=2 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout joined kill after shell -c", "spawn(\"sh\", [\"-c\", \"timeout --kill-after=2 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout joined kill after Bun template", "await Bun.$`timeout --kill-after=2 5 tmux ls`", 'tmux-process-start'],
  ["R2w timeout flags exec", "exec(\"timeout --preserve-status --foreground -v 5 tmux ls\")", 'tmux-process-start'],
  ["R2w timeout flags shell -c", "spawn(\"sh\", [\"-c\", \"timeout --preserve-status --foreground -v 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w timeout flags Bun template", "await Bun.$`timeout --preserve-status --foreground -v 5 tmux ls`", 'tmux-process-start'],
  ["R2w setsid flags exec", "exec(\"setsid -cfw tmux ls\")", 'tmux-process-start'],
  ["R2w setsid flags shell -c", "spawn(\"sh\", [\"-c\", \"setsid -cfw tmux ls\"])", 'tmux-process-start'],
  ["R2w setsid flags Bun template", "await Bun.$`setsid -cfw tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf output exec", "exec(\"stdbuf -o L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf output shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -o L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf output Bun template", "await Bun.$`stdbuf -o L tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf attached output exec", "exec(\"stdbuf -oL tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf attached output shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -oL tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf attached output Bun template", "await Bun.$`stdbuf -oL tmux ls`", 'tmux-process-start'],
  ["R2w builtin eval exec", "exec(\"builtin eval 'tmux ls'\")", 'tmux-process-start'],
  ["R2w builtin eval shell -c", "spawn(\"sh\", [\"-c\", \"builtin eval 'tmux ls'\"])", 'tmux-process-start'],
  ["R2w builtin eval Bun template", "await Bun.$`builtin eval 'tmux ls'`", 'tmux-process-start'],
  ["R2w builtin exec exec", "exec(\"builtin exec tmux ls\")", 'tmux-process-start'],
  ["R2w builtin exec shell -c", "spawn(\"sh\", [\"-c\", \"builtin exec tmux ls\"])", 'tmux-process-start'],
  ["R2w builtin exec Bun template", "await Bun.$`builtin exec tmux ls`", 'tmux-process-start'],
  ["R2w doas user exec", "exec(\"doas -u root tmux ls\")", 'tmux-process-start'],
  ["R2w doas user shell -c", "spawn(\"sh\", [\"-c\", \"doas -u root tmux ls\"])", 'tmux-process-start'],
  ["R2w doas user Bun template", "await Bun.$`doas -u root tmux ls`", 'tmux-process-start'],
  ["R2w chained wrappers exec", "exec(\"nohup nice timeout 5 tmux ls\")", 'tmux-process-start'],
  ["R2w chained wrappers shell -c", "spawn(\"sh\", [\"-c\", \"nohup nice timeout 5 tmux ls\"])", 'tmux-process-start'],
  ["R2w chained wrappers Bun template", "await Bun.$`nohup nice timeout 5 tmux ls`", 'tmux-process-start'],
  ["R2w separator time exec", "exec(\"echo ready; time tmux ls\")", 'tmux-process-start'],
  ["R2w separator time shell -c", "spawn(\"sh\", [\"-c\", \"echo ready; time tmux ls\"])", 'tmux-process-start'],
  ["R2w separator time Bun template", "await Bun.$`echo ready; time tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf output long exec", "exec(\"stdbuf --output L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf output long shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf output long Bun template", "await Bun.$`stdbuf --output L tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf output joined exec", "exec(\"stdbuf --output=L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf output joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output=L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf output joined Bun template", "await Bun.$`stdbuf --output=L tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf error next exec", "exec(\"stdbuf -e L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf error next shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -e L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf error next Bun template", "await Bun.$`stdbuf -e L tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf error attached exec", "exec(\"stdbuf -eL tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf error attached shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -eL tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf error attached Bun template", "await Bun.$`stdbuf -eL tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf error long exec", "exec(\"stdbuf --error L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf error long shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf error long Bun template", "await Bun.$`stdbuf --error L tmux ls`", 'tmux-process-start'],
  ["R2w stdbuf error joined exec", "exec(\"stdbuf --error=L tmux ls\")", 'tmux-process-start'],
  ["R2w stdbuf error joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error=L tmux ls\"])", 'tmux-process-start'],
  ["R2w stdbuf error joined Bun template", "await Bun.$`stdbuf --error=L tmux ls`", 'tmux-process-start'],
  ["R2w xargs arg-file next exec", "exec(\"xargs -a input tmux ls\")", 'tmux-process-start'],
  ["R2w xargs arg-file next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -a input tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs arg-file next Bun template", "await Bun.$`xargs -a input tmux ls`", 'tmux-process-start'],
  ["R2w xargs arg-file attached exec", "exec(\"xargs -ainput tmux ls\")", 'tmux-process-start'],
  ["R2w xargs arg-file attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -ainput tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs arg-file attached Bun template", "await Bun.$`xargs -ainput tmux ls`", 'tmux-process-start'],
  ["R2w xargs arg-file long exec", "exec(\"xargs --arg-file input tmux ls\")", 'tmux-process-start'],
  ["R2w xargs arg-file long shell -c", "spawn(\"sh\", [\"-c\", \"xargs --arg-file input tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs arg-file long Bun template", "await Bun.$`xargs --arg-file input tmux ls`", 'tmux-process-start'],
  ["R2w xargs arg-file joined exec", "exec(\"xargs --arg-file=input tmux ls\")", 'tmux-process-start'],
  ["R2w xargs arg-file joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --arg-file=input tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs arg-file joined Bun template", "await Bun.$`xargs --arg-file=input tmux ls`", 'tmux-process-start'],
  ["R2w xargs delimiter next exec", "exec(\"xargs -d , tmux ls\")", 'tmux-process-start'],
  ["R2w xargs delimiter next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -d , tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs delimiter next Bun template", "await Bun.$`xargs -d , tmux ls`", 'tmux-process-start'],
  ["R2w xargs delimiter attached exec", "exec(\"xargs -d, tmux ls\")", 'tmux-process-start'],
  ["R2w xargs delimiter attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -d, tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs delimiter attached Bun template", "await Bun.$`xargs -d, tmux ls`", 'tmux-process-start'],
  ["R2w xargs delimiter long exec", "exec(\"xargs --delimiter , tmux ls\")", 'tmux-process-start'],
  ["R2w xargs delimiter long shell -c", "spawn(\"sh\", [\"-c\", \"xargs --delimiter , tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs delimiter long Bun template", "await Bun.$`xargs --delimiter , tmux ls`", 'tmux-process-start'],
  ["R2w xargs delimiter joined exec", "exec(\"xargs --delimiter=, tmux ls\")", 'tmux-process-start'],
  ["R2w xargs delimiter joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --delimiter=, tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs delimiter joined Bun template", "await Bun.$`xargs --delimiter=, tmux ls`", 'tmux-process-start'],
  ["R2w xargs eof next exec", "exec(\"xargs -E END tmux ls\")", 'tmux-process-start'],
  ["R2w xargs eof next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -E END tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs eof next Bun template", "await Bun.$`xargs -E END tmux ls`", 'tmux-process-start'],
  ["R2w xargs eof attached exec", "exec(\"xargs -EEND tmux ls\")", 'tmux-process-start'],
  ["R2w xargs eof attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -EEND tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs eof attached Bun template", "await Bun.$`xargs -EEND tmux ls`", 'tmux-process-start'],
  ["R2w xargs eof joined exec", "exec(\"xargs --eof=END tmux ls\")", 'tmux-process-start'],
  ["R2w xargs eof joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --eof=END tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs eof joined Bun template", "await Bun.$`xargs --eof=END tmux ls`", 'tmux-process-start'],
  ["R2w xargs replace next exec", "exec(\"xargs -I {} tmux ls\")", 'tmux-process-start'],
  ["R2w xargs replace next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -I {} tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs replace next Bun template", "await Bun.$`xargs -I {} tmux ls`", 'tmux-process-start'],
  ["R2w xargs replace attached exec", "exec(\"xargs -I{} tmux ls\")", 'tmux-process-start'],
  ["R2w xargs replace attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -I{} tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs replace attached Bun template", "await Bun.$`xargs -I{} tmux ls`", 'tmux-process-start'],
  ["R2w xargs replace joined exec", "exec(\"xargs --replace={} tmux ls\")", 'tmux-process-start'],
  ["R2w xargs replace joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --replace={} tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs replace joined Bun template", "await Bun.$`xargs --replace={} tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-lines next exec", "exec(\"xargs -L 1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-lines next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -L 1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-lines next Bun template", "await Bun.$`xargs -L 1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-lines attached exec", "exec(\"xargs -L1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-lines attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -L1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-lines attached Bun template", "await Bun.$`xargs -L1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-lines joined exec", "exec(\"xargs --max-lines=1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-lines joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-lines=1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-lines joined Bun template", "await Bun.$`xargs --max-lines=1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-args next exec", "exec(\"xargs -n 1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-args next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -n 1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-args next Bun template", "await Bun.$`xargs -n 1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-args attached exec", "exec(\"xargs -n1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-args attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -n1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-args attached Bun template", "await Bun.$`xargs -n1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-args long exec", "exec(\"xargs --max-args 1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-args long shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-args 1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-args long Bun template", "await Bun.$`xargs --max-args 1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-args joined exec", "exec(\"xargs --max-args=1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-args joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-args=1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-args joined Bun template", "await Bun.$`xargs --max-args=1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-procs next exec", "exec(\"xargs -P 1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-procs next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -P 1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-procs next Bun template", "await Bun.$`xargs -P 1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-procs attached exec", "exec(\"xargs -P1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-procs attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -P1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-procs attached Bun template", "await Bun.$`xargs -P1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-procs long exec", "exec(\"xargs --max-procs 1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-procs long shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-procs 1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-procs long Bun template", "await Bun.$`xargs --max-procs 1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-procs joined exec", "exec(\"xargs --max-procs=1 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-procs joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-procs=1 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-procs joined Bun template", "await Bun.$`xargs --max-procs=1 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-chars next exec", "exec(\"xargs -s 128 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-chars next shell -c", "spawn(\"sh\", [\"-c\", \"xargs -s 128 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-chars next Bun template", "await Bun.$`xargs -s 128 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-chars attached exec", "exec(\"xargs -s128 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-chars attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -s128 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-chars attached Bun template", "await Bun.$`xargs -s128 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-chars long exec", "exec(\"xargs --max-chars 128 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-chars long shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-chars 128 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-chars long Bun template", "await Bun.$`xargs --max-chars 128 tmux ls`", 'tmux-process-start'],
  ["R2w xargs max-chars joined exec", "exec(\"xargs --max-chars=128 tmux ls\")", 'tmux-process-start'],
  ["R2w xargs max-chars joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-chars=128 tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs max-chars joined Bun template", "await Bun.$`xargs --max-chars=128 tmux ls`", 'tmux-process-start'],
  ["R2w xargs process slot exec", "exec(\"xargs --process-slot-var SLOT tmux ls\")", 'tmux-process-start'],
  ["R2w xargs process slot shell -c", "spawn(\"sh\", [\"-c\", \"xargs --process-slot-var SLOT tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs process slot Bun template", "await Bun.$`xargs --process-slot-var SLOT tmux ls`", 'tmux-process-start'],
  ["R2w xargs joined process slot exec", "exec(\"xargs --process-slot-var=SLOT tmux ls\")", 'tmux-process-start'],
  ["R2w xargs joined process slot shell -c", "spawn(\"sh\", [\"-c\", \"xargs --process-slot-var=SLOT tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs joined process slot Bun template", "await Bun.$`xargs --process-slot-var=SLOT tmux ls`", 'tmux-process-start'],
  ["R2w xargs optional e bare exec", "exec(\"xargs -e tmux ls\")", 'tmux-process-start'],
  ["R2w xargs optional e bare shell -c", "spawn(\"sh\", [\"-c\", \"xargs -e tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs optional e bare Bun template", "await Bun.$`xargs -e tmux ls`", 'tmux-process-start'],
  ["R2w xargs optional e attached exec", "exec(\"xargs -eVALUE tmux ls\")", 'tmux-process-start'],
  ["R2w xargs optional e attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -eVALUE tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs optional e attached Bun template", "await Bun.$`xargs -eVALUE tmux ls`", 'tmux-process-start'],
  ["R2w xargs optional i bare exec", "exec(\"xargs -i tmux ls\")", 'tmux-process-start'],
  ["R2w xargs optional i bare shell -c", "spawn(\"sh\", [\"-c\", \"xargs -i tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs optional i bare Bun template", "await Bun.$`xargs -i tmux ls`", 'tmux-process-start'],
  ["R2w xargs optional i attached exec", "exec(\"xargs -iVALUE tmux ls\")", 'tmux-process-start'],
  ["R2w xargs optional i attached shell -c", "spawn(\"sh\", [\"-c\", \"xargs -iVALUE tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs optional i attached Bun template", "await Bun.$`xargs -iVALUE tmux ls`", 'tmux-process-start'],
  ["R2w xargs optional l bare exec", "exec(\"xargs -l tmux ls\")", 'tmux-process-start'],
  ["R2w xargs optional l bare shell -c", "spawn(\"sh\", [\"-c\", \"xargs -l tmux ls\"])", 'tmux-process-start'],
  ["R2w xargs optional l bare Bun template", "await Bun.$`xargs -l tmux ls`", 'tmux-process-start'],
  ["R4 builtin nested exec exec", "exec(\"builtin builtin exec tmux ls\")", 'tmux-process-start'],
  ["R4 builtin nested exec shell -c", "spawn(\"sh\", [\"-c\", \"builtin builtin exec tmux ls\"] )", 'tmux-process-start'],
  ["R4 builtin nested exec Bun template", "await Bun.$`builtin builtin exec tmux ls`", 'tmux-process-start'],
  ["R4 builtin nested eval exec", "exec(\"builtin builtin eval 'tmux ls'\")", 'tmux-process-start'],
  ["R4 builtin nested eval shell -c", "spawn(\"sh\", [\"-c\", \"builtin builtin eval 'tmux ls'\"] )", 'tmux-process-start'],
  ["R4 builtin nested eval Bun template", "await Bun.$`builtin builtin eval 'tmux ls'`", 'tmux-process-start'],
  ["R4 builtin nested terminators eval exec", "exec(\"builtin -- builtin -- eval 'tmux ls'\")", 'tmux-process-start'],
  ["R4 builtin nested terminators eval shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- builtin -- eval 'tmux ls'\"] )", 'tmux-process-start'],
  ["R4 builtin nested terminators eval Bun template", "await Bun.$`builtin -- builtin -- eval 'tmux ls'`", 'tmux-process-start'],
  ["R4 stdbuf i joined exec", "exec(\"stdbuf --i=0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf i joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --i=0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf i joined Bun template", "await Bun.$`stdbuf --i=0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf i separate exec", "exec(\"stdbuf --i 0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf i separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --i 0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf i separate Bun template", "await Bun.$`stdbuf --i 0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf in joined exec", "exec(\"stdbuf --in=0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf in joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --in=0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf in joined Bun template", "await Bun.$`stdbuf --in=0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf in separate exec", "exec(\"stdbuf --in 0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf in separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --in 0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf in separate Bun template", "await Bun.$`stdbuf --in 0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf inp joined exec", "exec(\"stdbuf --inp=0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf inp joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --inp=0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf inp joined Bun template", "await Bun.$`stdbuf --inp=0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf inp separate exec", "exec(\"stdbuf --inp 0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf inp separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --inp 0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf inp separate Bun template", "await Bun.$`stdbuf --inp 0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf inpu joined exec", "exec(\"stdbuf --inpu=0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf inpu joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --inpu=0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf inpu joined Bun template", "await Bun.$`stdbuf --inpu=0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf inpu separate exec", "exec(\"stdbuf --inpu 0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf inpu separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --inpu 0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf inpu separate Bun template", "await Bun.$`stdbuf --inpu 0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf input joined exec", "exec(\"stdbuf --input=0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf input joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input=0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf input joined Bun template", "await Bun.$`stdbuf --input=0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf input separate exec", "exec(\"stdbuf --input 0 tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf input separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input 0 tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf input separate Bun template", "await Bun.$`stdbuf --input 0 tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf o joined exec", "exec(\"stdbuf --o=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf o joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --o=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf o joined Bun template", "await Bun.$`stdbuf --o=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf o separate exec", "exec(\"stdbuf --o L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf o separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --o L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf o separate Bun template", "await Bun.$`stdbuf --o L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf ou joined exec", "exec(\"stdbuf --ou=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf ou joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --ou=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf ou joined Bun template", "await Bun.$`stdbuf --ou=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf ou separate exec", "exec(\"stdbuf --ou L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf ou separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --ou L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf ou separate Bun template", "await Bun.$`stdbuf --ou L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf out joined exec", "exec(\"stdbuf --out=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf out joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --out=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf out joined Bun template", "await Bun.$`stdbuf --out=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf out separate exec", "exec(\"stdbuf --out L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf out separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --out L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf out separate Bun template", "await Bun.$`stdbuf --out L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf outp joined exec", "exec(\"stdbuf --outp=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf outp joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --outp=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf outp joined Bun template", "await Bun.$`stdbuf --outp=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf outp separate exec", "exec(\"stdbuf --outp L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf outp separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --outp L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf outp separate Bun template", "await Bun.$`stdbuf --outp L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf outpu joined exec", "exec(\"stdbuf --outpu=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf outpu joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --outpu=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf outpu joined Bun template", "await Bun.$`stdbuf --outpu=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf outpu separate exec", "exec(\"stdbuf --outpu L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf outpu separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --outpu L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf outpu separate Bun template", "await Bun.$`stdbuf --outpu L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf output joined exec", "exec(\"stdbuf --output=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf output joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf output joined Bun template", "await Bun.$`stdbuf --output=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf output separate exec", "exec(\"stdbuf --output L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf output separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf output separate Bun template", "await Bun.$`stdbuf --output L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf e joined exec", "exec(\"stdbuf --e=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf e joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --e=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf e joined Bun template", "await Bun.$`stdbuf --e=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf e separate exec", "exec(\"stdbuf --e L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf e separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --e L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf e separate Bun template", "await Bun.$`stdbuf --e L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf er joined exec", "exec(\"stdbuf --er=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf er joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --er=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf er joined Bun template", "await Bun.$`stdbuf --er=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf er separate exec", "exec(\"stdbuf --er L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf er separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --er L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf er separate Bun template", "await Bun.$`stdbuf --er L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf err joined exec", "exec(\"stdbuf --err=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf err joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --err=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf err joined Bun template", "await Bun.$`stdbuf --err=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf err separate exec", "exec(\"stdbuf --err L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf err separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --err L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf err separate Bun template", "await Bun.$`stdbuf --err L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf erro joined exec", "exec(\"stdbuf --erro=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf erro joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --erro=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf erro joined Bun template", "await Bun.$`stdbuf --erro=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf erro separate exec", "exec(\"stdbuf --erro L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf erro separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --erro L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf erro separate Bun template", "await Bun.$`stdbuf --erro L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf error joined exec", "exec(\"stdbuf --error=L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf error joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error=L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf error joined Bun template", "await Bun.$`stdbuf --error=L tmux ls`", 'tmux-process-start'],
  ["R4 stdbuf error separate exec", "exec(\"stdbuf --error L tmux ls\")", 'tmux-process-start'],
  ["R4 stdbuf error separate shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error L tmux ls\"] )", 'tmux-process-start'],
  ["R4 stdbuf error separate Bun template", "await Bun.$`stdbuf --error L tmux ls`", 'tmux-process-start'],
  ["R3 xargs eof omitted value exec", "exec(\"xargs --eof tmux ls\")", 'tmux-process-start'],
  ["R3 xargs eof omitted value shell -c", "spawn(\"sh\", [\"-c\", \"xargs --eof tmux ls\"])", 'tmux-process-start'],
  ["R3 xargs eof omitted value Bun template", "await Bun.$`xargs --eof tmux ls`", 'tmux-process-start'],
  ["R3 xargs eof command with arguments exec", "exec(\"xargs --eof tmux echo x\")", 'tmux-process-start'],
  ["R3 xargs eof command with arguments shell -c", "spawn(\"sh\", [\"-c\", \"xargs --eof tmux echo x\"])", 'tmux-process-start'],
  ["R3 xargs eof command with arguments Bun template", "await Bun.$`xargs --eof tmux echo x`", 'tmux-process-start'],
  ["R3 xargs replace omitted value exec", "exec(\"xargs --replace tmux ls\")", 'tmux-process-start'],
  ["R3 xargs replace omitted value shell -c", "spawn(\"sh\", [\"-c\", \"xargs --replace tmux ls\"])", 'tmux-process-start'],
  ["R3 xargs replace omitted value Bun template", "await Bun.$`xargs --replace tmux ls`", 'tmux-process-start'],
  ["R3 xargs replace command with arguments exec", "exec(\"xargs --replace tmux echo x\")", 'tmux-process-start'],
  ["R3 xargs replace command with arguments shell -c", "spawn(\"sh\", [\"-c\", \"xargs --replace tmux echo x\"])", 'tmux-process-start'],
  ["R3 xargs replace command with arguments Bun template", "await Bun.$`xargs --replace tmux echo x`", 'tmux-process-start'],
  ["R3 xargs max-lines omitted value exec", "exec(\"xargs --max-lines tmux ls\")", 'tmux-process-start'],
  ["R3 xargs max-lines omitted value shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-lines tmux ls\"])", 'tmux-process-start'],
  ["R3 xargs max-lines omitted value Bun template", "await Bun.$`xargs --max-lines tmux ls`", 'tmux-process-start'],
  ["R3 xargs max-lines command with arguments exec", "exec(\"xargs --max-lines tmux echo x\")", 'tmux-process-start'],
  ["R3 xargs max-lines command with arguments shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-lines tmux echo x\"])", 'tmux-process-start'],
  ["R3 xargs max-lines command with arguments Bun template", "await Bun.$`xargs --max-lines tmux echo x`", 'tmux-process-start'],
  ["R3 stdbuf valid input next exec", "exec(\"stdbuf -i 0 tmux ls\")", 'tmux-process-start'],
  ["R3 stdbuf valid input next shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -i 0 tmux ls\"])", 'tmux-process-start'],
  ["R3 stdbuf valid input next Bun template", "await Bun.$`stdbuf -i 0 tmux ls`", 'tmux-process-start'],
  ["R3 stdbuf valid input attached exec", "exec(\"stdbuf -i0 tmux ls\")", 'tmux-process-start'],
  ["R3 stdbuf valid input attached shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -i0 tmux ls\"])", 'tmux-process-start'],
  ["R3 stdbuf valid input attached Bun template", "await Bun.$`stdbuf -i0 tmux ls`", 'tmux-process-start'],
  ["R3 stdbuf valid input long exec", "exec(\"stdbuf --input 0 tmux ls\")", 'tmux-process-start'],
  ["R3 stdbuf valid input long shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input 0 tmux ls\"])", 'tmux-process-start'],
  ["R3 stdbuf valid input long Bun template", "await Bun.$`stdbuf --input 0 tmux ls`", 'tmux-process-start'],
  ["R3 stdbuf valid input joined exec", "exec(\"stdbuf --input=0 tmux ls\")", 'tmux-process-start'],
  ["R3 stdbuf valid input joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input=0 tmux ls\"])", 'tmux-process-start'],
  ["R3 stdbuf valid input joined Bun template", "await Bun.$`stdbuf --input=0 tmux ls`", 'tmux-process-start'],
  ["R3 xargs valid attached max lines exec", "exec(\"xargs -l1 tmux ls\")", 'tmux-process-start'],
  ["R3 xargs valid attached max lines shell -c", "spawn(\"sh\", [\"-c\", \"xargs -l1 tmux ls\"])", 'tmux-process-start'],
  ["R3 xargs valid attached max lines Bun template", "await Bun.$`xargs -l1 tmux ls`", 'tmux-process-start'],
  ["R3 builtin terminator eval exec", "exec(\"builtin -- eval 'tmux ls'\")", 'tmux-process-start'],
  ["R3 builtin terminator eval shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- eval 'tmux ls'\"])", 'tmux-process-start'],
  ["R3 builtin terminator eval Bun template", "await Bun.$`builtin -- eval 'tmux ls'`", 'tmux-process-start'],
  ["R3 builtin terminator exec exec", "exec(\"builtin -- exec tmux ls\")", 'tmux-process-start'],
  ["R3 builtin terminator exec shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- exec tmux ls\"])", 'tmux-process-start'],
  ["R3 builtin terminator exec Bun template", "await Bun.$`builtin -- exec tmux ls`", 'tmux-process-start'],
  ["R3 builtin terminator command exec exec", "exec(\"builtin -- command exec tmux ls\")", 'tmux-process-start'],
  ["R3 builtin terminator command exec shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- command exec tmux ls\"])", 'tmux-process-start'],
  ["R3 builtin terminator command exec Bun template", "await Bun.$`builtin -- command exec tmux ls`", 'tmux-process-start'],
  // A process start whose command is not a literal and is not listed.
  ['spawn(variable)', 'spawn(tmuxPath, args)', 'unlisted-process-start'],
  ['execSync(`${…} …`)', 'execSync(`${bin} ls`)', 'unlisted-process-start'],
  ['Bun.spawn([variable])', "Bun.spawn([bin, 'ls'])", 'unlisted-process-start'],
  ['Bun.spawn({ cmd: [variable] })', "Bun.spawn({ cmd: [bin, 'ls'] })", 'unlisted-process-start'],
  ['Bun.spawnSync({ cmd }) shorthand', 'Bun.spawnSync({ cmd })', 'unlisted-process-start'],
  ['Bun.$`${…}`', 'await Bun.$`${bin} ls`', 'unlisted-process-start'],
  ['deps.spawnSync(variable)', "deps.spawnSync(bin, ['ls'])", 'unlisted-process-start'],
  ["spawn('sh', ['-c', variable])", "spawn('sh', ['-c', script])", 'unlisted-process-start'],
  ['cp.exec(variable) on a child_process namespace', "import cp from 'child_process'; cp.exec(command)", 'unlisted-process-start'],
  // A raw tmux sub-command named in a string.
  ['kill-session', "const verb = 'kill-session'", 'raw-tmux-subcommand'],
  ['has-session', 'const verb = "has-session"', 'raw-tmux-subcommand'],
  ['start-server', 'const line = `tmux start-server ${flags}`', 'raw-tmux-subcommand'],
  // removed identifiers, and seams.
  ...REMOVED_IDENTIFIERS.flatMap((name): Array<readonly [string, string, Rule]> => [
    [`${name} in code`, `export const x = ${name}`, 'removed-identifier'],
    [`${name} in a string`, `log('${name}')`, 'removed-identifier'],
  ]),
  // stripComments' shapes: a template nested in ${…} holding a quote, a backtick or a quote in a regex
  // literal. Lexed out of step, the `//` in the string after them would be taken for a comment and the
  // call after it cut.
  ['client.delete after a template nested in ${…} holding a quote', "const q = `'${v.replaceAll(\"'\", `'\\\\''`)}'`; const u = `http://host`; await client.delete(x)", 'client-delete'],
  ['client.delete after a backtick in a regex literal', 'const BACKTICK = /[`]/; const u = `http://host`; await client.delete(x)', 'client-delete'],
  ['client.delete after a quote in a regex literal', `const QUOTE = /["']/; const u = 'http://host'; await client.delete(x)`, 'client-delete'],
  // An escaped slash in a regex literal (ci-live/lib/redact.ts's `/\//g`): lexed out of step, its `//` is a comment.
  ['client.delete after an escaped slash in a regex literal', "const s = json.replace(/\\//g, '\\\\/'); await client.delete(x)", 'client-delete'],
]

/** [what the source holds, the synthetic source]: none is a finding. */
const NEGATIVE: ReadonlyArray<readonly [string, string]> = [
  ['Agent configuration identifiers', 'const claude_config_dir = config.claude_config_dir; const key = "CLAUDE_CONFIG_DIR"'],
  ['Agent document and path strings', 'const document = "CLAUDE.md"; const directory = "~/.claude"'],
  ['Agent sentence and longer strings', 'const help = "Use Claude for this Bot"; const names = ["claude-code", "codex client", "cursor_next"]'],
  ['Agent-looking code in ordinary text', 'const example = \'row.agent === "claude"\''],
  ['Agent-looking code in template text', 'const example = `row.agent === "codex"; choices.has(agent)`'],
  ['Agent regex text', 'const pattern = /claude|codex|cursor|row\\.agent === "claude"/'],
  ['Agent template text around a harmless substitution', 'const text = `claude${suffix}cursor`'],
  ['Agent HTTP option', 'const requestOptions = { agent: false }'],
  ['Agent raw field reads and pass-through', 'const agent = row.agent; const options = { agent }; target.agent = agent; send(row.agent)'],
  ['Agent optional and bracket pass-through', 'const agent = row?.["agent"]; send({ agent: row?.agent }); target["agent"] = agent'],
  ['Agent type declarations and queries', 'interface Options { agent: string }; type Agent = Row["agent"]; type Name = typeof agent'],
  ['Row profile receipt fact', 'const parsed = agentProfileForRow(row.agent)?.deliveryTranscript.parseRecord(value)'],
  ['Running Agent profile receipt fact', 'reader.read(runningAgentProfileOf(key)?.deliveryTranscript, row, item, part)'],
  ['Running Agent capability fact', 'if (runningAgentProfileOf(key)?.deliveryTranscript.canRefresh) refresh(key)'],
  ['pagination ordinary property access', 'const next = args.cursor; const invalid = args.cursor !== undefined && typeof args.cursor !== "string"'],
  ['non-Agent comparisons and decisions', 'const match = before.state !== after.state; switch (row.state) { case READY: break }; choices.has(row.state); handlers[row.state]'],
  ...wrapperSources([
    'sudo --ot u tmux ls', 'sudo --ot=u tmux ls', 'sudo --other-user u tmux ls',
    'sudo --other-user=u tmux ls', 'sudo -U u tmux ls', 'sudo -Uu tmux ls',
    ...['-l', '--list', '--li', '-v', '--validate', '-K', '--remove-timestamp', '-e', '--edit']
      .map(option => `sudo ${option} tmux ls`),
    'sudo -l --ot u tmux ls', 'sudo --list --other-user=u tmux ls',
    'runuser -u root tmux --help', 'runuser -u root tmux -c ls',
    'runuser tmux --user=root --command=ls',
    ...['su', 'runuser'].flatMap(wrapper => [
      `${wrapper} -- root echo tmux`, `${wrapper} root -- echo tmux`,
      `${wrapper} -s /bin/echo -c 'tmux ls' root`, `${wrapper} --shell=/bin/echo -- root -c 'tmux ls'`,
      `${wrapper} -- root --help 'tmux ls'`,
    ]),
    'nice --0 echo tmux', 'nice -- --0 tmux ls', 'nice -+0 echo tmux',
    'sudo AUDIT=1 --list tmux ls', 'time -h tmux ls', 'time -V tmux ls',
    'setsid -h tmux ls', 'setsid -V tmux ls', 'doas -L tmux ls',
    'env --null tmux ls', 'env -0 tmux ls',
    'doas -s tmux ls', 'doas -a tmux echo ls',
    'time --output-file tmux echo ls',
    'sudo --pr tmux ls', 'sudo --pr value tmux ls', 'sudo --pr=tmux ls',
    'xargs --max tmux ls', 'ionice --cl tmux ls', 'chrt --sched 1 tmux ls',
    'ionice -p 123 tmux ls', 'ionice --uid=1 tmux ls', 'chrt -p 123 tmux ls',
    'chrt --max tmux ls', 'taskset -pc 0 123 tmux ls',
    'flock -w tmux /tmp/lock echo ls', 'flock 9', 'runuser root tmux ls', 'su root tmux ls',
    "su -c 'echo tmux ls'", "flock /tmp/lock -c 'echo tmux ls'",
    'ionice --class tmux echo ls', 'taskset tmux echo ls', 'chrt tmux echo ls',
    "env --spl='echo tmux ls'", "env --spl='echo x; tmux ls'",
    'xargs --arg-f tmux echo ls', 'sudo --prom tmux echo ls',
    "flock -c 'tmux ls' /tmp/lock", "flock /tmp/lock --comm 'tmux ls'",
    "flock /tmp/lock --command='tmux ls'", "flock /tmp/lock -c 'tmux ls' extra",
    'flock -- /tmp/lock -w 1 tmux ls', 'xargs --max-l 1 tmux ls',
    "runuser -u root -c 'tmux ls'", 'runuser --user=root --shell=/bin/sh tmux ls',
    "su root -c 'tmux ls' --help", "su -c 'tmux ls' --version",
    ...['ionice', 'chrt', 'taskset', 'flock', 'runuser', 'su', 'time', 'nice', 'timeout', 'xargs', 'env', 'sudo']
      .flatMap(wrapper => [`${wrapper} --help tmux ls`, `${wrapper} --version tmux ls`]),
  ]),
  ['a Map delete', 'const pending = new Map<string, number>(); pending.delete(key)'],
  ['a Set delete', 'seen.delete(key)'],
  ['a delete on a map of clients', 'clients.delete(key)'],
  ['client.spawn(params)', 'await client.spawn(params)'],
  ['getClient().spawn({ … })', 'await getClient().spawn({ instance_id: id, cwd })'],
  ['a database exec', "db.exec('PRAGMA journal_mode = WAL;'); db.exec(SCHEMA_SQL)"],
  ['a regex exec', 'const m = RE.exec(line) ?? /x(\\d+)/.exec(text)'],
  ['a log line naming tmux attach -t', 'console.error(`[slack] attach with \\`tmux attach -t ${target}\\``)'],
  ['a log line reading like a call', "console.error('[slack] retrying spawn (single retry)')"],
  ["the settings module's tmux table name", `export const AD_TMUX_TABLE = '${AD_TMUX_TABLE}'`],
  ['a literal start that is not tmux', "spawn('which', ['cozempic']); spawnSync('bash', [script, file], { stdio: 'inherit' })"],
  ['a shell -c string that is not tmux', "execFileSync('sh', ['-c', 'command -v jq >/dev/null 2>&1'], { stdio: 'ignore' })"],
  ["quoted tmux command text", "exec('echo \"ready; tmux ls\"')"],
  ["single quoted substitution text", "exec(\"echo '$(tmux ls)'\")"],
  ["wrapped benign shell", "exec('nohup env MODE=test sudo -u root sh -c \"echo tmux\"')"],
  ["compound benign commands", "exec(\"echo ready; true && printf tmux | cat\")"],
  ['declarations named like a start', 'interface Deps { spawnSync(cmd: string, args: string[]): number }; function exec(command: string): void {}'],
  ['the attach target builder that stays', 'const target = tmuxExactSessionTarget(name)'],
  // stripComments' shapes: lexed out of step, the comment after them would be kept as literal text.
  ['a commented word after a template nested in ${…} holding a quote', "const q = `'${v.replaceAll(\"'\", `'\\\\''`)}'`\n// include_finished\nconst t = `done`"],
  ['a commented word after a backtick in a regex literal', 'const BACKTICK = /[`]/\n// include_finished\nconst t = `done`'],
  ['a commented word after a quote in a regex literal', "const QUOTE = /'/ // include_finished, isn't it"],
  ["F1 inert shell comment", "exec(\"echo ok # ; tmux ls\")"],
  ["F1 comment quote and substitution", "exec(\"echo ok # \\\" $(tmux ls) `tmux ls`\")"],
  ["F1 quoted separators", "exec(\"echo '; tmux ls'\")"],
  ["F1 escaped separator", "exec(\"echo x\\\\; tmux ls\")"],
  ["F1 escaped substitution", "exec(\"echo \\\\$\\\\(tmux ls\\\\)\")"],
  ["F2 literal backslash n", "exec(\"echo x\\\\ntmux ls\")"],
  ["F2 quoted literal backslash n", "exec(\"echo \\\"x\\\\ntmux ls\\\"\")"],
  ["F2 nested quoted prose", "exec(\"sh -c 'echo \\\"tmux ls\\\"'\")"],
  ["F4 sudo benign", "exec(\"sudo -nu root echo tmux ls\")"],
  ["F4 env split benign", "exec(\"env -S \\\"echo tmux ls\\\"\")"],
  ["F4 shell clustered benign", "exec(\"sh -ce \\\"echo tmux ls\\\"\")"],
  ["F5 quoted subshell", "exec(\"echo \\\"(tmux ls)\\\"\")"],
  ["F5 escaped parentheses", "exec(\"echo \\\\(tmux ls\\\\)\")"],
  ["F3 quoted template tail", "await Bun.$`echo ${ready} \"x; tmux ls\"`"],
  ["F3 escaped template separator", "exec(`echo ${ready} x\\\\; tmux ls`)"],
  ["F1 embedded hash", "exec(\"echo x# ; echo tmux\")"],
  ["F1 escaped backtick", "exec(\"echo \\\\`tmux ls\\\\`\")"],
  ["F1 literal template comment", "exec(`echo ok # ; tmux ls`)"],
  ["F3 quoted template span after interpolation", "exec(`echo ${ready} \"x; tmux ls\"`)"],
  ["F3 comment template tail", "exec(`echo ${ready} # ; tmux ls`)"],
  ["F4 env option as data", "exec(\"env echo -S \\\"tmux ls\\\"\")"],
  ["F4 command query", "exec(\"command -v tmux\")"],
  ["F1 continued comment", "exec(\"echo \\\\\\n# ; tmux ls\")"],
  ["F1 quoted reserved word", "exec(\"'if' tmux ls\")"],
  ["F1 quoted assignment", "exec(\"'X=y' tmux ls\")"],
  ["F5 arithmetic variable", "exec(\"echo $((tmux + 1))\")"],
  ["F5 arithmetic command", "exec(\"((tmux += 1))\")"],
  ["F4 env unset operand", "exec(\"env -uS \\\"tmux ls\\\"\")"],
  ["R2 env -S semicolon", "exec(\"env -S 'echo x; tmux ls'\")"],
  ["R2 env -S pipe", "exec(\"env -S 'echo x | tmux ls'\")"],
  ["R2 env -S and", "exec(\"env -S 'echo x && tmux ls'\")"],
  ["R2 env --split-string= semicolon", "exec(\"env --split-string='echo x; tmux ls'\")"],
  ["R2 env --split-string= pipe", "exec(\"env --split-string='echo x | tmux ls'\")"],
  ["R2 env --split-string= and", "exec(\"env --split-string='echo x && tmux ls'\")"],
  ["R2 env -iS semicolon", "exec(\"env -iS'echo x; tmux ls'\")"],
  ["R2 env -iS pipe", "exec(\"env -iS'echo x | tmux ls'\")"],
  ["R2 env -iS and", "exec(\"env -iS'echo x && tmux ls'\")"],
  ["R2 env keyword argv", "exec(\"env -S 'if tmux ls'\")"],
  ["R2 env negation argv", "exec(\"env -S '! tmux ls'\")"],
  ["R2 env substitution argv", "exec(\"env -S 'echo $(tmux ls)'\")"],
  ["R2 env data in trailing argv", "exec(\"env -S echo 'x; tmux ls'\")"],
  ["R1 redirection quoted text exec", "exec(\"echo \\\">\\\" tmux ls\")"],
  ["R1 redirection quoted text shell -c", "spawn(\"sh\", [\"-c\", \"echo \\\">\\\" tmux ls\"])"],
  ["R1 redirection quoted text Bun template", "await Bun.$`echo \">\" tmux ls`"],
  ["R1 redirection named operand exec", "exec(\"echo x >tmux\")"],
  ["R1 redirection named operand shell -c", "spawn(\"sh\", [\"-c\", \"echo x >tmux\"])"],
  ["R1 redirection named operand Bun template", "await Bun.$`echo x >tmux`"],
  ["R1 redirection quoted operand exec", "exec(\"echo x >\\\"tmux\\\"\")"],
  ["R1 redirection quoted operand shell -c", "spawn(\"sh\", [\"-c\", \"echo x >\\\"tmux\\\"\"])"],
  ["R1 redirection quoted operand Bun template", "await Bun.$`echo x >\"tmux\"`"],
  ["R1 redirection leading named operand exec", "exec(\"2>tmux echo x\")"],
  ["R1 redirection leading named operand shell -c", "spawn(\"sh\", [\"-c\", \"2>tmux echo x\"])"],
  ["R1 redirection leading named operand Bun template", "await Bun.$`2>tmux echo x`"],
  ["R1 redirection benign exec", "exec(\">/tmp/cscb-audit echo tmux\")"],
  ["R1 redirection benign shell -c", "spawn(\"sh\", [\"-c\", \">/tmp/cscb-audit echo tmux\"])"],
  ["R1 redirection benign Bun template", "await Bun.$`>/tmp/cscb-audit echo tmux`"],
  ["R1 eval benign exec", "exec(\"eval 'echo tmux'\")"],
  ["R1 eval benign shell -c", "spawn(\"sh\", [\"-c\", \"eval 'echo tmux'\"])"],
  ["R1 eval benign Bun template", "await Bun.$`eval 'echo tmux'`"],
  ["R1 eval echo data exec", "exec(\"echo 'echo ready; tmux ls'\")"],
  ["R1 eval echo data shell -c", "spawn(\"sh\", [\"-c\", \"echo 'echo ready; tmux ls'\"])"],
  ["R1 eval echo data Bun template", "await Bun.$`echo 'echo ready; tmux ls'`"],
  ["R1 eval printf data exec", "exec(\"printf '%s' 'echo ready; tmux ls'\")"],
  ["R1 eval printf data shell -c", "spawn(\"sh\", [\"-c\", \"printf '%s' 'echo ready; tmux ls'\"])"],
  ["R1 eval printf data Bun template", "await Bun.$`printf '%s' 'echo ready; tmux ls'`"],
  ["R1 plus benign operand exec", "exec(\"sh +o tmux -c 'echo ok'\")"],
  ["R1 plus benign operand shell -c", "spawn(\"sh\", [\"-c\", \"sh +o tmux -c 'echo ok'\"])"],
  ["R1 plus benign operand Bun template", "await Bun.$`sh +o tmux -c 'echo ok'`"],
  ["R2w xargs replace operand exec", "exec(\"xargs -I tmux echo x\")"],
  ["R2w xargs replace operand shell -c", "spawn(\"sh\", [\"-c\", \"xargs -I tmux echo x\"])"],
  ["R2w xargs replace operand Bun template", "await Bun.$`xargs -I tmux echo x`"],
  ["R2w stdbuf output operand exec", "exec(\"stdbuf -o tmux echo x\")"],
  ["R2w stdbuf output operand shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -o tmux echo x\"])"],
  ["R2w stdbuf output operand Bun template", "await Bun.$`stdbuf -o tmux echo x`"],
  ["R2w time output operand exec", "exec(\"time -o tmux echo x\")"],
  ["R2w time output operand shell -c", "spawn(\"sh\", [\"-c\", \"time -o tmux echo x\"])"],
  ["R2w time output operand Bun template", "await Bun.$`time -o tmux echo x`"],
  ["R2w xargs data exec", "exec(\"xargs echo tmux\")"],
  ["R2w xargs data shell -c", "spawn(\"sh\", [\"-c\", \"xargs echo tmux\"])"],
  ["R2w xargs data Bun template", "await Bun.$`xargs echo tmux`"],
  ["R2w timeout data exec", "exec(\"timeout 5 echo tmux\")"],
  ["R2w timeout data shell -c", "spawn(\"sh\", [\"-c\", \"timeout 5 echo tmux\"])"],
  ["R2w timeout data Bun template", "await Bun.$`timeout 5 echo tmux`"],
  ["R2w timeout duration operand exec", "exec(\"timeout tmux echo x\")"],
  ["R2w timeout duration operand shell -c", "spawn(\"sh\", [\"-c\", \"timeout tmux echo x\"])"],
  ["R2w timeout duration operand Bun template", "await Bun.$`timeout tmux echo x`"],
  ["R2w nice adjustment operand exec", "exec(\"nice -n tmux echo x\")"],
  ["R2w nice adjustment operand shell -c", "spawn(\"sh\", [\"-c\", \"nice -n tmux echo x\"])"],
  ["R2w nice adjustment operand Bun template", "await Bun.$`nice -n tmux echo x`"],
  ["R2w doas user operand exec", "exec(\"doas -u tmux echo x\")"],
  ["R2w doas user operand shell -c", "spawn(\"sh\", [\"-c\", \"doas -u tmux echo x\"])"],
  ["R2w doas user operand Bun template", "await Bun.$`doas -u tmux echo x`"],
  ["R2w doas config operand exec", "exec(\"doas -C tmux echo x\")"],
  ["R2w doas config operand shell -c", "spawn(\"sh\", [\"-c\", \"doas -C tmux echo x\"])"],
  ["R2w doas config operand Bun template", "await Bun.$`doas -C tmux echo x`"],
  ["R2w time benign format exec", "exec(\"time --format tmux echo x\")"],
  ["R2w time benign format shell -c", "spawn(\"sh\", [\"-c\", \"time --format tmux echo x\"])"],
  ["R2w time benign format Bun template", "await Bun.$`time --format tmux echo x`"],
  ["R2w time benign format joined exec", "exec(\"time --format=tmux echo x\")"],
  ["R2w time benign format joined shell -c", "spawn(\"sh\", [\"-c\", \"time --format=tmux echo x\"])"],
  ["R2w time benign format joined Bun template", "await Bun.$`time --format=tmux echo x`"],
  ["R2w time benign output exec", "exec(\"time --output tmux echo x\")"],
  ["R2w time benign output shell -c", "spawn(\"sh\", [\"-c\", \"time --output tmux echo x\"])"],
  ["R2w time benign output Bun template", "await Bun.$`time --output tmux echo x`"],
  ["R2w time benign output joined exec", "exec(\"time --output=tmux echo x\")"],
  ["R2w time benign output joined shell -c", "spawn(\"sh\", [\"-c\", \"time --output=tmux echo x\"])"],
  ["R2w time benign output joined Bun template", "await Bun.$`time --output=tmux echo x`"],
  ["R2w nice benign adjustment exec", "exec(\"nice --adjustment tmux echo x\")"],
  ["R2w nice benign adjustment shell -c", "spawn(\"sh\", [\"-c\", \"nice --adjustment tmux echo x\"])"],
  ["R2w nice benign adjustment Bun template", "await Bun.$`nice --adjustment tmux echo x`"],
  ["R2w nice benign adjustment joined exec", "exec(\"nice --adjustment=tmux echo x\")"],
  ["R2w nice benign adjustment joined shell -c", "spawn(\"sh\", [\"-c\", \"nice --adjustment=tmux echo x\"])"],
  ["R2w nice benign adjustment joined Bun template", "await Bun.$`nice --adjustment=tmux echo x`"],
  ["R2w timeout benign signal exec", "exec(\"timeout --signal tmux 5 echo x\")"],
  ["R2w timeout benign signal shell -c", "spawn(\"sh\", [\"-c\", \"timeout --signal tmux 5 echo x\"])"],
  ["R2w timeout benign signal Bun template", "await Bun.$`timeout --signal tmux 5 echo x`"],
  ["R2w timeout benign signal joined exec", "exec(\"timeout --signal=tmux 5 echo x\")"],
  ["R2w timeout benign signal joined shell -c", "spawn(\"sh\", [\"-c\", \"timeout --signal=tmux 5 echo x\"])"],
  ["R2w timeout benign signal joined Bun template", "await Bun.$`timeout --signal=tmux 5 echo x`"],
  ["R2w timeout benign kill-after exec", "exec(\"timeout --kill-after tmux 5 echo x\")"],
  ["R2w timeout benign kill-after shell -c", "spawn(\"sh\", [\"-c\", \"timeout --kill-after tmux 5 echo x\"])"],
  ["R2w timeout benign kill-after Bun template", "await Bun.$`timeout --kill-after tmux 5 echo x`"],
  ["R2w timeout benign kill-after joined exec", "exec(\"timeout --kill-after=tmux 5 echo x\")"],
  ["R2w timeout benign kill-after joined shell -c", "spawn(\"sh\", [\"-c\", \"timeout --kill-after=tmux 5 echo x\"])"],
  ["R2w timeout benign kill-after joined Bun template", "await Bun.$`timeout --kill-after=tmux 5 echo x`"],
  ["R2w stdbuf benign input exec", "exec(\"stdbuf --input tmux echo x\")"],
  ["R2w stdbuf benign input shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input tmux echo x\"])"],
  ["R2w stdbuf benign input Bun template", "await Bun.$`stdbuf --input tmux echo x`"],
  ["R2w stdbuf benign input joined exec", "exec(\"stdbuf --input=tmux echo x\")"],
  ["R2w stdbuf benign input joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --input=tmux echo x\"])"],
  ["R2w stdbuf benign input joined Bun template", "await Bun.$`stdbuf --input=tmux echo x`"],
  ["R2w stdbuf benign output exec", "exec(\"stdbuf --output tmux echo x\")"],
  ["R2w stdbuf benign output shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output tmux echo x\"])"],
  ["R2w stdbuf benign output Bun template", "await Bun.$`stdbuf --output tmux echo x`"],
  ["R2w stdbuf benign output joined exec", "exec(\"stdbuf --output=tmux echo x\")"],
  ["R2w stdbuf benign output joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --output=tmux echo x\"])"],
  ["R2w stdbuf benign output joined Bun template", "await Bun.$`stdbuf --output=tmux echo x`"],
  ["R2w stdbuf benign error exec", "exec(\"stdbuf --error tmux echo x\")"],
  ["R2w stdbuf benign error shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error tmux echo x\"])"],
  ["R2w stdbuf benign error Bun template", "await Bun.$`stdbuf --error tmux echo x`"],
  ["R2w stdbuf benign error joined exec", "exec(\"stdbuf --error=tmux echo x\")"],
  ["R2w stdbuf benign error joined shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --error=tmux echo x\"])"],
  ["R2w stdbuf benign error joined Bun template", "await Bun.$`stdbuf --error=tmux echo x`"],
  ["R2w xargs benign arg-file exec", "exec(\"xargs --arg-file tmux echo x\")"],
  ["R2w xargs benign arg-file shell -c", "spawn(\"sh\", [\"-c\", \"xargs --arg-file tmux echo x\"])"],
  ["R2w xargs benign arg-file Bun template", "await Bun.$`xargs --arg-file tmux echo x`"],
  ["R2w xargs benign arg-file joined exec", "exec(\"xargs --arg-file=tmux echo x\")"],
  ["R2w xargs benign arg-file joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --arg-file=tmux echo x\"])"],
  ["R2w xargs benign arg-file joined Bun template", "await Bun.$`xargs --arg-file=tmux echo x`"],
  ["R2w xargs benign delimiter exec", "exec(\"xargs --delimiter tmux echo x\")"],
  ["R2w xargs benign delimiter shell -c", "spawn(\"sh\", [\"-c\", \"xargs --delimiter tmux echo x\"])"],
  ["R2w xargs benign delimiter Bun template", "await Bun.$`xargs --delimiter tmux echo x`"],
  ["R2w xargs benign delimiter joined exec", "exec(\"xargs --delimiter=tmux echo x\")"],
  ["R2w xargs benign delimiter joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --delimiter=tmux echo x\"])"],
  ["R2w xargs benign delimiter joined Bun template", "await Bun.$`xargs --delimiter=tmux echo x`"],
  ["R2w xargs benign eof joined exec", "exec(\"xargs --eof=tmux echo x\")"],
  ["R2w xargs benign eof joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --eof=tmux echo x\"])"],
  ["R2w xargs benign eof joined Bun template", "await Bun.$`xargs --eof=tmux echo x`"],
  ["R2w xargs benign replace joined exec", "exec(\"xargs --replace=tmux echo x\")"],
  ["R2w xargs benign replace joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --replace=tmux echo x\"])"],
  ["R2w xargs benign replace joined Bun template", "await Bun.$`xargs --replace=tmux echo x`"],
  ["R2w xargs benign max-lines joined exec", "exec(\"xargs --max-lines=tmux echo x\")"],
  ["R2w xargs benign max-lines joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-lines=tmux echo x\"])"],
  ["R2w xargs benign max-lines joined Bun template", "await Bun.$`xargs --max-lines=tmux echo x`"],
  ["R2w xargs benign max-args exec", "exec(\"xargs --max-args tmux echo x\")"],
  ["R2w xargs benign max-args shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-args tmux echo x\"])"],
  ["R2w xargs benign max-args Bun template", "await Bun.$`xargs --max-args tmux echo x`"],
  ["R2w xargs benign max-args joined exec", "exec(\"xargs --max-args=tmux echo x\")"],
  ["R2w xargs benign max-args joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-args=tmux echo x\"])"],
  ["R2w xargs benign max-args joined Bun template", "await Bun.$`xargs --max-args=tmux echo x`"],
  ["R2w xargs benign max-procs exec", "exec(\"xargs --max-procs tmux echo x\")"],
  ["R2w xargs benign max-procs shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-procs tmux echo x\"])"],
  ["R2w xargs benign max-procs Bun template", "await Bun.$`xargs --max-procs tmux echo x`"],
  ["R2w xargs benign max-procs joined exec", "exec(\"xargs --max-procs=tmux echo x\")"],
  ["R2w xargs benign max-procs joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-procs=tmux echo x\"])"],
  ["R2w xargs benign max-procs joined Bun template", "await Bun.$`xargs --max-procs=tmux echo x`"],
  ["R2w xargs benign max-chars exec", "exec(\"xargs --max-chars tmux echo x\")"],
  ["R2w xargs benign max-chars shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-chars tmux echo x\"])"],
  ["R2w xargs benign max-chars Bun template", "await Bun.$`xargs --max-chars tmux echo x`"],
  ["R2w xargs benign max-chars joined exec", "exec(\"xargs --max-chars=tmux echo x\")"],
  ["R2w xargs benign max-chars joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-chars=tmux echo x\"])"],
  ["R2w xargs benign max-chars joined Bun template", "await Bun.$`xargs --max-chars=tmux echo x`"],
  ["R2w xargs benign process-slot-var exec", "exec(\"xargs --process-slot-var tmux echo x\")"],
  ["R2w xargs benign process-slot-var shell -c", "spawn(\"sh\", [\"-c\", \"xargs --process-slot-var tmux echo x\"])"],
  ["R2w xargs benign process-slot-var Bun template", "await Bun.$`xargs --process-slot-var tmux echo x`"],
  ["R2w xargs benign process-slot-var joined exec", "exec(\"xargs --process-slot-var=tmux echo x\")"],
  ["R2w xargs benign process-slot-var joined shell -c", "spawn(\"sh\", [\"-c\", \"xargs --process-slot-var=tmux echo x\"])"],
  ["R2w xargs benign process-slot-var joined Bun template", "await Bun.$`xargs --process-slot-var=tmux echo x`"],
  ["R2w time help is inert exec", "exec(\"time --help tmux ls\")"],
  ["R2w time help is inert shell -c", "spawn(\"sh\", [\"-c\", \"time --help tmux ls\"])"],
  ["R2w time help is inert Bun template", "await Bun.$`time --help tmux ls`"],
  ["R2w nice help is inert exec", "exec(\"nice --help tmux ls\")"],
  ["R2w nice help is inert shell -c", "spawn(\"sh\", [\"-c\", \"nice --help tmux ls\"])"],
  ["R2w nice help is inert Bun template", "await Bun.$`nice --help tmux ls`"],
  ["R2w timeout help is inert exec", "exec(\"timeout --help tmux ls\")"],
  ["R2w timeout help is inert shell -c", "spawn(\"sh\", [\"-c\", \"timeout --help tmux ls\"])"],
  ["R2w timeout help is inert Bun template", "await Bun.$`timeout --help tmux ls`"],
  ["R2w setsid help is inert exec", "exec(\"setsid --help tmux ls\")"],
  ["R2w setsid help is inert shell -c", "spawn(\"sh\", [\"-c\", \"setsid --help tmux ls\"])"],
  ["R2w setsid help is inert Bun template", "await Bun.$`setsid --help tmux ls`"],
  ["R2w stdbuf help is inert exec", "exec(\"stdbuf --help tmux ls\")"],
  ["R2w stdbuf help is inert shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --help tmux ls\"])"],
  ["R2w stdbuf help is inert Bun template", "await Bun.$`stdbuf --help tmux ls`"],
  ["R2w xargs help is inert exec", "exec(\"xargs --help tmux ls\")"],
  ["R2w xargs help is inert shell -c", "spawn(\"sh\", [\"-c\", \"xargs --help tmux ls\"])"],
  ["R2w xargs help is inert Bun template", "await Bun.$`xargs --help tmux ls`"],
  ["R2w doas help is inert exec", "exec(\"doas --help tmux ls\")"],
  ["R2w doas help is inert shell -c", "spawn(\"sh\", [\"-c\", \"doas --help tmux ls\"])"],
  ["R2w doas help is inert Bun template", "await Bun.$`doas --help tmux ls`"],
  ["R3 xargs eof following word is executable exec", "exec(\"xargs --eof END tmux ls\")"],
  ["R3 xargs eof following word is executable shell -c", "spawn(\"sh\", [\"-c\", \"xargs --eof END tmux ls\"])"],
  ["R3 xargs eof following word is executable Bun template", "await Bun.$`xargs --eof END tmux ls`"],
  ["R3 xargs replace following word is executable exec", "exec(\"xargs --replace {} tmux ls\")"],
  ["R3 xargs replace following word is executable shell -c", "spawn(\"sh\", [\"-c\", \"xargs --replace {} tmux ls\"])"],
  ["R3 xargs replace following word is executable Bun template", "await Bun.$`xargs --replace {} tmux ls`"],
  ["R3 xargs max-lines following word is executable exec", "exec(\"xargs --max-lines 1 tmux ls\")"],
  ["R3 xargs max-lines following word is executable shell -c", "spawn(\"sh\", [\"-c\", \"xargs --max-lines 1 tmux ls\"])"],
  ["R3 xargs max-lines following word is executable Bun template", "await Bun.$`xargs --max-lines 1 tmux ls`"],
  ["R3 builtin external is inert exec", "exec(\"builtin tmux ls\")"],
  ["R3 builtin external is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin tmux ls\"])"],
  ["R3 builtin external is inert Bun template", "await Bun.$`builtin tmux ls`"],
  ["R3 doas config check is inert exec", "exec(\"doas -C config tmux ls\")"],
  ["R3 doas config check is inert shell -c", "spawn(\"sh\", [\"-c\", \"doas -C config tmux ls\"])"],
  ["R3 doas config check is inert Bun template", "await Bun.$`doas -C config tmux ls`"],
  ["R3 stdbuf needs a mode exec", "exec(\"stdbuf tmux ls\")"],
  ["R3 stdbuf needs a mode shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf tmux ls\"])"],
  ["R3 stdbuf needs a mode Bun template", "await Bun.$`stdbuf tmux ls`"],
  ["R3 builtin terminator external is inert exec", "exec(\"builtin -- tmux ls\")"],
  ["R3 builtin terminator external is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- tmux ls\"])"],
  ["R3 builtin terminator external is inert Bun template", "await Bun.$`builtin -- tmux ls`"],
  ["R3 builtin wrapper is not a builtin exec", "exec(\"builtin nice -n 5 tmux ls\")"],
  ["R3 builtin wrapper is not a builtin shell -c", "spawn(\"sh\", [\"-c\", \"builtin nice -n 5 tmux ls\"])"],
  ["R3 builtin wrapper is not a builtin Bun template", "await Bun.$`builtin nice -n 5 tmux ls`"],
  ["R3 builtin terminator wrapper is inert exec", "exec(\"builtin -- nice -n 5 tmux ls\")"],
  ["R3 builtin terminator wrapper is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- nice -n 5 tmux ls\"])"],
  ["R3 builtin terminator wrapper is inert Bun template", "await Bun.$`builtin -- nice -n 5 tmux ls`"],
  ["R3 builtin external env is inert exec", "exec(\"builtin env tmux ls\")"],
  ["R3 builtin external env is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin env tmux ls\"])"],
  ["R3 builtin external env is inert Bun template", "await Bun.$`builtin env tmux ls`"],
  ["R3 doas attached config check is inert exec", "exec(\"doas -Cconfig tmux ls\")"],
  ["R3 doas attached config check is inert shell -c", "spawn(\"sh\", [\"-c\", \"doas -Cconfig tmux ls\"])"],
  ["R3 doas attached config check is inert Bun template", "await Bun.$`doas -Cconfig tmux ls`"],
  ["R3 doas clustered config check is inert exec", "exec(\"doas -nCconfig tmux ls\")"],
  ["R3 doas clustered config check is inert shell -c", "spawn(\"sh\", [\"-c\", \"doas -nCconfig tmux ls\"])"],
  ["R3 doas clustered config check is inert Bun template", "await Bun.$`doas -nCconfig tmux ls`"],
  ["R3 stdbuf unrelated option is not mode exec", "exec(\"stdbuf -v tmux ls\")"],
  ["R3 stdbuf unrelated option is not mode shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -v tmux ls\"])"],
  ["R3 stdbuf unrelated option is not mode Bun template", "await Bun.$`stdbuf -v tmux ls`"],
  ["R3 stdbuf terminator cannot supply mode exec", "exec(\"stdbuf -- tmux ls\")"],
  ["R3 stdbuf terminator cannot supply mode shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf -- tmux ls\"])"],
  ["R3 stdbuf terminator cannot supply mode Bun template", "await Bun.$`stdbuf -- tmux ls`"],
  ["R4 builtin nested external is inert exec", "exec(\"builtin builtin tmux ls\")"],
  ["R4 builtin nested external is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin builtin tmux ls\"] )"],
  ["R4 builtin nested external is inert Bun template", "await Bun.$`builtin builtin tmux ls`"],
  ["R4 builtin nested terminated external is inert exec", "exec(\"builtin -- builtin -- tmux ls\")"],
  ["R4 builtin nested terminated external is inert shell -c", "spawn(\"sh\", [\"-c\", \"builtin -- builtin -- tmux ls\"] )"],
  ["R4 builtin nested terminated external is inert Bun template", "await Bun.$`builtin -- builtin -- tmux ls`"],
  ["R4 stdbuf joined abbreviated mode data exec", "exec(\"stdbuf --out=0 echo tmux\")"],
  ["R4 stdbuf joined abbreviated mode data shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --out=0 echo tmux\"] )"],
  ["R4 stdbuf joined abbreviated mode data Bun template", "await Bun.$`stdbuf --out=0 echo tmux`"],
  ["R4 stdbuf separate abbreviated mode data exec", "exec(\"stdbuf --out tmux echo x\")"],
  ["R4 stdbuf separate abbreviated mode data shell -c", "spawn(\"sh\", [\"-c\", \"stdbuf --out tmux echo x\"] )"],
  ["R4 stdbuf separate abbreviated mode data Bun template", "await Bun.$`stdbuf --out tmux echo x`"],
  // Each planted violation inside a line comment and a block comment.
  ...PLANTED.flatMap(([what, source]): Array<readonly [string, string]> => [
    [`${what}, in a line comment`, `// ${source}`],
    [`${what}, in a block comment`, `/* ${source} */`],
  ]),
]

const findingsOf = (file: string, source: string, listed: readonly NonLiteralStart[] = []): Array<Pick<Finding, 'file' | 'rule'>> =>
  auditSources([[file, source]], listed).map(({ file: f, rule }) => ({ file: f, rule }))

const plantedFile = (what: string): string => `planted/${what.replace(/[^\w]+/g, '-')}.ts`

describe('each rule finds its planted violation; negative controls are no finding', () => {
  test.each(PLANTED)('%s: one finding of its rule, naming the synthetic file', (what, source, rule) => {
    const file = plantedFile(what)
    expect(findingsOf(file, source)).toEqual([{ file, rule }])
  })

  test.each(NEGATIVE)('%s: no finding', (what, source) => {
    expect(findingsOf(plantedFile(what), source)).toEqual([])
  })

  test.each(PLANTED.filter(([, , rule]) => rule === 'agent-ownership'))('%s: permitted only in the profile module', (_what, source) => {
    expect(findingsOf(AGENT_RULE_OWNER, source)).toEqual([])
    const file = `nested/${AGENT_RULE_OWNER}`
    expect(findingsOf(file, source)).toEqual([{ file, rule: 'agent-ownership' }])
  })

  // One representative of each earlier rule proves the allowance is not a file exemption.
  test.each([...new Map(PLANTED.filter(([, , rule]) => rule !== 'agent-ownership').map(row => [row[2], row])).values()])(
    '%s: the profile module still obeys %s', (_what, source, rule) => {
      expect(findingsOf(AGENT_RULE_OWNER, source)).toEqual([{ file: AGENT_RULE_OWNER, rule }])
    },
  )
})

describe('the lexer stays in step through every real src/ file', () => {
  // A violation appended to a copy of each file is found, and the same text in a trailing
  // comment is not: a literal or comment lexed out of step would hide the one or keep the other.
  test.each<readonly [string, Rule]>([
    ['await client.delete(x)', 'client-delete'],
    ["spawn('tmux', ['ls'])", 'tmux-process-start'],
    ['const selected = "cl\\u0061ude"', 'agent-ownership'],
    ['const changed = before.agent !== after.agent', 'agent-ownership'],
    ['switch (row.agent) { case DEFAULT_AGENT: break }', 'agent-ownership'],
    ['const supported = choices.has(row.agent)', 'agent-ownership'],
  ])('%s appended to each src/ file is its one finding; commented out, none', (planted, rule) => {
    const sources = rule === 'agent-ownership' ? SRC_FILES.filter(([file]) => file !== AGENT_RULE_OWNER) : SRC_FILES
    const appended = sources.map(([file, text]) => [file, `${text}\n${planted}\n`] as const)
    expect(auditSources(appended, NON_LITERAL_STARTS).map(({ file, rule: r }) => [file, r])).toEqual(sources.map(([file]) => [file, rule]))
    const commented = SRC_FILES.map(([file, text]) => [file, `${text}\n// ${planted}\n/* ${planted} */\n`] as const)
    expect(auditSources(commented, NON_LITERAL_STARTS)).toEqual([])
  })
})

describe('the closed list of non-literal process starts is keyed by file, callee and command', () => {
  const file = 'planted/listed.ts'
  const source = "deps.spawnSync(process.execPath, [process.argv[1], 'stop'])"
  const entry: NonLiteralStart = { file, callee: 'deps.spawnSync', command: 'process.execPath', reason: 'planted' }

  test('a listed start is no finding', () => {
    expect(findingsOf(file, source, [entry])).toEqual([])
  })

  test.each<readonly [string, NonLiteralStart]>([
    ['another file', { ...entry, file: 'planted/other.ts' }],
    ['another callee', { ...entry, callee: 'deps.spawnDaemon' }],
    ['another command', { ...entry, command: 'tmuxPath' }],
  ])('an entry for %s: the start is unlisted and the entry stale', (_what, other) => {
    expect(findingsOf(file, source, [other])).toEqual([
      { file, rule: 'unlisted-process-start' },
      { file: other.file, rule: 'stale-process-start-entry' },
    ])
  })

  test('an entry that matches no start is stale', () => {
    expect(findingsOf(file, 'const nothing = 0', [entry])).toEqual([{ file, rule: 'stale-process-start-entry' }])
  })
})

// ---------------------------------------------------------------------------
// By-name recognition of a class the client declares
// ---------------------------------------------------------------------------

type ByNameRule = 'class-name-comparison' | 'class-name-lookup' | 'class-by-name-call' | 'base-error-named'

interface ByNameFinding {
  /** The file, relative to the repository root. */
  readonly file: string
  readonly rule: ByNameRule
  /** The class names the finding reads, sorted; empty for a base error named through a variable. */
  readonly names: readonly string[]
  /** `line: code` of the finding, for the failure message only. */
  readonly at: string
}

/**
 * The classes the installed client declares: each export of its namespace
 * that is a subclass of its `AgentDirectorError`, [export name, class]. Read
 * from the client, never listed here, so a class a later client adds is
 * audited with no change to this file.
 */
const CLIENT_CLASS_EXPORTS: ReadonlyArray<readonly [string, { readonly name: string }]> = Object.entries(agentDirectorClient as Record<string, unknown>)
  .filter((entry): entry is [string, { readonly name: string }] => typeof entry[1] === 'function' && entry[1].prototype instanceof agentDirectorClient.AgentDirectorError)

/** Every class name the audit guards: the installed client's classes. */
const CLASS_NAMES: ReadonlySet<string> = new Set(CLIENT_CLASS_EXPORTS.map(([name]) => name))

/**
 * The only by-name uses of a class the client declares that the tree keeps,
 * each a finding of `rule` reading `name` in `file`, and nothing else:
 * `ErrAmbiguousRequest` and `ErrPermissionRequestNotFound`, which
 * table does not list and ruling keeps as they are; the
 * version gate's three system-install comparisons; and the checked kill's
 * GONE-name log label. Every other class, at these files included, is decided
 * by `instanceof`. The released client declares the A-13 rows too
 * (`ErrInternal`, `ErrConfigMalformed`, the three store-open names). Only
 * the explicitly guarded unknown-envelope helper decodes their old names;
 * CSCB's `UnknownError` wrapper is not a declared client class.
 */
interface SanctionedByName {
  readonly file: string
  readonly name: string
  readonly rule: ByNameRule
  readonly reason: string
}

const SANCTIONED_BY_NAME: readonly SanctionedByName[] = [
  { file: 'src/permission-click-handler.ts', name: 'ErrAmbiguousRequest', rule: 'class-name-comparison', reason: "decide's defense-in-depth backstop and its trail class" },
  { file: 'src/agent-director-client.ts', name: 'ErrPermissionRequestNotFound', rule: 'class-name-comparison', reason: "the permission poller's sentinel matcher (isErrPermissionRequestNotFound)" },
  { file: 'tests/test-helpers/agent-director-stub.ts', name: 'ErrAmbiguousRequest', rule: 'base-error-named', reason: "the stub's base-error builder, which the click handler's comparison matches" },
  { file: 'tests/test-helpers/agent-director-stub.ts', name: 'ErrPermissionRequestNotFound', rule: 'base-error-named', reason: "the stub's base-error builder, which the sentinel matcher matches" },
  // The version gate classifies `resolveSystemBinary()`'s system-install errors
  // by name and reads their fields structurally by design, with no `instanceof`
  // and no value import from `agent-director` (its module header). Whether it
  // moves to `instanceof` is an open question; until then its three names are
  // sanctioned here, and the staleness test fails on any entry whose
  // comparison is gone.
  { file: 'src/ad-version-gate.ts', name: 'ErrSystemInstallUnreachable', rule: 'class-name-comparison', reason: "the gate's failure rendering and its thrown-failure classifier, by name by design (module header)" },
  { file: 'src/ad-version-gate.ts', name: 'ErrSystemInstallNotFound', rule: 'class-name-comparison', reason: "the gate's thrown-failure classifier, by name by design (module header)" },
  { file: 'src/ad-version-gate.ts', name: 'ErrSystemInstallTooOld', rule: 'class-name-comparison', reason: "the gate's thrown-failure classifier, by name by design (module header)" },
  // `renderSessionGone` renders a log label from a GONE name the kill outcome
  // already holds; it decides no class.
  { file: 'src/checked-kill.ts', name: 'ErrTmuxSendKeys', rule: 'class-name-lookup', reason: "renderSessionGone's log label from a name already decided; it decides no class" },
  { file: 'src/checked-kill.ts', name: 'ErrTmuxCaptureFailed', rule: 'class-name-lookup', reason: "renderSessionGone's log label from a name already decided; it decides no class" },
]

/** What an error's name is read as: these properties (`x.errName`, `x['name']`) or bare identifiers. */
const NAME_KEYS: readonly string[] = ['errName', 'unknownName', 'name']

/** The properties a builder may set on a base error to name it. */
const NAME_SET_KEYS: readonly string[] = ['name', 'errName']

/** Methods that look a key up in a collection. */
const LOOKUP_METHODS: readonly string[] = ['get', 'has', 'includes', 'indexOf', 'lastIndexOf']

/** Callees whose arguments are log text (`console.error`, `log`, `deps.warn`). */
const LOG_CALLEES: readonly string[] = ['log', 'warn', 'error', 'info', 'debug']

/** The module that re-exports the client's error classes. */
const ERRORS_FILE = 'src/agent-director-errors.ts'

/** The agent-director stub, audited beside `src/`. */
const STUB_FILE = 'tests/test-helpers/agent-director-stub.ts'

/** Identifiers found to hold a class name (`constants`) or a collection holding one (`collections`), each with the names it holds. */
interface ClassNameBindings {
  readonly constants: Map<string, ReadonlySet<string>>
  readonly collections: Map<string, ReadonlySet<string>>
}

const parseSource = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

/** Calls `visit` on every node under `root`, depth first. */
function forEachNode(root: ts.Node, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node): void => {
    visit(node)
    ts.forEachChild(node, walk)
  }
  walk(root)
}

/** `expr` without parentheses, casts, `!`, `satisfies`, `await` and `Object.freeze(…)`. */
function unwrap(expr: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)
      || ts.isTypeAssertionExpression(expr) || ts.isAwaitExpression(expr)) {
      expr = expr.expression
    } else if (ts.isCallExpression(expr) && expr.expression.getText() === 'Object.freeze' && expr.arguments.length === 1) {
      expr = expr.arguments[0]!
    } else {
      return expr
    }
  }
}

/** The name a reference ends in: `x` for `x`, `a.x` or `a?.x`; undefined for anything else. */
function memberName(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  return undefined
}

/** The text of a string literal or a template with no substitution, else undefined. */
const literalOf = (node: ts.Node): string | undefined => (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined)

/** The class names `expr` is: the literal, a constant holding one, or an element (by index) of a collection of them; empty for anything else. */
function namesOf(expr: ts.Expression, b: ClassNameBindings): string[] {
  const inner = unwrap(expr)
  const literal = literalOf(inner)
  if (literal !== undefined) return CLASS_NAMES.has(literal) ? [literal] : []
  const name = memberName(inner)
  if (name !== undefined) return [...(b.constants.get(name) ?? [])]
  return ts.isElementAccessExpression(inner) && ts.isNumericLiteral(inner.argumentExpression) ? collectionNames(inner.expression, b) : []
}

/** Whether `expr` reads an error's name (`NAME_KEYS`). */
function isNameRead(expr: ts.Expression): boolean {
  const inner = unwrap(expr)
  if (ts.isElementAccessExpression(inner)) return NAME_KEYS.includes(literalOf(inner.argumentExpression) ?? '')
  return NAME_KEYS.includes(memberName(inner) ?? '')
}

/**
 * The class names the collection `expr` holds: an identifier found to hold
 * them, an array literal with them (nested arrays and spreads included), an
 * object literal keyed by them (a computed key, or a plain key spelled as
 * one), or a `new Set(…)` / `new Map(…)` over them; empty for anything else.
 */
function collectionNames(expr: ts.Expression, b: ClassNameBindings): string[] {
  const inner = unwrap(expr)
  const name = memberName(inner)
  if (name !== undefined) return [...(b.collections.get(name) ?? [])]
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements.flatMap((el) => {
      const item = ts.isSpreadElement(el) ? el.expression : el
      return [...namesOf(item, b), ...collectionNames(item, b)]
    })
  }
  if (ts.isObjectLiteralExpression(inner)) {
    return inner.properties.flatMap((p) => {
      if (ts.isSpreadAssignment(p)) return collectionNames(p.expression, b)
      if (p.name === undefined) return []
      if (ts.isComputedPropertyName(p.name)) return namesOf(p.name.expression, b)
      const key = ts.isIdentifier(p.name) ? p.name.text : literalOf(p.name) ?? ''
      return CLASS_NAMES.has(key) ? [key] : []
    })
  }
  if (ts.isNewExpression(inner) && ['Set', 'Map'].includes(memberName(inner.expression) ?? '')) return (inner.arguments ?? []).flatMap((a) => collectionNames(a, b))
  return []
}

/**
 * The identifiers in `sources` declared with a class name (constants) or a
 * collection of them, followed through other declarations (`const X = Y`)
 * to a fixed point, starting from `base`.
 */
function classNameBindings(sources: readonly ts.SourceFile[], base?: ClassNameBindings): ClassNameBindings {
  const b: ClassNameBindings = { constants: new Map(base?.constants), collections: new Map(base?.collections) }
  const grow = (into: Map<string, ReadonlySet<string>>, id: string, names: readonly string[]): boolean => {
    const had = into.get(id)
    const merged = new Set([...(had ?? []), ...names])
    if (had !== undefined && merged.size === had.size) return false
    into.set(id, merged)
    return true
  }
  for (let grew = true; grew;) {
    grew = false
    for (const sf of sources) {
      forEachNode(sf, (node) => {
        if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.initializer === undefined) return
        const held = namesOf(node.initializer, b)
        if (held.length > 0) {
          if (grow(b.constants, node.name.text, held)) grew = true
          return
        }
        const collected = collectionNames(node.initializer, b)
        if (collected.length > 0 && grow(b.collections, node.name.text, collected)) grew = true
      })
    }
  }
  return b
}

/** Whether `expr` is `new AgentDirectorError(…)` (the base class, by any import name ending in it). */
function isBaseErrorNew(expr: ts.Expression): boolean {
  const inner = unwrap(expr)
  return ts.isNewExpression(inner) && memberName(inner.expression) === 'AgentDirectorError'
}

const EQUALITY_OPERATORS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken])

/**
 * Every place `files` ([repository path, text]) recognises a class the
 * client declares (`CLASS_NAMES`) by name rather than by class, the names and
 * collections found in `files` added to `base` (the tree's, so a planted
 * source can use the real constants):
 *
 * - `class-name-comparison`: `===`, `!==`, `==` or `!=` between a name read
 *   (`errName`, `unknownName`, `name`) and a class name, or a `switch` on a
 *   name read with a `case` of one.
 * - `class-name-lookup`: `get`, `has`, `includes`, `indexOf` or
 *   `lastIndexOf` with a class name, or on a collection of them with a name
 *   read; an element read at a class name, or of a collection of them at a
 *   name read; `in` with either.
 * - `class-by-name-call`: any other call with a class name as an argument (a
 *   by-name helper such as `hasAdErrorName(err, NAME)`, or a by-name builder
 *   such as `errGeneric(verb, NAME, description)`), except a log call
 *   (`LOG_CALLEES`).
 * - `base-error-named`: a base `AgentDirectorError` built with a class name,
 *   or a base error whose `name` or `errName` is then set (an assignment,
 *   `Object.defineProperty` or `Object.assign` on it).
 *
 * Allowed: a `new` of any other class with a name (the stub's builders on the class
 * bindings); names in templates and string concatenation (log labels);
 * declaring and iterating the constants and collections
 * (`PHASE1_ONLY_ERR_NAMES`, `REQUIRED_ERR_NAMES` and the catalogue check).
 * `SANCTIONED_BY_NAME`'s uses are findings here, which `unsanctioned` drops.
 */
function byNameFindings(files: ReadonlyArray<readonly [string, string]>, base?: ClassNameBindings): ByNameFinding[] {
  const sources = files.map(([file, text]) => parseSource(file, text))
  const b = classNameBindings(sources, base)
  const findings: ByNameFinding[] = []
  for (const sf of sources) {
    const file = sf.fileName
    const add = (rule: ByNameRule, node: ts.Node, names: readonly string[]): void => {
      // Native and base errors must dispatch by class. This helper alone decodes
      // the unknownName field of an explicit ErrUnknownErrorName envelope.
      let enclosing: ts.Node | undefined = node.parent
      while (enclosing && !ts.isFunctionDeclaration(enclosing)) enclosing = enclosing.parent
      const envelopeName = (expr: ts.Expression) => ts.isIdentifier(unwrap(expr)) && unwrap(expr).getText(sf) === 'unknownName'
      const unknownEnvelopeRead = ts.isBinaryExpression(node)
        ? envelopeName(node.left) || envelopeName(node.right)
        : ts.isCallExpression(node) && node.arguments.some(envelopeName)
      if (file === 'src/ad-error-class.ts' && enclosing && ts.isFunctionDeclaration(enclosing)
        && enclosing.name?.text === 'classifyUnknownName' && unknownEnvelopeRead
        && (rule === 'class-name-comparison' || rule === 'class-name-lookup')) return
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      findings.push({ file, rule, names: [...new Set(names)].sort(), at: `${line}: ${node.getText(sf).replace(/\s+/g, ' ').slice(0, 120)}` })
    }
    const baseErrors = new Set<string>()
    forEachNode(sf, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && isBaseErrorNew(node.initializer)) baseErrors.add(node.name.text)
    })
    const isBaseError = (expr: ts.Expression): boolean => {
      const inner = unwrap(expr)
      return isBaseErrorNew(inner) || (ts.isIdentifier(inner) && baseErrors.has(inner.text))
    }
    const setsBaseErrorName = (target: ts.Expression): boolean => {
      const inner = unwrap(target)
      if (ts.isPropertyAccessExpression(inner)) return NAME_SET_KEYS.includes(inner.name.text) && isBaseError(inner.expression)
      return ts.isElementAccessExpression(inner) && NAME_SET_KEYS.includes(literalOf(inner.argumentExpression) ?? '') && isBaseError(inner.expression)
    }
    const namesAProperty = (arg: ts.Expression): boolean => ts.isObjectLiteralExpression(arg)
      && arg.properties.some((p) => p.name !== undefined && NAME_SET_KEYS.includes(ts.isIdentifier(p.name) ? p.name.text : literalOf(p.name) ?? ''))

    forEachNode(sf, (node) => {
      if (ts.isBinaryExpression(node)) {
        const { left, right } = node
        const op = node.operatorToken.kind
        const compared = EQUALITY_OPERATORS.has(op) ? [...(isNameRead(left) ? namesOf(right, b) : []), ...(isNameRead(right) ? namesOf(left, b) : [])] : []
        const contained = op === ts.SyntaxKind.InKeyword ? [...namesOf(left, b), ...(isNameRead(left) ? collectionNames(right, b) : [])] : []
        if (compared.length > 0) add('class-name-comparison', node, compared)
        else if (contained.length > 0) add('class-name-lookup', node, contained)
        else if (op === ts.SyntaxKind.EqualsToken && setsBaseErrorName(left)) add('base-error-named', node, [])
      } else if (ts.isSwitchStatement(node) && isNameRead(node.expression)) {
        for (const clause of node.caseBlock.clauses) {
          const names = ts.isCaseClause(clause) ? namesOf(clause.expression, b) : []
          if (names.length > 0) add('class-name-comparison', clause, names)
        }
      } else if (ts.isElementAccessExpression(node)) {
        const names = [...namesOf(node.argumentExpression, b), ...(isNameRead(node.argumentExpression) ? collectionNames(node.expression, b) : [])]
        if (names.length > 0) add('class-name-lookup', node, names)
      } else if (ts.isNewExpression(node)) {
        const names = isBaseErrorNew(node) ? (node.arguments ?? []).flatMap((a) => namesOf(a, b)) : []
        if (names.length > 0) add('base-error-named', node, names)
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression
        const args = node.arguments
        const calleeText = callee.getText(sf).replace(/\s+/g, '')
        const argNames = args.flatMap((a) => namesOf(a, b))
        const lookedUp = ts.isPropertyAccessExpression(callee) && LOOKUP_METHODS.includes(callee.name.text)
          ? [...argNames, ...(args.some((a) => isNameRead(a)) ? collectionNames(callee.expression, b) : [])]
          : []
        if (calleeText === 'Object.defineProperty' && args.length >= 2 && isBaseError(args[0]!) && NAME_SET_KEYS.includes(literalOf(args[1]!) ?? '')) {
          add('base-error-named', node, [])
        } else if (calleeText === 'Object.assign' && args.length >= 2 && isBaseError(args[0]!) && args.slice(1).some(namesAProperty)) {
          add('base-error-named', node, [])
        } else if (lookedUp.length > 0) {
          add('class-name-lookup', node, lookedUp)
        } else if (!LOG_CALLEES.includes(memberName(callee) ?? '') && argNames.length > 0) {
          add('class-by-name-call', node, argNames)
        }
      }
    })
  }
  return findings
}

/** Whether `finding` is sanctioned: every name it reads is sanctioned in its file for its rule. */
const isSanctioned = (finding: ByNameFinding): boolean => finding.names.length > 0
  && finding.names.every((name) => SANCTIONED_BY_NAME.some((s) => s.file === finding.file && s.rule === finding.rule && s.name === name))

/** `findings` without the sanctioned ones. */
const unsanctioned = (findings: readonly ByNameFinding[]): ByNameFinding[] => findings.filter((f) => !isSanctioned(f))

/** Every `src/` file (`src/<name>`) and the stub: [repository path, text]. */
const BY_NAME_TREE: ReadonlyArray<readonly [string, string]> = [
  ...SRC_FILES.map(([name, text]) => [`src/${name}`, text] as const),
  [STUB_FILE, readFileSync(join(import.meta.dir, '..', STUB_FILE), 'utf-8')],
]

/** The tree's name constants and collections, which planted sources may use. */
const TREE_BINDINGS = classNameBindings(BY_NAME_TREE.map(([file, text]) => parseSource(file, text)))

/** The tree's findings, sanctioned ones included. */
const TREE_FINDINGS = byNameFindings(BY_NAME_TREE)

const ERRORS_IMPORT = "import { ERR_SPAWN_NOT_FOUND_NAME, ERR_TMUX_KILL_FAILED_NAME, ERR_TMUX_SESSION_CONFLICT_NAME, ERR_TMUX_UNRESPONSIVE_NAME, PHASE1_ONLY_ERR_NAMES } from './agent-director-errors.ts'"

/** [what is planted, the synthetic source, the one rule it breaks]. */
const BY_NAME_PLANTED: ReadonlyArray<readonly [string, string, ByNameRule]> = [
  // Comparisons of errName, unknownName or name with a name.
  ["errName === a literal", "if (err.errName === 'ErrTmuxKillFailed') retry()", 'class-name-comparison'],
  ['a constant === errName', `${ERRORS_IMPORT}\nif (ERR_TMUX_SESSION_CONFLICT_NAME === err.errName) latch()`, 'class-name-comparison'],
  ['unknownName !== a constant', `${ERRORS_IMPORT}\nif (err.unknownName !== ERR_TMUX_UNRESPONSIVE_NAME) return`, 'class-name-comparison'],
  ['name == a literal', "if (err.name == 'ErrTmuxSessionConflict') latch()", 'class-name-comparison'],
  ['errName != a template literal', 'if (err.errName != `ErrTmuxUnresponsive`) return', 'class-name-comparison'],
  ['errName through a cast, optional chaining and a namespace constant', "import * as errors from './agent-director-errors.ts'\nif ((err as AgentDirectorError)?.errName === errors.ERR_TMUX_KILL_FAILED_NAME) retry()", 'class-name-comparison'],
  ["err['errName'] === a constant", `${ERRORS_IMPORT}\nif (err['errName'] === ERR_TMUX_KILL_FAILED_NAME) retry()`, 'class-name-comparison'],
  ['the constructor name === a literal', "if (err.constructor.name === 'ErrTmuxKillFailed') retry()", 'class-name-comparison'],
  ['a destructured errName === a constant', `${ERRORS_IMPORT}\nconst { errName } = err\nif (errName === ERR_TMUX_UNRESPONSIVE_NAME) retry()`, 'class-name-comparison'],
  ['errName === a local alias of a constant', `${ERRORS_IMPORT}\nconst KILL = ERR_TMUX_KILL_FAILED_NAME\nif (err.errName === KILL) retry()`, 'class-name-comparison'],
  ['errName === a src alias of a constant', "import { LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE } from './ad-error-class.ts'\nif (err.errName === LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE) wait()", 'class-name-comparison'],
  ['errName === an element of PHASE1_ONLY_ERR_NAMES', `${ERRORS_IMPORT}\nif (err.errName === PHASE1_ONLY_ERR_NAMES[0]) retry()`, 'class-name-comparison'],
  ['a switch on errName with a case of a constant', `${ERRORS_IMPORT}\nswitch (err.errName) {\n  case ERR_TMUX_SESSION_CONFLICT_NAME: return 'conflict'\n  default: return 'other'\n}`, 'class-name-comparison'],
  // Classes every client declares, read from the installed client's namespace.
  ["errName === ErrSpawnNotFound's literal (the kill site's look-alike)", "if (isAdErrorInstance(error, ErrSpawnNotFound) || error?.errName === 'ErrSpawnNotFound') return { kind: KILL_OUTCOME_ROW_GONE }", 'class-name-comparison'],
  ['errName === ERR_SPAWN_NOT_FOUND_NAME', `${ERRORS_IMPORT}\nif (err.errName === ERR_SPAWN_NOT_FOUND_NAME) skip()`, 'class-name-comparison'],
  ['errName === a CSCB alias of the client timeout name', "import { LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT } from './ad-error-class.ts'\nif (err.errName === LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT) wait()", 'class-name-comparison'],
  ["name === ErrInstanceIdCollision's literal", "if (err.name === 'ErrInstanceIdCollision') retryCollision()", 'class-name-comparison'],
  ["a switch on errName with a case of ErrNoSessionId", "switch (err.errName) {\n  case 'ErrNoSessionId': return reuse()\n  default: return fail()\n}", 'class-name-comparison'],
  // By-name helper calls.
  ['hasAdErrorName with a constant', `${ERRORS_IMPORT}\nif (hasAdErrorName(err, ERR_TMUX_KILL_FAILED_NAME)) retry()`, 'class-by-name-call'],
  ['a by-name helper with a literal', "if (isNamed(err, 'ErrTmuxUnresponsive')) wait()", 'class-by-name-call'],
  ['an optional by-name helper on a receiver', `${ERRORS_IMPORT}\ndeps.matchesName?.(err, ERR_TMUX_UNRESPONSIVE_NAME)`, 'class-by-name-call'],
  ['a by-name builder (errGeneric)', `${ERRORS_IMPORT}\nthrow errGeneric('spawn', ERR_TMUX_SESSION_CONFLICT_NAME, 'not this launch')`, 'class-by-name-call'],
  ['a by-name builder of ErrSpawnNotFound', `${ERRORS_IMPORT}\nthrow errGeneric('kill', ERR_SPAWN_NOT_FOUND_NAME, 'row gone')`, 'class-by-name-call'],
  // Map or set lookups keyed by a name.
  ['a map get at a constant', `${ERRORS_IMPORT}\nconst cls = CLASS_BY_NAME.get(ERR_TMUX_KILL_FAILED_NAME)`, 'class-name-lookup'],
  ['PHASE1_ONLY_ERR_NAMES.includes(errName)', `${ERRORS_IMPORT}\nif (PHASE1_ONLY_ERR_NAMES.includes(err.errName)) retry()`, 'class-name-lookup'],
  ['a Set over PHASE1_ONLY_ERR_NAMES has unknownName', `${ERRORS_IMPORT}\nif (new Set(PHASE1_ONLY_ERR_NAMES).has(err.unknownName)) retry()`, 'class-name-lookup'],
  ['an inline array of literals includes name', "if (['ErrTmuxKillFailed', 'ErrTmuxUnresponsive'].includes(err.name)) retry()", 'class-name-lookup'],
  ['a declared Set of constants has errName', `${ERRORS_IMPORT}\nconst RETRYABLE = new Set([ERR_TMUX_UNRESPONSIVE_NAME, ERR_TMUX_KILL_FAILED_NAME])\nif (RETRYABLE.has(err.errName)) retry()`, 'class-name-lookup'],
  ['a declared Set of no-transcript names has errName', "const NO_TRANSCRIPT = new Set(['ErrNoSessionId', 'ErrJsonlMissing', 'ErrJsonlNeverWritten'])\nif (NO_TRANSCRIPT.has(err.errName)) reuse()", 'class-name-lookup'],
  ['a frozen Map of constants get errName', `${ERRORS_IMPORT}\nconst KIND = Object.freeze(new Map([[ERR_TMUX_KILL_FAILED_NAME, 'kill']]))\nconst kind = KIND.get(err.errName)`, 'class-name-lookup'],
  ['a table keyed by a computed constant, read at errName', `${ERRORS_IMPORT}\nconst CLASS_OF = { [ERR_TMUX_SESSION_CONFLICT_NAME]: 'CONFLICT' } as const\nconst cls = CLASS_OF[err.errName]`, 'class-name-lookup'],
  ['a table keyed by a plain name, read at errName', "const CLASS_OF = { ErrTmuxKillFailed: 'UNAVAILABLE' }\nconst cls = CLASS_OF[err.errName]", 'class-name-lookup'],
  ['a table keyed by a plain 0.10.0 class name, read at errName', "const CLASS_OF = { ErrSystemInstallDisappeared: 'UNCLASSIFIED' }\nconst cls = CLASS_OF[err.errName]", 'class-name-lookup'],
  ['a table read at a constant', `${ERRORS_IMPORT}\nconst handle = HANDLERS[ERR_TMUX_KILL_FAILED_NAME]`, 'class-name-lookup'],
  ['errName in a table keyed by a constant', `${ERRORS_IMPORT}\nconst CLASS_OF = { [ERR_TMUX_UNRESPONSIVE_NAME]: 'UNAVAILABLE' }\nif (err.errName in CLASS_OF) retry()`, 'class-name-lookup'],
  // A base error named like a class.
  ['a builder that makes a base error and then sets its name', 'function byName(name: string, verb: string, description: string) {\n  const err = new AgentDirectorError(verb, name, description)\n  err.name = name\n  return err\n}', 'base-error-named'],
  ["a base error's name set in the bracket form", "const err = new AgentDirectorError(verb, errName, description)\nerr['name'] = errName", 'base-error-named'],
  ["a base error's name set by Object.defineProperty", "const err = new AgentDirectorError(verb, errName, description)\nObject.defineProperty(err, 'name', { value: errName })", 'base-error-named'],
  ['a base error named by Object.assign', 'return Object.assign(new AgentDirectorError(verb, errName, description), { name: errName })', 'base-error-named'],
  ['a base error built with a constant', `${ERRORS_IMPORT}\nthrow new AgentDirectorError('kill', ERR_TMUX_KILL_FAILED_NAME, 'retry kill later')`, 'base-error-named'],
  ['a base error built through a namespace with a literal', "import * as ad from 'agent-director'\nthrow new ad.AgentDirectorError('spawn', 'ErrTmuxUnresponsive', 'did not answer')", 'base-error-named'],
  ['a base error built with a 0.10.0 class name', "throw new AgentDirectorError('get', 'ErrSpawnNotFound', 'spawn not found')", 'base-error-named'],
]

/**
 * [what is planted, the real path it is planted at, the synthetic source, the
 * one rule it breaks]: by-name recognitions at the sanctioned sites' files and
 * at the kill sites that `SANCTIONED_BY_NAME` does not cover.
 */
const BY_NAME_PLANTED_AT: ReadonlyArray<readonly [string, string, string, ByNameRule]> = [
  ['profile owner still cannot recognize an AD class by name', `src/${AGENT_RULE_OWNER}`, "if (err.name === 'ErrTmuxKillFailed') stop()", 'class-name-comparison'],
  ["ErrSpawnNotFound by name beside its class at the checked kill", 'src/checked-kill.ts',
    "if (isAdErrorInstance(error, ErrSpawnNotFound) || error?.errName === 'ErrSpawnNotFound') return { kind: KILL_OUTCOME_ROW_GONE }", 'class-name-comparison'],
  ["ErrSpawnNotFound by name beside its class at the kill retry's read", 'src/kill-retry.ts',
    "if (isAdErrorInstance(error, ErrSpawnNotFound) || error?.errName === 'ErrSpawnNotFound') return { kind: KILL_RETRY_VERDICT_FINISHED, read: KILL_ROW_FINISHED_NO_ROW }", 'class-name-comparison'],
  ['ErrAmbiguousRequest by name outside the click handler', 'src/permission-poller.ts',
    "if (err instanceof AgentDirectorError && err.errName === 'ErrAmbiguousRequest') return true", 'class-name-comparison'],
  ['ErrPermissionRequestNotFound by name outside the client module', 'src/permission-click-handler.ts',
    "if (err instanceof AgentDirectorError && err.errName === 'ErrPermissionRequestNotFound') return true", 'class-name-comparison'],
  ['another class by name in the click handler', 'src/permission-click-handler.ts',
    "if (err instanceof AgentDirectorError && err.errName === 'ErrAlreadyDecided') return 'ErrAlreadyDecided'", 'class-name-comparison'],
  ['a sanctioned name and another in one switch case list', 'src/permission-click-handler.ts',
    "switch (err.errName) {\n  case 'ErrAmbiguousRequest': return 'ambiguous'\n  case 'ErrSpawnNotFound': return 'gone'\n}", 'class-name-comparison'],
  ['a sanctioned name in a lookup, not a comparison', 'src/permission-click-handler.ts',
    "if (['ErrAmbiguousRequest'].includes(err.errName)) return true", 'class-name-lookup'],
  ['a sanctioned name in a by-name helper call', 'src/agent-director-client.ts',
    "return hasAdErrorName(err, 'ErrPermissionRequestNotFound')", 'class-by-name-call'],
  ['a base error named like a class the stub has no sanction for', STUB_FILE,
    "return new AgentDirectorError('kill', 'ErrSpawnNotFound', 'row gone')", 'base-error-named'],
  ['a sanctioned name compared in the stub, where only its base-error builder is sanctioned', STUB_FILE,
    "if (err.errName === 'ErrAmbiguousRequest') return true", 'class-name-comparison'],
  // The module that re-exports the client's classes has no exemption: the shapes of a resolver that
  // picked a class or a stand-in by name are findings there too.
  ['a by-name call inside a resolver in the re-export module', ERRORS_FILE,
    'function resolveClasses(err: unknown) { return hasAdErrorName(err, ERR_TMUX_KILL_FAILED_NAME) }', 'class-by-name-call'],
  ['a stand-in table built by name in the re-export module', ERRORS_FILE,
    'const STAND_INS = { [ERR_TMUX_KILL_FAILED_NAME]: makeStandIn(ERR_TMUX_KILL_FAILED_NAME) }', 'class-by-name-call'],
  ['a stand-in table read at a name in the re-export module', ERRORS_FILE,
    'const STAND_INS = { [ERR_TMUX_KILL_FAILED_NAME]: KillFailedStandIn }\nconst pick = (name: string) => STAND_INS[name]', 'class-name-lookup'],
]

/** [what the source holds, its repository path, the synthetic source]: none is a finding. */
const BY_NAME_ALLOWED: ReadonlyArray<readonly [string, string, string]> = [
  ['the name constants and PHASE1_ONLY_ERR_NAMES declared', 'planted/declarations.ts', [
    "export const ERR_TMUX_KILL_FAILED_NAME = 'ErrTmuxKillFailed'",
    "export const ERR_TMUX_UNRESPONSIVE_NAME = 'ErrTmuxUnresponsive'",
    "export const ERR_SPAWN_NOT_FOUND_NAME = 'ErrSpawnNotFound'",
    'export const PHASE1_ONLY_ERR_NAMES = [ERR_TMUX_KILL_FAILED_NAME, ERR_TMUX_UNRESPONSIVE_NAME] as const',
    'export type Phase1OnlyErrName = (typeof PHASE1_ONLY_ERR_NAMES)[number]',
  ].join('\n')],
  ['REQUIRED_ERR_NAMES and the catalogue check', 'planted/catalogue.ts', [
    ERRORS_IMPORT,
    "export const REQUIRED_ERR_NAMES = ['ErrInvalidFlags', ...PHASE1_ONLY_ERR_NAMES] as const",
    'for (const name of REQUIRED_ERR_NAMES) {',
    '  if (!new RegExp(`class\\\\s+${name}\\\\s`).test(distText)) missing.push(name)',
    '}',
  ].join('\n')],
  ['log labels', 'planted/log-labels.ts', [
    ERRORS_IMPORT,
    'log(`[slack] kill failed: ${ERR_TMUX_KILL_FAILED_NAME} ${message}`)',
    "console.error('[slack] unavailable:', ERR_TMUX_UNRESPONSIVE_NAME)",
    "const line = 'conflict ' + ERR_TMUX_SESSION_CONFLICT_NAME",
    'console.error(`[slack] reading the row failed: ${ERR_SPAWN_NOT_FOUND_NAME}`)',
  ].join('\n')],
  ['deciding by class', 'planted/by-class.ts', [
    "import { ErrTmuxKillFailed, ErrTmuxSessionConflict } from './agent-director-errors.ts'",
    'if (isAdErrorInstance(err, ErrTmuxKillFailed)) retry()',
    'if (err instanceof ErrTmuxSessionConflict) latch()',
    'if (isAdErrorInstance(error, ErrSpawnNotFound)) return { kind: KILL_OUTCOME_ROW_GONE }',
  ].join('\n')],
  ["the stub's builders on the class bindings", 'planted/stub-builders.ts', [
    ERRORS_IMPORT,
    "return new ErrTmuxKillFailed('kill', ERR_TMUX_KILL_FAILED_NAME, text[description])",
    'return new ErrTmuxUnresponsive(verb, ERR_TMUX_UNRESPONSIVE_NAME, description)',
    "return new ErrSpawnNotFound('get', 'ErrSpawnNotFound', 'spawn not found')",
  ].join('\n')],
  ['comparisons and base errors for names that are no client class', 'planted/other-names.ts', [
    "if (err.errName === 'ErrFromALaterBinary') return",
    "if (err.unknownName === 'ErrFromALaterBinary') return",
    'if (err.errName === ERR_SPAWN_CAP_REACHED_NAME) return capHint()',
    "return new AgentDirectorError('decide', 'ErrFromALaterBinary', 'internal error')",
  ].join('\n')],
  ['the CSCB UnknownError wrapper', 'src/ad-error-class.ts', [
    "const CSCB_UNKNOWN_ERROR_NAME = 'UnknownError'",
    "const errName = readProp(value, 'errName')",
    'if (errName === CSCB_UNKNOWN_ERROR_NAME) return { errorClass: AD_ERROR_CLASS_UNAVAILABLE }',
  ].join('\n')],
  ['the sanctioned ErrAmbiguousRequest comparisons in the click handler', 'src/permission-click-handler.ts', [
    "if (err instanceof AgentDirectorError && err.errName === 'ErrAmbiguousRequest') return 'ErrAmbiguousRequest'",
    "if (err instanceof AgentDirectorError && err.errName === 'ErrAmbiguousRequest') {",
    '  return true',
    '}',
  ].join('\n')],
  ['the sanctioned ErrPermissionRequestNotFound comparison in the client module', 'src/agent-director-client.ts',
    "return err instanceof AgentDirectorError && err.errName === 'ErrPermissionRequestNotFound'"],
  ["the stub's sanctioned base-error builders", STUB_FILE, [
    "return new AgentDirectorError('decide', 'ErrAmbiguousRequest', 'ambiguous request')",
    "return new AgentDirectorError('get-permission', 'ErrPermissionRequestNotFound', 'permission request not found')",
  ].join('\n')],
  ['an error rebuilt from its own class with its own name', 'planted/rebuild.ts', [
    'const Made = err.constructor as new (verb: string, errName: string, description: string) => E',
    'const restored = new Made(err.verb, err.errName, `${err.errDescription}; ${sentence}`)',
    'restored.name = err.name',
  ].join('\n')],
  ['a table of labelled rows found by its label', 'planted/forms.ts', [
    "const FORMS = [['ErrTmuxKillFailed', () => errTmuxKillFailed()], ['ErrCallTimeout', () => errCallTimeout()]] as const",
    'const form = FORMS.find(([l]) => l === label)',
  ].join('\n')],
  ['the names in strings and comments', 'planted/text.ts', [
    "// if (err.errName === 'ErrTmuxKillFailed') retry()",
    '/* hasAdErrorName(err, ERR_TMUX_KILL_FAILED_NAME) */',
    "const doc = \"err.errName === 'ErrTmuxSessionConflict'\"",
    "// if (error?.errName === 'ErrSpawnNotFound') return { kind: KILL_OUTCOME_ROW_GONE }",
  ].join('\n')],
]

/** The client's declared subclasses of `AgentDirectorError`, read from its shipped declarations, which the namespace read must match. */
const DECLARED_CLASS_NAMES: readonly string[] = [
  ...readFileSync(join(import.meta.dir, '..', 'node_modules', 'agent-director', 'dist', 'errors.d.ts'), 'utf-8')
    .matchAll(/^export declare class (\w+) extends \w+/gm),
].map((m) => m[1]!).filter((name) => name !== 'AgentDirectorError')

describe('every class the client declares is decided by class in src/ and the stub, never by name', () => {
  test('the class names are read from the installed client: each of its declared error classes, by its own name, the three Phase-1-only classes among them', () => {
    expect(CLIENT_CLASS_EXPORTS.map(([name]) => name).sort()).toEqual([...DECLARED_CLASS_NAMES].sort())
    for (const [name, cls] of CLIENT_CLASS_EXPORTS) expect(cls.name).toBe(name)
    expect(CLASS_NAMES.has('AgentDirectorError')).toBe(false)
    expect(DECLARED_CLASS_NAMES).toEqual(expect.arrayContaining([...PHASE1_ONLY_ERR_NAMES]))
  })

  test('the real src/ and the stub have no finding but the sanctioned uses', () => {
    expect(BY_NAME_TREE.map(([file]) => file)).toEqual(expect.arrayContaining([ERRORS_FILE, 'src/ad-error-class.ts', 'src/checked-kill.ts', 'src/kill-retry.ts', STUB_FILE]))
    expect(unsanctioned(TREE_FINDINGS)).toEqual([])
  })

  test.each(SANCTIONED_BY_NAME.map((s) => [`${s.rule} of ${s.name} in ${s.file}`, s] as const))('the sanctioned %s names a class the installed client declares and still matches a site there', (_label, s) => {
    expect(CLIENT_CLASS_EXPORTS.map(([name]) => name)).toContain(s.name)
    expect(TREE_FINDINGS.some((f) => f.file === s.file && f.rule === s.rule && f.names.includes(s.name))).toBe(true)
  })

  test('the audit finds the real name constants and collections', () => {
    expect([...TREE_BINDINGS.constants.keys()]).toEqual(expect.arrayContaining(['ERR_TMUX_KILL_FAILED_NAME', 'ERR_TMUX_UNRESPONSIVE_NAME', 'ERR_TMUX_SESSION_CONFLICT_NAME', 'ERR_SPAWN_NOT_FOUND_NAME']))
    expect([...TREE_BINDINGS.collections.keys()]).toEqual(expect.arrayContaining(['PHASE1_ONLY_ERR_NAMES', 'REQUIRED_ERR_NAMES']))
  })

  test.each(BY_NAME_PLANTED)('%s: one finding of its rule, naming the synthetic file', (what, source, rule) => {
    const file = plantedFile(what)
    expect(unsanctioned(byNameFindings([[file, source]], TREE_BINDINGS)).map(({ file: f, rule: r }) => ({ file: f, rule: r }))).toEqual([{ file, rule }])
  })

  test.each(BY_NAME_PLANTED_AT)('%s (planted at %s): one finding of its rule, which no sanction drops', (_what, file, source, rule) => {
    expect(unsanctioned(byNameFindings([[file, source]], TREE_BINDINGS)).map(({ file: f, rule: r }) => ({ file: f, rule: r }))).toEqual([{ file, rule }])
  })

  test.each(BY_NAME_ALLOWED)('%s: no finding', (_what, file, source) => {
    expect(unsanctioned(byNameFindings([[file, source]], TREE_BINDINGS))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The three Phase-1-only classes and ErrCantSend are the pinned client's own
// ---------------------------------------------------------------------------

/** The three Phase-1-only class names, as the audits below take them. */
const PHASE1_NAMES: readonly string[] = PHASE1_ONLY_ERR_NAMES
// The pinned client also exports its native busy-send refusal class.
const AUDITED_ERROR_NAMES = [...PHASE1_NAMES, 'ErrCantSend']

describe('b.r6d C5 C6 production notice and shutdown wiring', () => {
  test('blocked delivery renders the applied configured persona, with key fallback only if absent', async () => {
    const source = readFileSync(join(import.meta.dir, '../src/server.ts'), 'utf8')
    const binding = source.indexOf('onCoveredBlocked:')
    expect(binding).toBeGreaterThan(-1)
    const body = source.slice(...balancedAfter(source, binding, '{', '}'))
    const { buildCoveredDeliveryBlockedNotice } = await import('../src/covered-delivery.ts')
    const run = new Function('key', 'personaNotifier', 'buildCoveredDeliveryBlockedNotice', 'getAppliedPersona', 'legacyTs', 'seq', 'deliveryReporting', 'legacyHoldKind', body)
    const configured = { key: 'support_key', name: 'Support "primary"' }
    for (const persona of [configured, undefined]) for (const ts of [undefined, '1797000043.173039']) for (const seq of [undefined, 37]) for (const kind of [undefined, 'receipt-undecided', 'required-transcript-failure', 'unknown-outcome'] as const) {
      const posted: string[] = [], marked: unknown[][] = []
      run(configured.key, { notify: (key: string, text: string) => { expect(key).toBe(configured.key); posted.push(text) } }, buildCoveredDeliveryBlockedNotice, () => persona, ts, seq,
        { noticePosted: (...args: unknown[]) => marked.push(args) }, kind)
      expect(marked).toEqual(seq === undefined ? [] : [[configured.key, seq, ts ? 'held-legacy' : 'covered-blocked']])
      expect(posted).toEqual([buildCoveredDeliveryBlockedNotice(persona ?? { key: configured.key }, ts, kind)])
      if (ts) expect(posted[0]).toContain('held-legacy entry in docs/troubleshooting.md')
      if (ts && kind === 'receipt-undecided') { expect(posted[0]).toContain('will check it again'); expect(posted[0]).not.toContain('will not resend') }
      if (ts && kind === 'required-transcript-failure') expect(posted[0]).toContain('will not clear on its own')
      expect(clearLatchTermsIn(posted[0]!)).toEqual([])
      expect(abandonMessageTermsIn(posted[0]!)).toEqual([])
      assertNoLeak({ posted, marked })
    }
  })
  test('shutdown clears episode state after joining stopped delivery and before closing clients', () => {
    const source = stripComments(readFileSync(join(import.meta.dir, '../src/server.ts'), 'utf8'))
    const start = source.indexOf('await deliveryStopping')
    const clear = source.indexOf('clearNotConnectedEpisodes()', start)
    expect(start).toBeGreaterThan(-1)
    expect(clear).toBeGreaterThan(start)
    expect(clear).toBeLessThan(source.indexOf('await deliveryClients?.close()', start))
  })
})

/**
 * The audited error names `sf` does not re-export as plain static named
 * re-exports of agent-director: an element `X` (no `as`, not type-only) of an
 * `export { … } from 'agent-director'` declaration that is not type-only.
 * Anything else that would export the name (a local binding, an aliased or
 * type-only re-export, a re-export from another module, `export *`) leaves
 * it missing.
 */
function phase1ReExportFindings(sf: ts.SourceFile): string[] {
  const reExported = new Set<string>()
  forEachNode(sf, (node) => {
    if (!ts.isExportDeclaration(node) || node.isTypeOnly || node.moduleSpecifier === undefined) return
    if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== AGENT_DIRECTOR_MODULE) return
    const clause = node.exportClause
    if (clause === undefined || !ts.isNamedExports(clause)) return
    for (const el of clause.elements) if (!el.isTypeOnly && el.propertyName === undefined) reExported.add(el.name.text)
  })
  return AUDITED_ERROR_NAMES.filter((name) => !reExported.has(name)).map((name) => `no plain re-export of ${name} from agent-director`)
}

/**
 * Where `sf` reads an audited error class from agent-director other than by a
 * named import or re-export (see the header): every read
 * `agentDirectorValueReads` finds of these classes or cannot name, its named
 * import and re-export specifiers aside, and the namespace or a copy of it
 * passed to a call.
 */
function phase1ReadFindings(sf: ts.SourceFile): string[] {
  return [
    ...agentDirectorValueReads(sf, AUDITED_ERROR_NAMES)
      .filter((read) => !ts.isImportSpecifier(read.node) && !ts.isExportSpecifier(read.node))
      .map((read) => finding(sf, read.node, read.what)),
    ...agentDirectorNamespaceArguments(sf).map((arg) => finding(sf, arg, 'the agent-director namespace passed to a call')),
  ]
}

/** Whether `node` is `this.name` or `this['name']`. */
function isThisName(node: ts.Expression): boolean {
  const inner = unwrap(node)
  if (ts.isPropertyAccessExpression(inner)) return inner.expression.kind === ts.SyntaxKind.ThisKeyword && inner.name.text === 'name'
  return ts.isElementAccessExpression(inner) && inner.expression.kind === ts.SyntaxKind.ThisKeyword && literalOf(inner.argumentExpression) === 'name'
}

/** The class `node` sits in, nearest first, or undefined. */
function enclosingClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  for (let at = node.parent; at !== undefined; at = at.parent) if (ts.isClassLike(at)) return at
  return undefined
}

/** Whether `id` names a parameter of a function `site` sits in. */
function isParameterAt(site: ts.Node, id: string): boolean {
  for (let at = site.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionLike(at) && at.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === id)) return true
  }
  return false
}

/**
 * What a `name` given to a class at `site` reads as: the Phase-1-only names
 * it is (a literal or a constant holding one), none for another literal or
 * constant, or `unreadable` (a parameter, or anything else).
 */
function givenNames(value: ts.Expression, site: ts.Node, b: ClassNameBindings): string[] | 'unreadable' {
  const inner = unwrap(value)
  const literal = literalOf(inner)
  if (literal !== undefined) return AUDITED_ERROR_NAMES.includes(literal) ? [literal] : []
  if (ts.isIdentifier(inner) && isParameterAt(site, inner.text)) return 'unreadable'
  const held = memberName(inner) === undefined ? undefined : b.constants.get(memberName(inner)!)
  if (held !== undefined) return [...held].filter((name) => AUDITED_ERROR_NAMES.includes(name))
  return 'unreadable'
}

/**
 * Every class in `sf` that extends `AgentDirectorError` or a client class
 * (by any import or namespace name ending in it) and is named one of the
 * three Phase-1-only classes: by its own name, the variable, property or
 * computed key it is bound to, or a `name` it is given (`this.name = …` or
 * `this['name'] = …` in its body, `Object.defineProperty(<it or this>,
 * 'name', …)`), where a name the audit cannot read counts as one. `b` holds
 * the name constants.
 */
function phase1StandInFindings(sf: ts.SourceFile, b: ClassNameBindings): string[] {
  const findings: string[] = []
  const bases = new Set(['AgentDirectorError', ...CLASS_NAMES])
  const classes: Array<{ readonly node: ts.ClassLikeDeclaration; readonly bound: string[] }> = []
  forEachNode(sf, (node) => {
    if (!ts.isClassLike(node)) return
    const heritage = node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression
    if (heritage === undefined || !bases.has(memberName(unwrap(heritage)) ?? '')) return
    const bound: string[] = node.name !== undefined ? [node.name.text] : []
    let outer: ts.Node = node
    while (outer.parent !== undefined && (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent) || ts.isSatisfiesExpression(outer.parent))) outer = outer.parent
    const context = outer.parent
    if (context !== undefined && ts.isVariableDeclaration(context) && ts.isIdentifier(context.name)) bound.push(context.name.text)
    else if (context !== undefined && ts.isPropertyAssignment(context)) {
      if (ts.isComputedPropertyName(context.name)) bound.push(...namesOf(context.name.expression, b))
      else bound.push(literalOf(context.name) ?? (ts.isIdentifier(context.name) ? context.name.text : ''))
    } else if (context !== undefined && ts.isBinaryExpression(context) && context.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      bound.push(memberName(unwrap(context.left)) ?? '')
    }
    classes.push({ node, bound })
  })
  for (const { node, bound } of classes) {
    const named = new Set(bound.filter((name) => AUDITED_ERROR_NAMES.includes(name)))
    let unreadable = false
    const give = (value: ts.Expression | undefined, site: ts.Node): void => {
      if (value === undefined) return
      const names = givenNames(value, site, b)
      if (names === 'unreadable') unreadable = true
      else for (const name of names) named.add(name)
    }
    const isThisClass = (target: ts.Expression, site: ts.Node): boolean => {
      const inner = unwrap(target)
      if (inner.kind === ts.SyntaxKind.ThisKeyword) return enclosingClass(site) === node
      if (inner === node) return true
      return ts.isIdentifier(inner) && bound.includes(inner.text)
    }
    forEachNode(sf, (site) => {
      if (ts.isBinaryExpression(site) && site.operatorToken.kind === ts.SyntaxKind.EqualsToken && isThisName(site.left) && enclosingClass(site) === node) {
        give(site.right, site)
      } else if (ts.isCallExpression(site) && site.expression.getText(sf).replace(/\s+/g, '') === 'Object.defineProperty' && site.arguments.length >= 3
        && literalOf(site.arguments[1]!) === 'name' && isThisClass(site.arguments[0]!, site)) {
        const descriptor = unwrap(site.arguments[2]!)
        const value = ts.isObjectLiteralExpression(descriptor)
          ? descriptor.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyKey(p.name) === 'value')?.initializer
          : undefined
        if (value === undefined) unreadable = true
        else give(value, site)
      }
    })
    if (named.size > 0 || unreadable) {
      const as = named.size > 0 ? [...named].sort().join(', ') : 'a name the audit cannot read'
      findings.push(finding(sf, node, `a class extending AgentDirectorError named ${as}`))
    }
  }
  return findings
}

/** The text of a plain property key (an identifier or string). */
function propertyKey(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) ? name.text : literalOf(name)
}

/** Every `.ts` file under `src/` and `tests/test-helpers/`: [repository path, text]. */
const PHASE1_AUDIT_TREE: ReadonlyArray<readonly [string, string]> = [
  ...SRC_FILES.map(([name, text]) => [`src/${name}`, text] as const),
  ...(readdirSync(join(import.meta.dir, 'test-helpers'), { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => [`tests/test-helpers/${name}`, readFileSync(join(import.meta.dir, 'test-helpers', name), 'utf-8')] as const),
]

/** `audit` over every file of `files`, each finding prefixed with its path. */
function auditPhase1(files: ReadonlyArray<readonly [string, string]>, audit: (sf: ts.SourceFile) => string[]): string[] {
  return files.flatMap(([file, text]) => audit(parseSource(file, text)).map((f) => `${file}:${f}`))
}

/** A plain re-export of every audited error name but `without`, as one declaration. */
const reExportsWithout = (without: string): string => `export { AgentDirectorError, ${AUDITED_ERROR_NAMES.filter((n) => n !== without).join(', ')} } from 'agent-director'`

describe('src/agent-director-errors.ts re-exports the Phase-1-only classes and ErrCantSend by name from agent-director', () => {
  const [kill, unresponsive, conflict] = PHASE1_NAMES as [string, string, string]

  test('the real module re-exports each of them plainly', () => {
    expect(phase1ReExportFindings(parseSource(ERRORS_FILE, BY_NAME_TREE.find(([file]) => file === ERRORS_FILE)![1]))).toEqual([])
  })

  test.each<readonly [string, string, string]>([
    ['a re-export through a local alias of a named import', kill, `import { ${kill} as Imported } from 'agent-director'\nexport { Imported as ${kill} }`],
    ['a named import exported as a local binding', unresponsive, `import { ${unresponsive} } from 'agent-director'\nexport { ${unresponsive} }`],
    ['a local constant read through the namespace and exported', conflict, `${AD_NS}\nexport const ${conflict} = ad.${conflict}`],
    ['a local stand-in class exported under the name', kill, `export class ${kill} extends AgentDirectorError {}`],
    ['a type-only re-export', unresponsive, `export type { ${unresponsive} } from 'agent-director'`],
    ['an inline type-only re-export', conflict, `export { type ${conflict} } from 'agent-director'`],
    ['an aliased re-export under another name', kill, `export { ${kill} as KillFailed } from 'agent-director'`],
    ['another class re-exported under the name', unresponsive, `export { ErrTmuxNotAvailable as ${unresponsive} } from 'agent-director'`],
    ['a re-export from another module', conflict, `export { ${conflict} } from './phase1-stand-ins.ts'`],
    ['a re-export of the whole module', kill, "export * from 'agent-director'"],
  ])('%s leaves %s with no plain re-export', (_label, name, planted) => {
    expect(phase1ReExportFindings(parseSource(ERRORS_FILE, `${reExportsWithout(name)}\n${planted}`))).toEqual([`no plain re-export of ${name} from agent-director`])
  })

  test.each<readonly [string, string]>([
    ['the audited classes in one declaration beside other names', `export { AgentDirectorError, ErrTmuxSendKeys, ${AUDITED_ERROR_NAMES.join(', ')} } from 'agent-director'`],
    ['the audited classes across two declarations, another name aliased beside them', `export { ${kill}, ErrTmuxNotAvailable as NotAvailable } from 'agent-director'\nexport { ${unresponsive}, ${conflict}, ErrCantSend } from 'agent-director'`],
  ])('%s: no finding', (_label, source) => {
    expect(phase1ReExportFindings(parseSource(ERRORS_FILE, source))).toEqual([])
  })
})

describe('no file in src/ or tests/test-helpers/ reads an audited error class from agent-director but by a named import or re-export', () => {
  test('C1 rejects the old optional ErrCantSend read and accepts its named re-export', () => {
    const optional = parseSource(ERRORS_FILE, `${reExportsWithout('ErrCantSend')}\nimport * as clientErrors from 'agent-director'\nexport const ErrCantSend = (clientErrors as unknown as { readonly ErrCantSend?: typeof AgentDirectorError }).ErrCantSend`)
    expect(phase1ReExportFindings(optional)).toEqual(['no plain re-export of ErrCantSend from agent-director'])
    expect(phase1ReadFindings(optional).length).toBeGreaterThan(0)
    const named = parseSource(ERRORS_FILE, `${reExportsWithout('ErrCantSend')}\nexport { ErrCantSend } from 'agent-director'`)
    expect(phase1ReExportFindings(named)).toEqual([])
    expect(phase1ReadFindings(named)).toEqual([])
  })
  const flagged: ReadonlyArray<readonly [string, string]> = [
    ['the rejected namespace/fallback busy-send export', "import * as ad from 'agent-director'\nexport const ErrCantSend = ad.ErrCantSend ?? class ErrCantSend extends ad.AgentDirectorError {}"],
    ['a namespace property read', `${AD_NS}\nconst killFailed = ad.ErrTmuxKillFailed`],
    ['a guarded read through a typed optional cast', `${AD_NS}\nconst killFailed = (ad as unknown as { readonly ErrTmuxKillFailed?: unknown }).ErrTmuxKillFailed ?? StandIn`],
    ['a namespace element read', `${AD_NS}\nconst unresponsive = ad['ErrTmuxUnresponsive']`],
    ['a computed namespace element read', `${AD_NS}\nconst key = 'ErrTmuxSessionConflict'\nconst conflict = ad[key]`],
    ['a read through a cast copy of the namespace', `${AD_NS}\nconst ns = ad as unknown as OptionalClasses\nns.ErrTmuxSessionConflict`],
    ['a read through a spread copy of the namespace', `${AD_NS}\nconst REAL = { ...ad }\nREAL.ErrTmuxKillFailed`],
    ['destructuring of the namespace', `${AD_NS}\nconst { ErrTmuxUnresponsive } = ad`],
    ['destructuring of the namespace through a cast', `${AD_NS}\nconst { ErrTmuxKillFailed } = ad as unknown as OptionalClasses`],
    ['a destructuring assignment from the namespace', `${AD_NS}\nlet ErrTmuxSessionConflict\n({ ErrTmuxSessionConflict } = ad)`],
    ['a default import read', "import ad from 'agent-director'\nad.ErrTmuxSessionConflict"],
    ['an import-equals require read', "import ad = require('agent-director')\nad.ErrTmuxKillFailed"],
    ['a read on a dynamic import', "const Conflict = (await import('agent-director')).ErrTmuxSessionConflict"],
    ['a destructured dynamic import', "const { ErrTmuxSessionConflict } = await import('agent-director')"],
    ['a destructured require', "const { ErrTmuxKillFailed: KillFailed } = require('agent-director')"],
    ['a dynamic import used through then()', "import('agent-director').then((ad) => ad.ErrTmuxKillFailed)"],
    ['the namespace passed to a resolver through a cast', `${AD_NS}\nconst classes = resolveClasses(ad as unknown as OptionalClasses)`],
    ['a dynamic import passed to a call', "const classes = resolveClasses(await import('agent-director'))"],
    ['a copy of the namespace passed to a call', `${AD_NS}\nconst REAL = { ...ad }\nconst entries = Object.entries(REAL)`],
  ]

  test.each(flagged)('flags %s', (_label, source) => {
    expect(phase1ReadFindings(parseSource('planted/read.ts', source)).length).toBeGreaterThan(0)
  })

  const allowed: ReadonlyArray<readonly [string, string]> = [
    ['the plain re-exports', `export { ${AUDITED_ERROR_NAMES.join(', ')} } from 'agent-director'`],
    ['a named import', "import { ErrTmuxKillFailed, ErrTmuxSessionConflict as Conflict } from 'agent-director'"],
    ['the re-exports from src/agent-director-errors.ts', "import { ErrTmuxKillFailed } from './agent-director-errors.ts'\nif (err instanceof ErrTmuxKillFailed) retry()"],
    ['other names through the namespace', `${AD_NS}\nad.ErrTmuxNotAvailable\nconst { ErrSpawnNotFound } = ad`],
    ['a type-only import and an import type in a type', "import type { ErrTmuxUnresponsive } from 'agent-director'\nlet cls: typeof import('agent-director').ErrTmuxKillFailed | undefined"],
    ['text in strings, templates and comments', "// ad.ErrTmuxKillFailed\nconst s = \"(await import('agent-director')).ErrTmuxSessionConflict\"\nconst t = `ad.ErrTmuxUnresponsive`"],
  ]

  test.each(allowed)('allows %s', (_label, source) => {
    expect(phase1ReadFindings(parseSource('planted/read.ts', source))).toEqual([])
  })

  test('the current tree: no finding in src/ or tests/test-helpers/', () => {
    expect(PHASE1_AUDIT_TREE.map(([file]) => file)).toEqual(expect.arrayContaining([ERRORS_FILE, STUB_FILE]))
    expect(auditPhase1(PHASE1_AUDIT_TREE, phase1ReadFindings)).toEqual([])
  })
})

describe('no file in src/ or tests/test-helpers/ declares a stand-in for an audited error class', () => {
  const ERRORS_IMPORT_NAMES = "import { ERR_SPAWN_CAP_REACHED_NAME, ERR_TMUX_KILL_FAILED_NAME, ERR_TMUX_UNRESPONSIVE_NAME } from './agent-director-errors.ts'"
  const standInFindings = (source: string): string[] => phase1StandInFindings(parseSource('planted/stand-in.ts', source), TREE_BINDINGS)

  const flagged: ReadonlyArray<readonly [string, string]> = [
    ['a stand-in for the pinned client’s native busy-send class', 'export class ErrCantSend extends AgentDirectorError {}'],
    ['the rejected fallback busy-send constructor', "import * as ad from 'agent-director'\nexport const ErrCantSend = ad.ErrCantSend ?? class ErrCantSend extends ad.AgentDirectorError {}"],
    ['a class declared under the name', 'export class ErrTmuxKillFailed extends AgentDirectorError {}'],
    ['a class extending the base through a namespace', "import * as ad from 'agent-director'\nexport class ErrTmuxUnresponsive extends ad.AgentDirectorError {}"],
    ['a subclass of another client class under the name', 'class ErrTmuxSessionConflict extends ErrTmuxSendKeys {}'],
    ['a class expression bound to the name', 'export const ErrTmuxSessionConflict = class extends AgentDirectorError {}'],
    ['a class expression bound to the name through a cast', 'export const ErrTmuxKillFailed = (class extends AgentDirectorError {}) as AdErrorClassConstructor'],
    ['a class expression keyed by the name', 'const STAND_INS = { ErrTmuxUnresponsive: class extends AgentDirectorError {} }'],
    ['a class expression keyed by a name constant', `${ERRORS_IMPORT_NAMES}\nconst STAND_INS = { [ERR_TMUX_KILL_FAILED_NAME]: class extends AgentDirectorError {} }`],
    ['a class whose constructor sets this.name to the name', "class Unresponsive extends AgentDirectorError {\n  constructor(v: string, e: string, d: string) { super(v, e, d); this.name = 'ErrTmuxUnresponsive' }\n}"],
    ['a class renamed by Object.defineProperty with a name constant', `${ERRORS_IMPORT_NAMES}\nconst StandIn = class extends AgentDirectorError {}\nObject.defineProperty(StandIn, 'name', { value: ERR_TMUX_KILL_FAILED_NAME })`],
    ['a stand-in factory naming its class from a parameter', [
      'function makeStandIn(name: string) {',
      '  const StandIn = class extends AgentDirectorError { constructor(v: string, e: string, d: string) { super(v, e, d); this.name = name } }',
      "  Object.defineProperty(StandIn, 'name', { value: name })",
      '  return StandIn',
      '}',
    ].join('\n')],
  ]

  test.each(flagged)('flags %s', (_label, source) => {
    expect(standInFindings(source)).toHaveLength(1)
  })

  const allowed: ReadonlyArray<readonly [string, string]> = [
    ["CSCB's own subclass under its own name", `${ERRORS_IMPORT_NAMES}\nexport class ErrSpawnCapReached extends AgentDirectorError {\n  constructor(description: string) { super('spawn', ERR_SPAWN_CAP_REACHED_NAME, description) }\n}`],
    ['a subclass that sets another literal name', "class CapReached extends AgentDirectorError {\n  constructor(d: string) { super('spawn', 'SpawnCapReached', d); this.name = 'SpawnCapReached' }\n}"],
    ["a class of the name that is no agent-director error", 'class ErrTmuxKillFailed extends Map<string, number> {}'],
    ['an instance renamed outside any class', "const restored = new Made(err.verb, err.errName, description)\nrestored.name = err.name"],
    ['the re-exported classes used by class', "import { ErrTmuxKillFailed } from './agent-director-errors.ts'\nconst err = new ErrTmuxKillFailed('kill', ERR_TMUX_KILL_FAILED_NAME, description)"],
    ['a stand-in in strings and comments', "// class ErrTmuxKillFailed extends AgentDirectorError {}\nconst s = 'class ErrTmuxUnresponsive extends AgentDirectorError {}'"],
  ]

  test.each(allowed)('allows %s', (_label, source) => {
    expect(standInFindings(source)).toEqual([])
  })

  test('the current tree: no finding in src/ or tests/test-helpers/, which declare agent-director error subclasses', () => {
    expect(PHASE1_AUDIT_TREE.map(([file]) => file)).toEqual(expect.arrayContaining([ERRORS_FILE, STUB_FILE]))
    expect(auditPhase1(PHASE1_AUDIT_TREE, (sf) => phase1StandInFindings(sf, TREE_BINDINGS))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// src/ad-phase1-types.ts declares no field
// ---------------------------------------------------------------------------

/** The module of CSCB's own Phase 1 value types. */
const PHASE1_TYPES_FILE = 'src/ad-phase1-types.ts'

/**
 * Where `sf` declares a field or holds anything but types: an interface, an
 * object type literal or a mapped type (each declares fields over or beside
 * the client's), a statement other than a type alias or a type-only import
 * from agent-director (runtime code, or a value or non-client import).
 */
function phase1TypesFindings(sf: ts.SourceFile): string[] {
  const findings: string[] = []
  for (const statement of sf.statements) {
    if (ts.isTypeAliasDeclaration(statement)) continue
    if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly === true
      && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === AGENT_DIRECTOR_MODULE) continue
    findings.push(finding(sf, statement, `a statement other than a type alias or a type-only agent-director import: ${ts.SyntaxKind[statement.kind]}`))
  }
  forEachNode(sf, (node) => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node) || ts.isMappedTypeNode(node)) {
      findings.push(finding(sf, node, `a field declaration: ${ts.SyntaxKind[node.kind]}`))
    }
  })
  return findings
}

describe('src/ad-phase1-types.ts declares no field; the client declares them all', () => {
  const findings = (source: string): string[] => phase1TypesFindings(parseSource(PHASE1_TYPES_FILE, source))

  test('the real module: no finding', () => {
    expect(findings(readFileSync(join(SRC_DIR, 'ad-phase1-types.ts'), 'utf-8'))).toEqual([])
  })

  test.each<readonly [string, string]>([
    ['a field added to a client type where the client lacks it', "import type { KillResult } from 'agent-director'\nexport type K = KillResult & Omit<{ kill_sent?: boolean }, keyof KillResult>"],
    ['a field redeclared over a client type', "import type { SpawnResult } from 'agent-director'\nexport type S = SpawnResult & { pre_trust?: 'ok' | 'skipped' | 'failed' }"],
    ['an interface extending a client type', "import type { ListResult, ListRow } from 'agent-director'\nexport interface L extends ListResult { spawns: ListRow[] }"],
    ['a mapped type over a client type', "import type { GetResult } from 'agent-director'\nexport type G = { [K in keyof GetResult]?: GetResult[K] }"],
    ['a value import of the client', "import { SpawnResult } from 'agent-director'\nexport type P = SpawnResult['pre_trust']"],
    ['runtime code', "export const PRE_TRUST_VALUES = ['ok', 'skipped', 'failed'] as const"],
  ])('flags %s', (_label, source) => {
    expect(findings(source).length).toBeGreaterThan(0)
  })

  test.each<readonly [string, string]>([
    ['a union of literal values', "export type LivenessNote = 'provenance_conflict' | 'tmux_server_changed'"],
    ["a client field's own type, read through a type-only import", "import type { SpawnResult } from 'agent-director'\nexport type PreTrust = SpawnResult['pre_trust']"],
  ])('allows %s', (_label, source) => {
    expect(findings(source)).toEqual([])
  })
})

// Keep the envelope exception bound to its typed guard and field, so a future
// native/base errName dispatch cannot silently inherit the exception.
describe('released client unknown-envelope classification audit', () => {
  test('classifyUnknownName is called only behind the ErrUnknownErrorName class guard', () => {
    const source = parseSource('src/ad-error-class.ts', readFileSync(join(SRC_DIR, 'ad-error-class.ts'), 'utf-8'))
    const calls: ts.CallExpression[] = []
    forEachNode(source, (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'classifyUnknownName') calls.push(node)
    })
    expect(calls).toHaveLength(1)
    let guard: ts.Node | undefined = calls[0]?.parent
    while (guard && !ts.isIfStatement(guard)) guard = guard.parent
    expect(guard && ts.isIfStatement(guard) ? guard.expression.getText(source) : '').toBe('isAdErrorInstance(value, ErrUnknownErrorName)')
    expect(calls[0]!.arguments[0]!.getText(source)).toBe("readProp(value, 'unknownName')")
  })

  test.each(['err.errName', 'err.name', "err['errName']"])("the unknown helper exemption still finds a native/base %s dispatch", (field) => {
    const code = `function classifyUnknownName(unknownName: unknown, err: AgentDirectorError) { if (${field} === 'ErrInternal') return 'CONFIG' }`
    expect(unsanctioned(byNameFindings([['src/ad-error-class.ts', code]]))).toHaveLength(1)
  })
})

// evaluate only extracted helper declarations with inert shell stubs.
// Never source the integration harness or start a real AD/tmux/worker process.
// Use the shared shell lexer, never a raw-text search for an executable name.
function shellJqWords(source: string): string[][] {
  return shellCommandArgv(source, 'jq').map(argv => argv.slice(1))
}

// jq 1.6 lexer tokens, including __loc__: it expands to source location, so a
// CLI binding with that name cannot be read back even though it compiles.
const JQ_KEYWORDS = 'as import include module def if then elif else end and or reduce foreach try catch label break __loc__'.split(' ')

/** Find variable references in jq code, including balanced string interpolations. */
function jqReferences(program: string): string[] {
  const names: string[] = []
  const string = (start: number): number => {
    for (let i = start; i < program.length; i++) {
      if (program[i] === '"') return i
      if (program[i] !== '\\') continue
      // Consume escapes in pairs: \\( starts code, \\\\( remains string data.
      if (program[i + 1] === '(') i = code(i + 2, true)
      else i++
    }
    return program.length
  }
  const code = (start: number, interpolation = false): number => {
    let depth = 0
    for (let i = start; i < program.length; i++) {
      const ch = program[i]
      if (ch === '#') {
        const end = program.indexOf('\n', i)
        i = end < 0 ? program.length : end
      } else if (ch === '"') i = string(i + 1)
      else if (ch === '(') depth++
      else if (ch === ')') {
        if (interpolation && depth === 0) return i
        depth--
      } else if (ch === '$') {
        const name = /^[A-Za-z_]\w*/.exec(program.slice(i + 1))?.[0]
        if (name !== undefined) { names.push(name); i += name.length }
      }
    }
    return program.length
  }
  code(0)
  return names
}

function jqKeywordFindings(file: string, source: string): string[] {
  const findings: string[] = []
  for (const words of shellJqWords(source)) {
    let program: string | undefined
    let options = true, fromFile = false, positionalData = false
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!
      if (options && ['--arg', '--argjson', '--slurpfile', '--rawfile'].includes(word)) {
        const name = words[++i] ?? ''
        if (JQ_KEYWORDS.includes(name)) findings.push(`${file}: jq-keyword-binding: ${word} ${name}`)
        i++ // A named binding consumes both its name and value/file.
      } else if (options && ['--args', '--jsonargs'].includes(word)) {
        positionalData = true
      } else if (options && word === '--') options = false
      else if (options && ['-f', '--from-file'].includes(word)) { i++; fromFile = true }
      else if (options && ['-L', '--indent'].includes(word)) i++
      else if (options && word.startsWith('-') && !(positionalData && program !== undefined)) continue
      else if (program === undefined && !fromFile) program = word
      // Ordinary input/data operands are opaque, but jq still reads later
      // options. Only an explicit -- ends option recognition.
    }
    if (program !== undefined) {
      for (const name of jqReferences(program)) {
        if (JQ_KEYWORDS.includes(name)) findings.push(`${file}: jq-keyword-reference: $${name}`)
      }
    }
  }
  return findings
}

// Read once: native compiler outcomes differ, while the audit's jq 1.6
// portability policy stays the same on both verified host versions.
const hostJqVersion = (() => {
  const result = spawnSync('jq', ['--version'], {
    encoding: 'utf8', timeout: 2000,
    env: hostSafeChildEnv(process.env.HOME!, { tools: ['jq'] }),
  })
  const requirement = 'jq prerequisite: these tests require verified jq 1.6 or jq 1.7.x'
  if (result.error || result.signal || result.status !== 0 || result.stderr !== '') {
    throw new Error(`${requirement}; cannot execute jq --version (${result.error?.message ?? result.signal ?? `exit ${result.status}`}). Install jq before running these tests.`)
  }
  const version = result.stdout.trim()
  if (!/^jq-1\.(?:6|7(?:\.\d+)?)$/.test(version)) {
    throw new Error(`${requirement}; found ${JSON.stringify(version)}.`)
  }
  return version
})()

describe('shell jq keyword audit and Test 18 executable programs', () => {
  let home: string
  const source = () => readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cscb-jq-programs-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  test('all shell scripts under tests, scripts, docker and ci-live avoid jq keyword variables', () => {
    const findings: string[] = []
    let scripts = 0, commands = 0
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) visit(path)
        else if (entry.isFile() && entry.name.endsWith('.sh')) {
          const text = readFileSync(path, 'utf8')
          scripts++
          commands += shellJqWords(text).length
          findings.push(...jqKeywordFindings(path, text))
        }
      }
    }
    for (const dir of ['tests', 'scripts', 'docker', 'ci-live']) visit(join(import.meta.dir, '..', dir))
    expect(scripts).toBeGreaterThan(0)
    expect(commands).toBeGreaterThan(0)
    expect(findings).toEqual([])
  })
  for (const option of ['--arg', '--argjson', '--slurpfile', '--rawfile']) {
    test.each(JQ_KEYWORDS)(`audit rejects ${option} binding %s`, keyword => {
      expect(jqKeywordFindings('planted.sh', `jq -es ${option} ${keyword} "value" 'true'`))
        .toContain(`planted.sh: jq-keyword-binding: ${option} ${keyword}`)
    })
  }
  test.each(JQ_KEYWORDS)('audit rejects an unbound keyword reference $%s', keyword => {
    expect(jqKeywordFindings('planted.sh', `cat fixture | jq -e '\n$${keyword} == 1\n'`))
      .toEqual([`planted.sh: jq-keyword-reference: $${keyword}`])
  })
  test('audit keeps shell variables, jq fields, longer names, strings and comments distinct', () => {
    expect(jqKeywordFindings('allowed.sh', `
# jq --arg label bad '$end'
echo "$label $end"
jq -e --arg labels "$label" \\
  '.label == $labels and {"end": "end", literal: "$end"} != null'
jq --argjson end_cursor 3 '{"end": $end_cursor}'
`)).toEqual([])
    expect(jqKeywordFindings('planted.sh', `jq -nr '"value=\\($label)"'`))
      .toEqual(['planted.sh: jq-keyword-reference: $label'])
    expect(jqKeywordFindings('planted.sh', 'jq --arg "label" value "$label"'))
      .toContain('planted.sh: jq-keyword-binding: --arg label')
  })

  // Independent inventory: the generated binding/reference matrix cannot
  // establish completeness if its own input table loses a reserved token.
  test.each('as import include module def if then elif else end and or reduce foreach try catch label break'.split(' '))(
    'host jq has the version-specific outcome for reserved variable %s and the audit catches it', name => {
      const command = `jq -n --arg ${name} value '$${name}'`
      const result = execute(command, '')
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      if (hostJqVersion === 'jq-1.6') {
        expect(result.status).toBe(3)
        expect(result.stderr).toContain('syntax error')
        expect(result.stdout).toBe('')
      } else {
        expect(result.status).toBe(0)
        expect(result.stderr).toBe('')
        expect(result.stdout).toBe('"value"\n')
      }
      expect(jqKeywordFindings('control.sh', command)).toEqual([
        `control.sh: jq-keyword-binding: --arg ${name}`,
        `control.sh: jq-keyword-reference: $${name}`,
      ])
    })
  test('host jq expands __loc__ instead of reading the CLI binding; the audit forbids both uses', () => {
    const command = "jq -n --arg __loc__ value '$__loc__'"
    const result = execute(command, '')
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({ file: '<top-level>', line: 1 })
    expect(jqKeywordFindings('control.sh', command)).toEqual([
      'control.sh: jq-keyword-binding: --arg __loc__',
      'control.sh: jq-keyword-reference: $__loc__',
    ])
  })
  test.each(['not', 'labels', 'end_cursor'])('host jq accepts ordinary variable %s and the audit permits it', name => {
    const command = `jq -n --arg ${name} value '$${name}'`
    const result = execute(command, '')
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toBe('value')
    expect(jqKeywordFindings('control.sh', command)).toEqual([])
  })

  // Every shell/jq boundary control runs the same literal command under real
  // jq as well as the audit. Only the synthetic input redirect is substituted.
  const binding = 'control.sh: jq-keyword-binding: --arg label'
  const reference = 'control.sh: jq-keyword-reference: $label'
  // Columns retain jq 1.6's status/stdout; the final column gives jq 1.7's
  // status/stdout/diagnostic, or undefined when both versions agree.
  test.each<readonly [string, string, string[], number, string, (readonly [number, string, string]) | undefined]>([
    ['input redirect before options', "jq -e < fixture --arg label v '$label'", [binding, reference], 3, '', [0, '"v"\n', '']],
    ['quoted executable', "'jq' -n --arg label v '$label'", [binding, reference], 3, '', [0, '"v"\n', '']],
    ['escaped executable', "j\\q -n --arg label v '$label'", [binding, reference], 3, '', [0, '"v"\n', '']],
    ['continued executable', "jq\\\n -n --arg label v '$label'", [binding, reference], 3, '', [0, '"v"\n', '']],
    ['inline shell comment', "true # jq --arg label v '$label'", [], 0, '', undefined],
    ['quoted echo text', `echo " jq --arg label v '$label'"`, [], 0, " jq --arg label v ''\n", undefined],
    ['args before program', "jq -n --args '$label'", [reference], 3, '', [3, '', '$label is not defined']],
    ['jsonargs before program', "jq -n --jsonargs '$label'", [reference], 3, '', [3, '', '$label is not defined']],
    ['args after program', "jq -n '.' --args label", [], 0, 'null\n', undefined],
    ['jsonargs after program', `jq -n '.' --jsonargs '"label"'`, [], 0, 'null\n', undefined],
    ['positional string containing binding text', "jq -n '$ARGS.positional' --args -- '--arg label $label'", [], 0, '[\n  "--arg label $label"\n]\n', undefined],
    ['program before data boundary', "jq -n '$label' -- ignored", [reference], 3, '', [3, '', '$label is not defined']],
    ['double dash data boundary', "jq -n '$ARGS.positional' --args -- --arg label '$label'", [], 0, '[\n  "--arg",\n  "label",\n  "$label"\n]\n', undefined],
    ['nested interpolation', String.raw`jq -n '"value=\((1) + $label)"'`, [reference], 3, '', [3, '', '$label is not defined']],
    ['multiline interpolation', `jq -n '"value=\\(\n(1) + $label\n)"'`, [reference], 3, '', [3, '', '$label is not defined']],
    ['nested string interpolation', String.raw`jq -n '"outer=\("inner=\($label)")"'`, [reference], 3, '', [3, '', '$label is not defined']],
    ['escaped backslash', String.raw`jq -n '"\\($label)"'`, [], 0, '"\\\\($label)"\n', undefined],
    ['odd backslash parity', String.raw`jq -n '"\\\($label)"'`, [reference], 3, '', [3, '', '$label is not defined']],
    ['jq inline comment', "jq -n '. # $label\n'", [], 0, 'null\n', undefined],
    ['comment inside interpolation', `jq -n '"value=\\((1) # $end\n + $label)"'`, [reference], 3, '', [3, '', '$label is not defined']],
    ['string data inside interpolation', String.raw`jq -n '"value=\("$label")"'`, [], 0, '"value=$label"\n', undefined],
  ])('round 2 boundary: %s', (_name, command, findings, status, stdout, jq17) => {
    writeFileSync(join(home, 'fixture'), '{}\n')
    expect(jqKeywordFindings('control.sh', command)).toEqual(findings)
    const result = execute(command.replace('< fixture', `< '${join(home, 'fixture')}'`), '')
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    const [expectedStatus, expectedStdout, diagnostic] = hostJqVersion !== 'jq-1.6' && jq17
      ? jq17 : [status, stdout, status === 0 ? '' : 'unexpected label']
    expect(result.status).toBe(expectedStatus)
    expect(result.stdout).toBe(expectedStdout)
    if (diagnostic === '') expect(result.stderr).toBe('')
    else expect(result.stderr).toContain(diagnostic)
  })

  test.each(['--arg', '--argjson', '--slurpfile', '--rawfile'])(
    'round 3 trailing binding after input file: %s', option => {
      const fixture = join(home, 'fixture.json')
      writeFileSync(fixture, '{}\n')
      const value = option === '--arg' ? 'value' : option === '--argjson' ? '3' : fixture
      const command = `jq -n '.' '${fixture}' ${option} label '${value}'`
      const result = execute(command, '')
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toBe('null\n')
      expect(jqKeywordFindings('control.sh', command))
        .toEqual([`control.sh: jq-keyword-binding: ${option} label`])
    })
  test('round 3 trailing binding is read by real jq and permitted for an ordinary name', () => {
    const fixture = join(home, 'fixture.json')
    writeFileSync(fixture, '{}\n')
    const command = `jq -n '$ok' '${fixture}' --arg ok value`
    const result = execute(command, '')
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('"value"\n')
    expect(jqKeywordFindings('control.sh', command)).toEqual([])
  })

  // Take the actual command ending at its diagnostic/output anchor, without
  // sourcing the integration script or copying the jq predicate into this test.
  const commandBefore = (anchor: string, text = source()) => {
    const end = text.indexOf(anchor)
    expect(end).toBeGreaterThan(0)
    const start = text.lastIndexOf('jq ', end)
    expect(start).toBeGreaterThan(0)
    return text.slice(start, end).replace(/\\\s*$/, '').replace(/>\s*\/dev\/null\s*$/, '').trim()
  }
  const execute = (command: string, assignments: string, records: unknown[] = []) => spawnSync('/bin/bash', [
    '--noprofile', '--norc', '-c', `${assignments}\n${command}`,
  ], {
    encoding: 'utf8', timeout: 2000,
    input: records.map(record => JSON.stringify(record)).join('\n') + '\n',
    env: hostSafeChildEnv(home, { tools: ['jq'] }),
  })
  const expectPredicate = (command: string, assignments: string, records: unknown[], passes: boolean) => {
    const result = execute(command, assignments, records)
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.stderr).toBe('')
    // jq -e's false result is exactly 1; a compile error is never a valid negative.
    expect(result.status).toBe(passes ? 0 : 1)
    expect(result.stdout.trim()).toBe(String(passes))
  }

  describe('Persona prompt launch records (Tests 0, 4 and 49)', () => {
    const script = (name: string) => readFileSync(join(import.meta.dir, 'integration', name), 'utf8')
    const modelScript = () => script('test-49-fmk-model-effort.sh')
    const flag = '--append-system-prompt-file'
    const path = '/inert/state dir/bot-system-prompt.primary.md'
    const shared = '/inert/state dir/bot-system-prompt.md'
    const good = { instance_id: 'primary-id', cwd: '/inert/work dir', argv: ['--model', 'fixture', flag, path, '--verbose'] }
    const foreign = { ...good, instance_id: 'other-id' }
    const elsewhere = { ...good, cwd: '/inert/other' }
    // Feed JSONL on stdin in place of each locked log. The synthetic cwd
    // already represents the resolved path, so no filesystem lookup is needed.
    const baseBindings = () => `set -o pipefail
realpath() { printf '%s' "$3"; }
id='${good.instance_id}'; INSTANCE="$id"; id_var=id
DRV_WORK='${good.cwd}'; DRIVER_WORKING_DIRECTORY="$DRV_WORK"; real=DRV_WORK
prompt='${path}'; PROMPT_FILE="$prompt"; shared='${shared}'
launches=-; LAUNCHES=-`

    // commandBefore asserts on the source. Extract only what each running case uses.
    const driverChecks = () => ({
      reuse: commandBefore('|| fail "${step}: expected one launch naming only', script('test-0-fmk-harness-self-check.sh')),
      resume: commandBefore('|| fail "expected fresh, resumed and held-startup launches', script('test-4-resume-dialog.sh')),
      bindings: baseBindings(),
    })
    const promptBindings = (model: string) => {
      const promptArgs = commandBefore('\n}', model.slice(model.indexOf('t49_prompt_args() {')))
      return `${baseBindings()}\nt49_prompt_args() { ${promptArgs}; }`
    }
    const launchCheck = () => {
      const model = modelScript()
      const byInstance = commandBefore('|| fail "${step}: ${p} needs its own instance', model)
      const launch = promptBindings(model) + '\nIFS= read -r record'
      return { byInstance, launch }
    }

    test.each([
      ['valid separate option', good.argv, true],
      ['shared path', [flag, shared], false],
      ['missing option', ['--verbose', path], false],
      ['missing value', [flag], false],
      ['non-adjacent value', [flag, '--verbose', path], false],
      ['duplicate option', [flag, path, flag, path], false],
      ['equals option', [`${flag}=${path}`], false],
      ['extra equals option', [flag, path, `${flag}=${shared}`], false],
    ] as const)('sole persona argument: %s', (_label, argv, passes) => {
      const row = { ...good, argv }
      const { reuse, resume, bindings } = driverChecks()
      expectPredicate(reuse, bindings, [foreign, row], passes)
      expectPredicate(resume, bindings, [good, row, good], passes)
      const { byInstance, launch } = launchCheck()
      expectPredicate(byInstance, launch, [row], passes)
    })
    test.each([
      ['wrong instance', foreign], ['wrong cwd', elsewhere],
    ] as const)('Tests 0 and 4 reject %s even with correct argv', (_label, row) => {
      const { reuse, resume, bindings } = driverChecks()
      expectPredicate(reuse, bindings, [row], false)
      expectPredicate(resume, bindings, [good, row, good], false)
    })
    test('Test 0 needs one matching instance and Test 4 needs exactly three launches', () => {
      const { reuse, resume, bindings } = driverChecks()
      expectPredicate(reuse, bindings, [], false)
      expectPredicate(reuse, bindings, [good, good], false)
      expectPredicate(resume, bindings, [good, good], false)
      expectPredicate(resume, bindings, [good, good, good, good], false)
    })
    test('Test 49 selects only records in the resolved cwd', () => {
      const byCwd = commandBefore('|| fail "could not read ${LAUNCHES}"', modelScript())
      const result = execute(byCwd, baseBindings(), [elsewhere, good])
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual([good])
    })
    test('Test 49 rejects a foreign instance before its valid argv reaches the predicate', () => {
      const { byInstance, launch } = launchCheck()
      const result = execute(byInstance, launch, [foreign])
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      expect(result.stderr).toBe('')
      expect(result.status).toBe(4) // jq -e select emitted no result
      expect(result.stdout).toBe('')
    })
    test('Test 49 audits the exact boot Templates and checks the shared bytes separately from launch arguments', () => {
      const model = modelScript()
      const boot = model.match(/^t49_boot_prompts\(\) \{[\s\S]*?^\}/m)?.[0]
      expect(boot).toBeDefined()
      const result = execute(boot + '\nt49_boot_prompts', `
SLACK_STATE_DIR='/inert/state dir'
T49_DEFAULT='/inert/default file'
assert_paired_boot_templates() { printf 'templates\\n'; }
t49_prompt_bytes() { printf '%s\\n' "$@"; }`)
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout.split('\n')).toEqual(['templates', 'boot', shared, '/inert/default file', ''])
    })
  })

  test('isolation accepts unrelated WebSocket traffic and target non-WebSocket records', () => {
    expectPredicate(commandBefore("|| fail 'isolation: refused identity had WebSocket activity'"), 'R_LABEL=refused', [
      { label: 'peer', event: 'ws-open' }, { label: 'refused', event: 'api' },
    ], true)
  })
  test.each(['ws-open', 'ws-close', 'ws-refused', 'ws-message', 'ws-future'])('isolation rejects target %s', event => {
    expectPredicate(commandBefore("|| fail 'isolation: refused identity had WebSocket activity'"), 'R_LABEL=refused', [
      { label: 'peer', event: 'api' }, { label: 'refused', event },
    ], false)
  })
  test('cycle allows events at/before the mark, other labels and unchanged target traffic', () => {
    expectPredicate(commandBefore("|| fail 'cycle: peer Slack connection changed'"), 'S_LABEL=peer; CYCLE_SLACK_MARK=10', [
      ...[9, 10].flatMap(seq => ['ws-open', 'ws-close', 'ws-refused'].map(event => ({ seq, label: 'peer', event }))),
      { seq: 11, label: 'other', event: 'ws-close' },
      { seq: 12, label: 'peer', event: 'api' }, { seq: 13, label: 'peer', event: 'ws-message' },
    ], true)
  })
  test.each(['ws-open', 'ws-close', 'ws-refused'])('cycle rejects post-mark peer %s', event => {
    expectPredicate(commandBefore("|| fail 'cycle: peer Slack connection changed'"), 'S_LABEL=peer; CYCLE_SLACK_MARK=10', [
      { seq: 10, label: 'peer', event }, { seq: 11, label: 'peer', event },
    ], false)
  })
  const cursors = () => commandBefore(' > "${CYCLE_DIR}/cursors.json"')
  const cursorAssignments = 'from=101; refused_from=203; restore_from=307; to=409; CYCLE_SLACK_MARK=503; SERVER_PID=607; discovery_from=709; ready_from=811'
  test('cursor evidence binds every key to its distinct source value, with no nulls', () => {
    const result = execute(cursors(), cursorAssignments)
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ refusal: 101, refused: 203, restore: 307, end: 409,
      slack: 503, server: 607, discovery: 709, ready: 811 })
  })
  test('cursor evidence refuses malformed source JSON rather than silently emitting null', () => {
    const result = execute(cursors(), `${cursorAssignments}; to=invalid`)
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('invalid JSON text passed to --argjson')
    expect(result.stderr).not.toContain('compile error')
    expect(result.stdout).toBe('')
  })
})

describe('deliberate pre-0.12 integration contracts', () => {
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const helper = (name: string, source = scenario): string => {
    const match = source.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))
    expect(match).not.toBeNull()
    return (name === '_scenario_assert_reconnect_rows' && source.includes('_scenario_reconnect_proofs()') ? helper('_scenario_reconnect_proofs', source) + '\n' : '') +
      (name === 'handle_line' ? helper('stub_lifecycle_record', source) + '\n' + helper('take_in', source) + '\n' : '') +
      (['take_in', 'exit_on_pause'].includes(name) ? helper('stub_self_exit', source) + '\n' : '') + match![0]
  }
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cscb-old-release-contract-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  // Effects remain inert; use the real policies over each control's fake capture.
  const readPolicies = ['ad_capture_retry', 'with_ad_read_retry'].map(name => helper(name)).join('\n')
  const shell = (code: string, tools: string[] = []): string => {
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c',
      'require_ci_image() { :; }; require_scenario_home() { :; }\n' + readPolicies + '\n' + code], {
      encoding: 'utf8', timeout: 5000,
      env: hostSafeChildEnv(home, { tools }),
    })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).not.toMatch(/(?:ad_capture_retry|with_ad_read_retry|_scenario_monotonic_ms): command not found/)
    return result.stdout.trim()
  }

  const cycleSource = () => readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
  const cycleRows = () => [
    { kind: 'accepted', seq: 1 }, { kind: 'accepted', seq: 2 },
    { kind: 'fixed', seq: 1, parts: ['private first'] }, { kind: 'fixed', seq: 2, parts: ['private second'] },
    { kind: 'delivered', seq: 1, part: 1 }, { kind: 'delivered', seq: 2, part: 1 },
  ]
  const cycleJsonl = (name: string, rows: unknown[]) => writeFileSync(join(home, name), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  test('test-18 cycle receipts retry a straddled snapshot before accepting a fresh snapshot', () => {
    const rows = cycleRows()
    cycleJsonl('original', rows.filter(row => row.kind === 'accepted'))
    cycleJsonl('stale', rows.slice(0, -1))
    cycleJsonl('fresh', rows)
    const output = shell(`${helper('t18_cycle_receipted', cycleSource())}
shared_queue_snapshot() { cp -- "$LIVE" "$1"; }
shared_queue_receipts() { printf '%s\\n' '{"accepted":2,"complete":true,"progress":2,"incomplete":0}'; }
LIVE="$HOME/stale"
t18_cycle_receipted target "$HOME/original" "$HOME/history" "$HOME/receipts" 2
printf 'STALE=%s\\n' "$?"
LIVE="$HOME/fresh"
t18_cycle_receipted target "$HOME/original" "$HOME/history" "$HOME/receipts" 2
printf 'FRESH=%s' "$?"`, ['jq', 'cp'])
    expect(output).toBe('STALE=1\nFRESH=0')
  })
  test.each(['missing-fixed', 'missing-part', 'wrong-part', 'complete-multipart', 'peer-prior',
    'peer-missing-prior-fixed', 'peer-missing-prior-delivered', 'incomplete-receipts'])(
    'test-18 cycle completion requires every original fixed record and delivered part: %s', mode => {
      const rows: Record<string, unknown>[] = cycleRows()
      if (mode === 'missing-fixed') rows.splice(3, 1)
      if (['missing-part', 'wrong-part', 'complete-multipart'].includes(mode)) rows[3]!.parts = ['private second', 'private third']
      if (mode === 'wrong-part') rows.push({ kind: 'delivered', seq: 2, part: 3 })
      if (mode === 'complete-multipart') rows.push({ kind: 'delivered', seq: 2, part: 2 })
      if (mode === 'peer-prior') rows.push({ kind: 'accepted', seq: 0, compact: 'allocation' })
      if (mode === 'peer-missing-prior-fixed') rows.splice(2, 1)
      if (mode === 'peer-missing-prior-delivered') rows.splice(4, 1)
      cycleJsonl('original', rows.filter(row => row.kind === 'accepted'))
      cycleJsonl('live', rows)
      const output = shell(`${helper('t18_cycle_receipted', cycleSource())}
shared_queue_snapshot() { cp -- "$HOME/live" "$1"; }
shared_queue_receipts() { printf '%s\\n' '{"accepted":2,"complete":${mode !== 'incomplete-receipts'},"progress":2,"incomplete":0}'; }
t18_cycle_receipted peer "$HOME/original" "$HOME/history" "$HOME/receipts" 2
printf 'RESULT=%s' "$?"`, ['jq', 'cp'])
      expect(output).toBe(`RESULT=${['complete-multipart', 'peer-prior'].includes(mode) ? 0 : 1}`)
    })

  test('test-18 cycle peer keeps prior fixed/delivered evidence when the live journal compacted it', () => {
    const rows = cycleRows()
    // Like s.original/s.history, seed with the previous isolation snapshot
    // plus the new acceptance; the live journal has compacted the old item.
    const original = rows.filter(row => row.seq === 1 || row.kind === 'accepted')
    cycleJsonl('original', original)
    cycleJsonl('history', original)
    cycleJsonl('live', [{ kind: 'accepted', seq: 1, compact: 'key' }, ...rows.filter(row => row.seq === 2)])
    const output = shell(`${helper('t18_cycle_receipted', cycleSource())}
shared_queue_snapshot() { cat "$3" "$HOME/live" > "$HOME/next"; cp -- "$HOME/next" "$1"; }
shared_queue_receipts() { printf '%s\\n' '{"accepted":2,"complete":true,"progress":2,"incomplete":0}'; }
t18_cycle_receipted peer "$HOME/original" "$HOME/history" "$HOME/receipts" 2
printf 'RESULT=%s' "$?"`, ['jq', 'cp', 'cat'])
    expect(output).toBe('RESULT=0')
  })

  test.each(['complete', 'c1', 'c2', 'c3', 'c4', 'c5', 'duplicate-delivered', 'invalid-history'])(
    'test-18 cycle FIFO keeps its strict verdict and names failed clauses: %s', mode => {
      const rows: Record<string, unknown>[] = cycleRows()
      const takes = ['private first', 'private second'].map(content => ({ type: 'user', sessionId: 'own', message: { content } }))
      if (mode === 'c1') rows.splice(3, 1)
      if (mode === 'c2') { rows[2]!.parts = ['private first', 'private second']; rows[3]!.parts = [] }
      if (mode === 'c3') takes.reverse()
      if (mode === 'c4') takes[1]!.sessionId = 'foreign'
      if (mode === 'c5') rows.pop()
      if (mode === 'duplicate-delivered') rows.push({ kind: 'delivered', seq: 2, part: 1 })
      cycleJsonl('r.history.jsonl', rows)
      cycleJsonl('r.original.jsonl', cycleRows().filter(row => row.kind === 'accepted'))
      cycleJsonl('transcript', [{ type: 'system' }, ...takes])
      writeFileSync(join(home, 'r.identity.json'), JSON.stringify({ session_id: 'own', jsonl_path: join(home, 'transcript') }))
      if (mode === 'invalid-history') writeFileSync(join(home, 'r.history.jsonl'), '{invalid\n')
      const source = cycleSource()
      const output = shell(`${helper('t18_cycle_fifo', source)}
CYCLE_DIR="$HOME"
_scenario_scratch_file() { :; }
t18_cycle_keep_fifo_evidence() { printf 'RETAINED\\n'; }
fail() { printf 'FAIL: %s\\n' "$*"; exit 1; }
(${mode === 'complete' ? 't18_cycle_fifo\nt18_cycle_fifo' : 't18_cycle_fifo'})
printf 'RESULT=%s' "$?"`, ['jq', 'cp'])
      expect(output).toContain(`RESULT=${mode === 'complete' ? 0 : 1}`)
      expect(output).not.toContain('private')
      const summaryPath = join(home, 'r.fifo-1.json')
      if (mode === 'invalid-history') {
        expect(output).toContain('summary_jq')
      } else {
        const summaryText = readFileSync(summaryPath, 'utf8')
        expect(summaryText).not.toContain('private')
        const summary = JSON.parse(summaryText)
        const failed = Object.entries(summary.clauses).filter(([, value]) => value !== true).map(([key]) => key)
        if (mode === 'complete') {
          expect(failed).toEqual([])
          expect(summary.fixed_seqs).toEqual([1, 2])
          expect(summary.delivered_seqs).toEqual([1, 2])
          expect(readFileSync(join(home, 'r.fifo-2.json'), 'utf8')).toBe(summaryText)
        } else {
          expect(output).toContain('cycle: receipts are out of FIFO order, foreign, missing or duplicated')
          expect(output).toContain('RETAINED')
          const clause = mode === 'duplicate-delivered' ? 'c5' : mode
          expect(failed.map(name => name.split('_')[0])).toEqual(clause === 'c1' ? ['c1', 'c3', 'c5'] : [clause])
          for (const name of failed) expect(output).toContain(name)
        }
      }
    })
  test.each(['clean', 'leak', 'diagnostics'])(
    'test-18 cycle retains FIFO inputs and summaries only after the leak gate: %s', mode => {
      const files = ['r.history.jsonl', 'r.transcript.jsonl', 'r.identity.json', 'r.original.jsonl', 'r.receipts.json',
        'r.mcp.json', 'r.sessions.jsonl',
        'r.fifo-1.json', 'r.fifo-1.json.err', 'r.fifo-2.json', 'r.fifo-2.json.err']
      for (const file of files.filter(file => file !== 'r.sessions.jsonl')) writeFileSync(join(home, file), '{}\n')
      const sessionRows = '{"event":"connected"}\n{"event":'
      writeFileSync(join(home, 'source-sessions.jsonl'), sessionRows)
      const source = cycleSource()
      // Substitute only the container's output location; all retention and
      // leak-gate control flow is the actual helper, with inert CI boundaries.
      const keep = helper('t18_cycle_keep_fifo_evidence', source)
        .replace('local output=/test-results/test-18-cycle-fifo file', 'local output="$HOME/kept" file')
      const output = shell(`${keep}
${helper('t18_cycle_leaks', source)}
${helper('t18_cycle_diagnostics', source)}
CYCLE_DIR="$HOME" SCENARIO_STUB_DIR="$HOME" TEST_NAME=test-18 R_LABEL=target R_WORK="$HOME/work"
_scenario_session_file() { printf '%s\\n' "$HOME/source-sessions.jsonl"; }
require_ci_image() { :; }
require_scenario_home() { :; }
stub_session_sessions() { [[ "$1" == "$R_WORK" ]] || exit 1; printf '%s\\n' '{"event":"connected","session_id":"probe","pid":101}'; }
t18_isolation_leaks() { :; }
t18_cycle_keep_restore_trace() { :; }
slack_stub_record_count() { printf '0'; }
count_token_like() { printf '${mode === 'leak' ? 1 : 0}'; }
fail() { printf 'FAIL: %s\\n' "$*"; exit 1; }
(${mode === 'diagnostics' ? 't18_cycle_diagnostics' : 't18_cycle_keep_fifo_evidence'})
printf 'RESULT=%s' "$?"`, ['jq', 'cp', 'mkdir'])
      expect(output).toContain(`RESULT=${mode === 'leak' ? 1 : 0}`)
      if (mode === 'leak') {
        expect(existsSync(join(home, 'kept'))).toBe(false)
        expect(output).toContain('captured evidence contains token-like text')
      } else {
        expect(readdirSync(join(home, 'kept')).sort()).toEqual(files.sort())
        for (const file of files) expect(readFileSync(join(home, 'kept', file), 'utf8'))
          .toBe(file === 'r.sessions.jsonl' ? sessionRows : '{}\n')
      }
    })
  test.each(['0.10.0', '0.11.0', '0.11.9', '0.12.0'])('install-stage contract for %s selects argv, SQL and result keys together', (version) => {
    const legacy = version.startsWith('0.10.') || version.startsWith('0.11.')
    const result = shell(`${helper('_scenario_ad_contract')}
_scenario_ad_contract '${version}'
printf '%s|%s|%s|%s|%s' "$SCENARIO_AD_ROOT" "$SCENARIO_AD_ID_FLAG" "$SCENARIO_AD_ID_COLUMN" "$SCENARIO_AD_SESSION_KEY" "$SCENARIO_AD_ARGS_KEY"`)
    expect(result).toBe(legacy
      ? `${home}/.agent-director|--claude-instance-id|claude_instance_id|claude_session_id|claude_args`
      : `${home}/.config/agent-director|--instance-id|instance_id|session_id|agent_args`)
  })
  // run the actual pre-upgrade proofs against the old row
  // shape; current-field fallbacks must not hide missing or injected argv.
  test.each([
    ['delayed', 'working', 3, true], ['immediate', 'waiting', 1, true],
    ['never', 'working', 4, false], ['terminal', 'ended', 4, false],
    ['non-string', 'waiting', 4, false], ['current-key-only', 'waiting', 4, false],
    ['immediate-working', 'working', 1, true], ['immediate-ask', 'ask_user', 1, true],
    ['immediate-permission', 'check_permission', 1, true],
  ] as const)('test-13 E4 waits for a fresh live row with its old identity: %s', (mode, lastState, reads, accepted) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-13-fmk-switch-over.sh'), 'utf8')
    const start = source.indexOf('    seed_010_row "${id}"', source.indexOf('# E4_EARLIER_RELEASE_PROVENANCE'))
    const end = source.indexOf('    E4_MEMORY[', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    // The pre-fix block has no readiness helper, so it can run unchanged
    // for the red proof. Any helper called by the extracted block must exist.
    const readiness = source.match(/^e4_seed_identity_ready\(\) \{\n[\s\S]*?^\}/m)?.[0] ?? ''
    const output = shell(`${helper('_scenario_ad_contract')}
${['_scenario_poll_until', '_scenario_check_timeout', 'wait_until'].map(name => helper(name)).join('\n')}
${readiness}
_scenario_ad_contract 0.10.0
SCENARIO_ROOT="$HOME"
SCENARIO_SEED_REPORT_S=2
SCENARIO_POLL_S=1
MODE='${mode}'
LAST_STATE='${lastState}'
NOW_MS=0
printf '0\\n' > "$HOME/reads"
printf '0\\n' > "$HOME/clock"
AD_OUT="$HOME/stale.json"
printf '%s' '{"state":"waiting","claude_session_id":"stale-session"}' > "$AD_OUT"
id=old-persona
key=fixture
declare -A E4_OLD_SESSION WORKDIR_OF
WORKDIR_OF[fixture]="$HOME"
name=fixture
e4_old_labels=()
seed_010_row() { :; }
_scenario_now_ms() { printf '%s' "$NOW_MS"; }
sleep() { NOW_MS=$((NOW_MS + 1000)); printf '%s\\n' "$NOW_MS" > "$HOME/clock"; }
row_get() {
    [[ "$1 $2" == 'E4 earlier-release provenance old-persona' ]] || exit 9
    local n state="$LAST_STATE" session='"published-session"'
    read -r n < "$HOME/reads"
    n=$((n + 1))
    printf '%s\\n' "$n" > "$HOME/reads"
    if [[ "$MODE" == delayed && "$n" -lt 3 ]]; then state=waiting; session='""'; fi
    if [[ "$MODE" == never ]]; then
        session='""'
        if (( n == 1 )); then state=waiting; fi
    fi
    if [[ "$MODE" == non-string ]]; then session=17; fi
    if [[ "$MODE" == current-key-only ]]; then session='""'; fi
    AD_OUT="$HOME/observed-$n.json"
    printf '{"state":"%s","claude_session_id":%s,"session_id":"current-session","claude_args":[],"labels":{}}' "$state" "$session" > "$AD_OUT"
}
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(
${source.slice(start, end)}
printf 'SESSION=%s\\n' "\${E4_OLD_SESSION[$id]}"
)
rc=$?
read -r n < "$HOME/reads"
read -r elapsed < "$HOME/clock"
printf 'READS=%s\\nCLOCK=%s\\nRESULT=%s' "$n" "$elapsed" "$rc"`, ['jq', 'cp'])
    expect(output).toContain(`READS=${reads}\nCLOCK=${mode === 'delayed' || !accepted ? 2000 : 0}\nRESULT=${accepted ? 0 : 1}`)
    if (accepted) expect(output).toContain('SESSION=published-session\n')
    else {
      expect(output).toContain('identity was never published')
      expect(output).toContain(`last state: ${lastState}`)
      expect(output).toContain('within 2s')
    }
  })
  test.each([
    ['old row', { claude_session_id: 'old-session', claude_args: [], labels: {} }, true],
    ['appended prompt', { claude_session_id: 'old-session', claude_args: ['--append-system-prompt-file', '/prompt'], agent_args: [], labels: {} }, false],
    ['missing old args', { claude_session_id: 'old-session', agent_args: [], labels: {} }, false],
    ['malformed old args', { claude_session_id: 'old-session', claude_args: 'unreadable', labels: {} }, false],
    ['marked old row', { claude_session_id: 'old-session', claude_args: [], labels: { tag_prompt: '1' } }, false],
    ['current session only', { session_id: 'current-session', claude_args: [], labels: {} }, false],
    ['empty old session', { claude_session_id: '', claude_args: [], labels: {} }, false],
  ] as const)('test-13 earlier-release provenance: %s', (_label, row, accepted) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-13-fmk-switch-over.sh'), 'utf8')
    const start = source.indexOf('    jq -e --arg args_key "${SCENARIO_AD_ARGS_KEY}"', source.indexOf('# E4_EARLIER_RELEASE_PROVENANCE'))
    const end = source.indexOf('    E4_MEMORY[', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    writeFileSync(join(home, 'row.json'), JSON.stringify(row))
    const output = shell(`${helper('_scenario_ad_contract')}
_scenario_ad_contract 0.10.0
AD_OUT="$HOME/row.json"
id=old-persona
declare -A E4_OLD_SESSION
fail() { exit 1; }
(${source.slice(start, end)}
printf 'SESSION=%s\\n' "\${E4_OLD_SESSION[$id]}")
printf 'RESULT=%s' "$?"`, ['jq'])
    expect(output).toBe(accepted ? 'SESSION=old-session\nRESULT=0' : 'RESULT=1')
  })

  const worker = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
  // inspect only extracted byte-writing declarations, never
  // execute the integration worker, source the harness, or launch AD/tmux.
  test.each(['at-once', 'transcript-on-first-message'])('%s retains literal LF until CR writes one main-user receipt and clears the box', mode => {
    const text = '<channel source="slack">\n  first line\nsecond line\n</channel>\n'
    const output = shell(`${['ensure_transcript', 'append_user_receipt', 'handle_line', 'handle_key'].map(name => helper(name, worker)).join('\n')}
MODE='${mode}'
MODE_TRANSCRIPT_ON_FIRST_MESSAGE=transcript-on-first-message
MODE_SILENT=silent
MODE_LINGER_ON_EXIT=linger-on-exit
MODE_EXIT_ON_PAUSE=exit-on-pause
SENTINEL=__CSCB_TEST_EXIT__
REPORTED=1
AWAITING_ENTER=0
composer=''
SESSION_ID=fixture-session
PROJ_DIR="$HOME/project"
TRANSCRIPT="$PROJ_DIR/$SESSION_ID.jsonl"
ensure_transcript
if [[ "$MODE" == "$MODE_TRANSCRIPT_ON_FIRST_MESSAGE" ]]; then
    [[ ! -e "$TRANSCRIPT" ]] || exit 7
else
    [[ -f "$TRANSCRIPT" ]] || exit 7
fi
draw_composer() { :; }
handle_key x
handle_key $'\\025'
handle_key x
handle_key $'\\177'
typed='${text}'
while IFS= read -r -N 1 key; do
    handle_key "$key"
done < <(printf '%s' "$typed")
[[ "$composer" == "$typed" ]] || exit 8
if [[ -f "$TRANSCRIPT" ]]; then
    [[ "$(jq -s '[.[] | select(.type == "user")] | length' "$TRANSCRIPT")" == 0 ]] || exit 8
fi
handle_key $'\\r'
[[ -z "$composer" ]] || exit 9
cat "$TRANSCRIPT"`, ['mkdir', 'jq', 'cat', 'date'])
    const records = output.split('\n').map(line => JSON.parse(line))
    expect(records).toHaveLength(2) // initial summary, exactly one submission
    expect(records[1]).toMatchObject({ type: 'user', isSidechain: false, origin: { kind: 'human' }, sessionId: 'fixture-session' })
    expect(Number.isFinite(Date.parse(records[1].timestamp))).toBe(true)
    expect(CLAUDE_PROFILE.deliveryTranscript.parseRecord(records[1])).toMatchObject({ kind: 'take-in', text })
    assertNoLeak(output)
  })

  test('first-message mode ignores blank/slash commands, reconnects, and recognises a sentinel in submitted text', () => {
    const output = shell(`${helper('handle_line', worker)}
MODE=transcript-on-first-message
MODE_TRANSCRIPT_ON_FIRST_MESSAGE=transcript-on-first-message
MODE_SILENT=silent
MODE_LINGER_ON_EXIT=linger-on-exit
MODE_EXIT_ON_PAUSE=exit-on-pause
SENTINEL=__CSCB_TEST_EXIT__
REPORTED=1
AWAITING_ENTER=0
append_user_receipt() { printf 'receipt:<%s>\\n' "$1"; }
reconnect_mcp_session() { printf 'reconnect\\n'; }
fire_session_end() { printf 'end\\n'; }
handle_line '   '
handle_line '/exit'
handle_line '/mcp reconnect slack-channel-router'
handle_line $'first\\nmessage'
handle_line $'leftover\\n__CSCB_TEST_EXIT__'
exit 9`)
    expect(output).toBe('reconnect\nreceipt:<first\nmessage>\nend')
  })

  // exit-on-pause ends on pause's `/exit` as Claude Code does: SessionEnd
  // before the MCP session closes, then exit 0; at-once ignores the line and
  // linger-on-exit lingers. Before report-in, every mode ignores it.
  test.each([
    ['exit-on-pause', 'end\nclose'],
    ['at-once', 'continued'],
    ['linger-on-exit', 'linger'],
  ])('a reported-in %s stub answers the /exit line pause types', (mode, answer) => {
    const output = shell(`${helper('handle_line', worker)}
${helper('exit_on_pause', worker)}
MODE='${mode}'
MODE_TRANSCRIPT_ON_FIRST_MESSAGE=transcript-on-first-message
MODE_SILENT=silent
MODE_LINGER_ON_EXIT=linger-on-exit
MODE_EXIT_ON_PAUSE=exit-on-pause
PAUSE_EXIT_LINE=/exit
SENTINEL=__CSCB_TEST_EXIT__
AWAITING_ENTER=0
append_user_receipt() { printf 'receipt:<%s>\\n' "$1"; }
reconnect_mcp_session() { printf 'reconnect\\n'; }
fire_session_end() { printf 'end\\n'; }
close_mcp_session() { printf 'close\\n'; }
linger_after_exit() { printf 'linger\\n'; exit 0; }
REPORTED=0
handle_line '/exit'
printf 'ignored before report-in\\n'
REPORTED=1
handle_line '/exit'
printf 'continued\\n'`)
    expect(output).toBe(`ignored before report-in\n${answer}`)
  })

  test.each([
    ['0.10 hook', '.agent-director', '17', '29', '17'],
    ['0.11 hook', '.agent-director', '23', '31', '23'],
    ['0.12 hook', '.config/agent-director', '37', '41', '41'],
    ['old binary swapped into migrated hook', '.config/agent-director', '43', '47', '47'],
    ['0.10 hook with absent config', '.agent-director', null, '53', '60'],
    ['0.11 hook with absent config', '.agent-director', null, '59', '60'],
    ['0.10 hook with invalid config', '.agent-director', 'invalid', '61', '60'],
    ['0.11 hook with invalid config', '.agent-director', '0', '67', '60'],
    ['current hook with absent config', '.config/agent-director', '71', null, '60'],
    ['current hook with invalid config', '.config/agent-director', '73', '-1', '60'],
  ])('pending grace follows the %s installed path', (_label, install, oldGrace, currentGrace, expected) => {
    const configs = [['.agent-director', oldGrace], ['.config/agent-director', currentGrace]] as const
    // Create config-only fixtures after the child environment has been checked.
    const setup = configs.filter(([, grace]) => grace !== null).map(([directory, grace]) =>
      `mkdir -p "$HOME/${directory}"\nprintf '[tmux]\\npending_grace_seconds = ${grace}\\n' > "$HOME/${directory}/config.toml"`).join('\n')
    // The hook path is data only: neither directory contains an executable.
    const output = shell(`${setup}
${helper('read_grace', worker)}
DEFAULT_PENDING_GRACE_S=60
STATUS_BIN="$HOME/${install}/bin/agent-director"
GRACE_S=999
read_grace
printf '%s' "$GRACE_S"`, ['awk', 'mkdir'])
    assertNoLeak({ output, configs: configs.filter(([, grace]) => grace !== null).map(([directory]) => writtenFile(join(home, directory, 'config.toml'))) })
    expect(output).toBe(expected!)
  })
  const selfCheck = readFileSync(join(import.meta.dir, 'integration/test-0-fmk-harness-self-check.sh'), 'utf8')
  test.each([
    'complete', 'one-enter', 'no-results', 'missing-origin', 'duplicate-text', 'foreign-parent', 'changed-instance',
    'early-enter', 'pane-read', 'bypass', 'changed-launch', 'missing-result', 'premature-ok',
    'failed-final', 'wrong-row', 'wrong-caller', 'wrong-result-instance', 'wrong-event',
    'server-as-caller', 'reordered-results', 'duplicate-result', 'before-invocation', 'after-next-invocation',
    'wrong-invocation', 'allow-pending-result', 'wrong-refusal', 'missing-invocation', 'millisecond-rounding',
  ])('uncertain reconnect recovery keeps originating intent and AD evidence: %s', (mode) => {
    const text = '--instance-id cscb_control --text /mcp\\ reconnect\\ slack-channel-router --no-enter'
    const enter = '--instance-id cscb_control --key Enter'
    const rows = [
      ['1', '1.000000', '42', 'send-keys', 'cscb_control', text, '101'],
      ['2', '2.000000', '42', 'send-keys', 'cscb_control', enter, '102'],
      ['3', '3.000000', '42', 'send-keys', 'cscb_control', enter, '103'],
    ]
    const records = rows.map((row, i) => ({ event: 'ad.send_keys.called', instance_id: 'cscb_control', caller_pid: Number(row[6]),
      ts: `1970-01-01T00:00:0${i + 1}.010Z`, source: 'ad_send_keys', caller_process: 'agent-director',
      row_state: 'waiting', allow_pending: false, outcome: i === 2 ? 'ok' : 'ErrTmuxUnresponsive' }))
    if (mode === 'one-enter') { rows.splice(1, 1); records.splice(1, 1) }
    if (mode === 'no-results') { rows.splice(1, 1); records.splice(0) }
    if (mode === 'missing-origin') { rows.shift(); records.shift() }
    if (mode === 'duplicate-text') rows[1]![5] = text
    if (mode === 'foreign-parent') rows[1]![2] = '43'
    if (mode === 'changed-instance') rows[1]![4] = 'cscb_other'
    if (mode === 'early-enter') rows[1]![1] = '1.999999'
    if (mode === 'pane-read') rows.splice(1, 0, ['2', '1.500000', '42', 'read-pane', 'cscb_control', '--n-lines 1'])
    if (mode === 'bypass') rows[1]![5] += ' --allow-pending'
    if (mode === 'changed-launch') rows.splice(1, 0, ['2', '1.500000', '42', 'resume', 'cscb_control', '--instance-id cscb_control'])
    if (mode === 'missing-result') records.pop()
    if (mode === 'premature-ok') records[0]!.outcome = 'ok'
    if (mode === 'failed-final') records[2]!.outcome = 'ErrTmuxUnresponsive'
    if (mode === 'wrong-row') records[1]!.row_state = 'working'
    if (mode === 'wrong-caller') records[1]!.caller_pid = 43
    if (mode === 'wrong-result-instance') records[1]!.instance_id = 'cscb_other'
    if (mode === 'wrong-event') records[1]!.event = 'ad.pause.called'
    if (mode === 'server-as-caller') records[1]!.caller_pid = 42
    if (mode === 'reordered-results') records.reverse()
    if (mode === 'duplicate-result') records.splice(1, 0, { ...records[1]! })
    if (mode === 'before-invocation') records[1]!.ts = '1970-01-01T00:00:01.999Z'
    if (mode === 'after-next-invocation') records[1]!.ts = '1970-01-01T00:00:03.001Z'
    if (mode === 'wrong-invocation') records[1]!.caller_pid = 103
    if (mode === 'allow-pending-result') records[1]!.allow_pending = true
    if (mode === 'wrong-refusal') records[1]!.outcome = 'ErrDialogMaybeOpen'
    if (mode === 'missing-invocation') rows[1]!.pop()
    // AD truncates its event clock to milliseconds; the shim records microseconds.
    if (mode === 'millisecond-rounding') { rows[1]![1] = '2.000999'; records[1]!.ts = '1970-01-01T00:00:02.000Z' }
    writeFileSync(join(home, 'rows'), rows.map(row => row.join('\t')).join('\n'))
    writeFileSync(join(home, 'outcomes'), records.map(record => JSON.stringify(record)).join('\n'))
    const output = shell(`${['_scenario_eval_words', '_scenario_to_us', '_scenario_reconnect_outcomes', '_scenario_assert_reconnect_rows'].map(name => helper(name)).join('\n')}
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(_scenario_assert_reconnect_rows fixture 42 1000 "$(cat "$HOME/rows")" "$(cat "$HOME/outcomes")")
printf 'RESULT=%s' "$?"`, ['cat', 'jq'])
    expect(output).toContain(['complete', 'one-enter', 'millisecond-rounding'].includes(mode) ? 'RESULT=0' : 'RESULT=1')
    if (mode === 'wrong-refusal') expect(output).toContain('recovery clause=prior_refusals')
    if (mode === 'wrong-row') expect(output).toContain('recovery clause=row_state')
    if (mode === 'allow-pending-result') expect(output).toContain('recovery clause=allow_pending')
  })
  test.each([
    'proven', 'missing', 'uncertain', 'two-refusals-one-proof', 'two-proven', 'duplicate-proof',
    'foreign-persona', 'wrong-step', 'before-result', 'after-next-call', 'wrong-refusal', 'relay-refusal',
  ])('reconnect no-input proof is bound one-to-one: %s', mode => {
    const text = '--instance-id cscb_control --text /mcp\\ reconnect\\ slack-channel-router --no-enter'
    const enter = '--instance-id cscb_control --key Enter'
    const rows = [
      ['1', '1.000000', '42', 'send-keys', 'cscb_control', text, '101'],
      ['2', '2.000000', '42', 'send-keys', 'cscb_control', enter, '102'],
      ['3', '3.000000', '42', 'send-keys', 'cscb_control', enter, '103'],
    ]
    const records = rows.map((row, i) => ({ event: 'ad.send_keys.called', instance_id: row[4],
      caller_pid: Number(row[6]), ts: `1970-01-01T00:00:0${i + 1}.010Z`, row_state: 'waiting',
      allow_pending: false, outcome: i === 2 ? 'ok' : i === 1 ? 'ErrSubmissionUnconfirmed' : 'ErrTmuxUnresponsive' }))
    const line = (second: number, step: string) => `[1970-01-01T00:00:0${second}.020Z] [slack] reconnect: "Control" (key=control) outcome=not_started step=${step} next=read-before-retry state=waiting — no input attempted for this call; read AD before retry`
    let logs = [line(2, 'enter')]
    if (mode === 'missing') logs = []
    if (mode === 'uncertain') logs = [logs[0]!.replace('outcome=not_started', 'outcome=submission_unconfirmed')]
    if (mode === 'two-refusals-one-proof' || mode === 'two-proven') records[0]!.outcome = 'ErrSubmissionUnconfirmed'
    if (mode === 'two-proven') logs.unshift(line(1, 'text'))
    if (mode === 'duplicate-proof') logs.push(logs[0]!)
    if (mode === 'foreign-persona') logs = [logs[0]!.replace('key=control', 'key=other')]
    if (mode === 'wrong-step') logs = [line(2, 'text')]
    if (mode === 'before-result') logs = [logs[0]!.replace('02.020Z', '02.009Z')]
    if (mode === 'after-next-call') logs = [line(3, 'enter')]
    if (mode === 'wrong-refusal') records[1]!.outcome = 'ErrDialogMaybeOpen'
    if (mode === 'relay-refusal') records[1]!.outcome = 'ErrSendKeysWhileRelayed'
    writeFileSync(join(home, 'rows'), rows.map(row => row.join('\t')).join('\n'))
    writeFileSync(join(home, 'outcomes'), records.map(record => JSON.stringify(record)).join('\n'))
    writeFileSync(join(home, 'server.log'), logs.join('\n'))
    const output = shell(`${['_scenario_eval_words', '_scenario_to_us', '_scenario_reconnect_outcomes', '_scenario_assert_reconnect_rows'].map(name => helper(name)).join('\n')}
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
SLACK_STATE_DIR="$HOME"
(_scenario_assert_reconnect_rows fixture 42 1000 "$(cat "$HOME/rows")" "$(cat "$HOME/outcomes")")
printf 'RESULT=%s' "$?"`, ['cat', 'jq'])
    const accepted = ['proven', 'two-proven'].includes(mode)
    expect(output).toContain(accepted ? 'RESULT=0' : 'RESULT=1')
    if (accepted) {
      expect(output).toContain('accepted busy-lock not_started persona=control record_index=1 proving_log_line=')
    } else {
      expect(output).toContain('recovery clause=prior_refusals')
      expect(output).toContain('"index":')
      for (const field of ['caller_pid', 'ts', 'outcome', 'row_state']) expect(output).toContain(`"${field}":`)
    }
  })
  test.each(['length', 'event', 'instance_id', 'row_state', 'allow_pending', 'final_ok', 'prior_refusals'])(
    'reconnect final guard identifies its violating clause: %s', clause => {
      const rows = [
        '1\t1.000000\t42\tsend-keys\tcscb_control\t--text /mcp\\ reconnect\\ slack-channel-router --no-enter\t101',
        '2\t2.000000\t42\tsend-keys\tcscb_control\t--key Enter\t102',
      ].join('\n')
      const records = [0, 1].map(i => ({ event: 'ad.send_keys.called', instance_id: 'cscb_control',
        caller_pid: 101 + i, ts: `1970-01-01T00:00:0${i + 1}.010Z`, row_state: 'waiting',
        allow_pending: false, outcome: i ? 'ok' : 'ErrTmuxUnresponsive' }))
      if (clause === 'length') records.splice(0)
      if (clause === 'event') records[0]!.event = 'ad.pause.called'
      if (clause === 'instance_id') records[0]!.instance_id = 'cscb_other'
      if (clause === 'row_state') records[0]!.row_state = 'working'
      if (clause === 'allow_pending') records[0]!.allow_pending = true
      if (clause === 'final_ok') records[1]!.outcome = 'ErrTmuxUnresponsive'
      if (clause === 'prior_refusals') records[0]!.outcome = 'ErrDialogMaybeOpen'
      writeFileSync(join(home, 'rows'), rows)
      writeFileSync(join(home, 'matched'), JSON.stringify(records))
      // Isolate final guards from correlation, which normally rejects some
      // malformed records first. No native command or observer is run.
      const output = shell(`${['_scenario_eval_words', '_scenario_to_us', '_scenario_assert_reconnect_rows'].map(name => helper(name)).join('\n')}
_scenario_reconnect_outcomes() { cat "$HOME/matched"; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(_scenario_assert_reconnect_rows fixture 42 1000 "$(cat "$HOME/rows")" ignored)
printf 'RESULT=%s' "$?"`, ['cat', 'jq'])
      expect(output).toContain('RESULT=1')
      expect(output).toContain(`recovery clause=${clause}`)
      for (const field of ['index', 'caller_pid', 'ts', 'outcome', 'row_state']) expect(output).toContain(`"${field}":`)
    })
  test('test-18 failure hook retains complete reconnect evidence in the runner log', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
    expect(source).toContain('on_failure t18_retain_failure')
    for (const name of ['ad-trail.jsonl', 'ad-shim', 'ad-shim.ends', 'tmux-shim', 'server.log']) {
      writeFileSync(join(home, name), `FIRST ${name}\n${'middle\n'.repeat(80)}LAST ${name}\n`)
    }
    const output = shell(`${helper('t18_retain_failure', source)}
SCENARIO_AD_ROOT="$HOME" SCENARIO_AD_SHIM_LOG="$HOME/ad-shim" SCENARIO_TMUX_SHIM_LOG="$HOME/tmux-shim" SLACK_STATE_DIR="$HOME"
_SCENARIO_RECONNECT_MATCHED=matched-records T18_RECONNECT_CALLS=window-calls T18_RECONNECT_OUTCOMES=window-outcomes
t18_retain_failure 1`, ['cat'])
    for (const name of ['ad-trail.jsonl', 'ad-shim', 'ad-shim.ends', 'tmux-shim', 'server.log']) {
      expect(output).toContain(`FIRST ${name}`)
      expect(output).toContain(`LAST ${name}`)
    }
    for (const value of ['matched-records', 'window-calls', 'window-outcomes']) expect(output).toContain(value)
  })
  test.each([
    'complete', 'changed-launch-during-refusal', 'foreign-parent-during-refusal',
    'guard-bypass-during-refusal', 'missing-origin', 'missing-success', 'success-before-mark',
  ])('test-18 actual selector keeps post-mark refusals through the successful Enter: %s', mode => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
    // Extract the selector the scenario actually calls, not a second copy of
    // its awk/jq. A refused Enter after mark=2 precedes the successful one.
    expect(source).toContain('t18_reconnect_window "${step}: ${p}" "${SERVER_PID}" "${unwedge_mark}" "${calls}" "${outcomes}"')
    expect(source).toContain('"${T18_RECONNECT_CALLS}" "${T18_RECONNECT_OUTCOMES}"')
    const text = '--instance-id cscb_control --text /mcp\\ reconnect\\ slack-channel-router --no-enter'
    const enter = '--instance-id cscb_control --key Enter'
    const rows = [
      ['1', '1.000000', '42', 'send-keys', 'cscb_control', text, '101'],
      ['2', '2.000000', '42', 'send-keys', 'cscb_control', enter, '102'],
      ['3', '2.500000', '42', 'get', 'cscb_control', '--instance-id cscb_control', '103'],
      ['4', '3.000000', '42', 'send-keys', 'cscb_control', enter, '104'],
      ['5', '3.500000', '42', 'get', 'cscb_control', '--instance-id cscb_control', '105'],
      ['6', '4.000000', '42', 'send-keys', 'cscb_control', enter, '106'],
      // Later activity must not leak into either selected stream.
      ['7', '4.500000', '42', 'read-pane', 'cscb_control', '--n-lines 1', '107'],
      ['8', '5.000000', '42', 'send-keys', 'cscb_control', text, '108'],
    ]
    const records = [1, 2, 3, 4, 5].map((second, i) => ({ event: 'ad.send_keys.called',
      ts: `1970-01-01T00:00:0${second}.010Z`, instance_id: 'cscb_control', caller_pid: [101, 102, 104, 106, 108][i],
      row_state: 'waiting', allow_pending: false, outcome: i >= 3 ? 'ok' : 'ErrTmuxUnresponsive' }))
    if (mode === 'changed-launch-during-refusal') rows[4]![3] = 'resume'
    if (mode === 'foreign-parent-during-refusal') rows[3]![2] = '43'
    if (mode === 'guard-bypass-during-refusal') rows[3]![5] += ' --allow-pending'
    if (mode === 'missing-origin') rows.shift()
    if (mode === 'missing-success') records.splice(3)
    writeFileSync(join(home, 'rows'), rows.map(row => row.join('\t')).join('\n'))
    writeFileSync(join(home, 'outcomes'), records.map(record => JSON.stringify(record)).join('\n'))
    const output = shell(`${helper('t18_reconnect_window', source)}
${['_scenario_eval_words', '_scenario_to_us', '_scenario_reconnect_outcomes', '_scenario_assert_reconnect_rows'].map(name => helper(name)).join('\n')}
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(
t18_reconnect_window fixture 42 ${mode === 'success-before-mark' ? 6 : 2} "$(cat "$HOME/rows")" "$(cat "$HOME/outcomes")"
_scenario_assert_reconnect_rows fixture 42 1000 "$T18_RECONNECT_CALLS" "$T18_RECONNECT_OUTCOMES"
printf 'KEYS=%s OUTCOMES=%s LAST=%s\\n' \
    "$(awk -F '\\t' '$4 == "send-keys" { n++ } END { print n }' <<< "$T18_RECONNECT_CALLS")" \
    "$(jq -s length <<< "$T18_RECONNECT_OUTCOMES")" \
    "$(awk -F '\\t' 'END { print $1 }' <<< "$T18_RECONNECT_CALLS")"
)
printf 'RESULT=%s' "$?"`, ['cat', 'jq', 'awk'])
    expect(output).toContain(mode === 'complete' ? 'KEYS=4 OUTCOMES=4 LAST=6\nRESULT=0' : 'RESULT=1')
  })
  test.each([
    'complete', 'unrelated-child-noise', 'wrong-parent', 'other-instance', 'unrelated-child',
    'wrong-operation', 'reordered-results', 'wrong-outcome', 'missing-result', 'old-caller-filter',
  ])('test-18 polls and verifies exact CLI invocations from shim/trail records: %s', mode => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
    const text = '--instance-id cscb_control --text /mcp\\ reconnect\\ slack-channel-router --no-enter'
    const enter = '--instance-id cscb_control --key Enter'
    // Real shim columns: kind, epoch, CLI PID, parent PID, parent argv, CLI argv.
    // The shared client's get overlaps the persona client's refused key, so
    // unrelated reads cannot be used as an upper time bound for key results.
    const log = [
      ['call', '1.000005', '101', '42', 'bun server.ts', `--store-path /fixture/state send-keys ${text}`],
      ['call', '2.000005', '102', '42', 'bun server.ts', `--store-path /fixture/state send-keys ${enter}`],
      ['call', '2.500005', '109', '42', 'bun server.ts', 'get --instance-id cscb_control'],
      ['call', '3.000005', '103', mode === 'wrong-parent' ? '43' : '42', 'bun server.ts', `send-keys ${enter}`],
    ]
    const records = [101, 102, 103].map((pid, i) => ({
      event: 'ad.send_keys.called', instance_id: 'cscb_control', caller_pid: pid,
      caller_process: 'agent-director', source: 'ad_send_keys',
      ts: `1970-01-01T00:00:0${i + 1}.${i === 1 ? '800' : '010'}Z`,
      row_state: 'waiting', allow_pending: false, guard_evaluation: 'not-applicable',
      outcome: i === 2 ? 'ok' : 'ErrTmuxUnresponsive',
    }))
    if (mode === 'other-instance') records[2]!.instance_id = 'cscb_other'
    if (mode === 'unrelated-child') records[2]!.caller_pid = 109
    if (mode === 'wrong-operation') log[3]![5] = 'get --instance-id cscb_control'
    if (mode === 'reordered-results') records.reverse()
    if (mode === 'wrong-outcome') records[1]!.outcome = 'ErrDialogMaybeOpen'
    if (mode === 'missing-result') records.splice(1, 1)
    if (mode === 'unrelated-child-noise') records.splice(1, 0, { ...records[2]!, caller_pid: 109, ts: '1970-01-01T00:00:02.600Z' })
    writeFileSync(join(home, 'shim.log'), log.map(row => row.join('\t')).join('\n') + '\n')
    writeFileSync(join(home, 'ad-trail.jsonl'), records.map(record => JSON.stringify(record)).join('\n'))
    writeFileSync(join(home, 'processes'), 'proc\tserver\t42\t1\t0.000000\tbun server.ts\n')
    const correlate = helper('_scenario_reconnect_outcomes')
    const oldFilter = correlate.replace('.value.caller_pid == ($call[6] | tonumber)', '.value.caller_pid == ($server | tonumber)')
    expect(oldFilter).not.toBe(correlate)
    const declarations = [
      '_scenario_record_load', '_scenario_role_at', '_scenario_query_prep', '_scenario_shim_diagnostic', '_scenario_read_log',
      '_scenario_to_us', '_scenario_us_text', '_scenario_split_line', '_scenario_eval_words',
      '_scenario_decode_words', '_scenario_ad_verb', '_scenario_ad_id', '_scenario_in_window',
      '_scenario_check_mark', '_scenario_cscb_ad_rows', 'ad_cscb_calls', 'ad_trail_events',
      '_scenario_assert_reconnect_rows',
    ].map(name => helper(name)).join('\n')
    const output = shell(`${declarations}
${mode === 'old-caller-filter' ? oldFilter : correlate}
${helper('t18_reconnect_submitted', source)}
${helper('t18_reconnect_window', source)}
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
SCENARIO_FMK=1
SCENARIO_CSCB_RECORD="$HOME/processes"
_SCENARIO_REAL_CSCB_RECORD="$HOME/unused"
SCENARIO_AD_SHIM_LOG="$HOME/shim.log"
SCENARIO_AD_ROOT="$HOME"
SERVER_PID=42
(
t18_reconnect_submitted cscb_control 2.9 || exit 1
calls="$(ad_cscb_calls cscb_control - - with-pid)"
# All default consumers keep the original six-column record contract.
[[ "$(ad_cscb_calls cscb_control | awk -F '\\t' 'NF != 6 { bad++ } END { print bad+0 }')" == 0 ]] || exit 2
t18_reconnect_window fixture 42 2 "$calls" "$(ad_trail_events ad.send_keys.called cscb_control)"
_scenario_assert_reconnect_rows fixture 42 1000 "$T18_RECONNECT_CALLS" "$T18_RECONNECT_OUTCOMES"
printf 'PIDS=%s\\n' "$(jq -sr 'map(.caller_pid | tostring) | join(",")' <<< "$T18_RECONNECT_OUTCOMES")"
)
printf 'RESULT=%s' "$?"`, ['jq', 'awk'])
    expect(output).toContain(['complete', 'unrelated-child-noise'].includes(mode) ? 'PIDS=101,102,103\nRESULT=0' : 'RESULT=1')
  })

  test.each(['complete', 'missing-session', 'missing-pane', 'tmux-failure', 'undefined-helper'])('test-18 executes its fixture identity reader: %s', mode => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-18-fmk-wedged.sh'), 'utf8')
    writeFileSync(join(home, 'row.json'), JSON.stringify({ session_id: 'conversation', tmux_session_name: mode === 'missing-session' ? null : 'fixture', tmux_socket: '/fixture/socket', jsonl_path: '/fixture/transcript' }))
    const reader = helper('t18_reconnect_identity', source)
    const output = shell(`${['_scenario_tmux_check', '_scenario_tmux', '_scenario_session_target'].map(name => helper(name)).join('\n')}
${helper('t18_row_get', source)}
${mode === 'undefined-helper' ? reader.replace('_scenario_tmux display-message', 'tmux_session_value display-message') : reader}
SCENARIO_ROOT="$HOME"
SCENARIO_FMK=1
TMUX_TMPDIR="$HOME/tmux"
SCENARIO_REAL_TMUX=fixture_tmux
AD_OUT="$HOME/row.json"
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
ad_capture() { [[ "$*" == 'get --instance-id cscb_fixture' ]] || exit 9; AD_RC=0; }
fixture_tmux() {
    [[ "$*" == 'display-message -p -t =fixture: #{session_id} #{pane_id} #{pane_pid}' ]] || exit 9
    ${mode === 'tmux-failure' ? 'return 1' : `printf '%s\\n' '${mode === 'missing-pane' ? '$4 %3' : '$4 %3 123'}'`}
}
(t18_reconnect_identity cscb_fixture fixture) 2>&1
printf 'RESULT=%s' "$?"`, ['jq'])
    expect(output).toContain(mode === 'complete' ? '["conversation","fixture","/fixture/socket","/fixture/transcript","$4 %3 123"]\nRESULT=0' : 'RESULT=1')
    if (mode === 'undefined-helper') expect(output).toContain('tmux_session_value: command not found')
    else expect(output).not.toContain('command not found')
  })

  test.each([
    'sweep-missing', 'hook-ended', 'null-note-after-missing', 'out-of-order-events',
    'wrong-id', 'before-previous-launch', 'after-next-launch', 'at-previous-launch', 'at-next-launch',
    'note-only', 'still-pending', 'live-after-missing', 'no-cscb-read', 'status-read', 'missing-sweep-reader',
  ])('test-26 requires terminal AD evidence and a CSCB read between launches: %s', mode => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-26-fmk-timing-settings.sh'), 'utf8')
    expect(helper('leg_call_timeout_low', source)).toContain('expect_finished_before_launch "${step}: ${CALL_VERB} at +$(seconds_between "${T_CALL}" "${t}")s" "${ID[${x}]}" "${prev}" "${t}"')
    const tick = { event: 'ad.find_missing.tick', instance_id: 'cscb_fixture', ts: '1970-01-01T00:00:15.123456789Z', prior_state: 'pending', new_state: 'missing' as string | null }
    const events = [tick]
    if (mode === 'hook-ended') { tick.event = 'ad.spawn.state_transition'; tick.new_state = 'ended' }
    if (mode === 'wrong-id') tick.instance_id = 'cscb_other'
    if (mode === 'before-previous-launch') tick.ts = '1970-01-01T00:00:09Z'
    if (mode === 'after-next-launch') tick.ts = '1970-01-01T00:00:21Z'
    if (mode === 'at-previous-launch') tick.ts = '1970-01-01T00:00:10Z'
    if (mode === 'at-next-launch') tick.ts = '1970-01-01T00:00:20Z'
    if (mode === 'note-only') tick.new_state = null
    if (mode === 'still-pending') tick.new_state = 'pending'
    if (mode === 'null-note-after-missing') events.push({ ...tick, ts: '1970-01-01T00:00:16Z', new_state: null })
    // Concatenating the two event streams without chronological sorting
    // would incorrectly let this older sweep hide the later live hook.
    if (mode === 'live-after-missing') events.push({ ...tick, event: 'ad.spawn.state_transition', ts: '1970-01-01T00:00:16Z', new_state: 'waiting' })
    if (mode === 'out-of-order-events') events.unshift({ ...tick, event: 'ad.spawn.state_transition', ts: '1970-01-01T00:00:14Z', new_state: 'pending' })
    writeFileSync(join(home, 'ad-trail.jsonl'), events.map(event => JSON.stringify(event)).join('\n'))
    const reader = helper('expect_finished_before_launch', source)
    const output = shell(`${helper('ad_trail_events')}
${mode === 'missing-sweep-reader' ? reader.replace(/^.*transitions\+=.*ad\.find_missing\.tick.*\n/m, '') : reader}
SCENARIO_AD_ROOT="$HOME"
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
cscb_calls_between() {
    [[ "$1 $2 $4 $5" == '10 20 --instance-id cscb_fixture' ]] || exit 9
    [[ "$3" == ${mode === 'status-read' ? 'status' : 'get'} ]] && echo ${mode === 'no-cscb-read' ? '0' : '1'} || echo 0
}
(expect_finished_before_launch fixture cscb_fixture 10 20)
printf 'RESULT=%s' "$?"`, ['jq'])
    const accepted = ['sweep-missing', 'hook-ended', 'null-note-after-missing', 'out-of-order-events', 'status-read'].includes(mode)
    expect(output).toContain(accepted ? 'RESULT=0' : 'RESULT=1')
    if (mode === 'no-cscb-read') expect(output).toContain('no CSCB read')
  })

  test.each(['matching-session', 'wrong-session', 'wrong-id', 'unapplied-hook', 'automatic-keys'])('test-26 recovery requires the applied SessionStart of its recovered session: %s', mode => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-26-fmk-timing-settings.sh'), 'utf8')
    writeFileSync(join(home, 'row.json'), JSON.stringify({ state: 'waiting', session_id: 'recovered-session' }))
    writeFileSync(join(home, 'ad-trail.jsonl'), JSON.stringify({ event: 'ad.hook.fired', instance_id: mode === 'wrong-id' ? 'cscb_other' : 'cscb_fixture', event_name: 'SessionStart', session_id: mode === 'wrong-session' ? 'earlier-session' : 'recovered-session', upsert_outcome: mode === 'unapplied-hook' ? 'no_change' : 'updated' }))
    const output = shell(`${helper('ad_trail_events')}
${helper('hooks_brought_up', source)}
SCENARIO_AD_ROOT="$HOME"
SCENARIO_TAG=fixture
REPORT_WAIT_S=1
AD_OUT="$HOME/row.json"
declare -A ID=([t1]=cscb_fixture)
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
wait_until() { [[ "$3 $4 $5" == 'row_state_is cscb_fixture waiting' ]] || exit 9; }
ad_capture() { [[ "$*" == 'get --instance-id cscb_fixture' ]] || exit 9; AD_RC=0; }
now_s() { echo 20; }
cscb_calls_between() { [[ "$*" == '10 20 send-keys --instance-id cscb_fixture' ]] || exit 9; echo ${mode === 'automatic-keys' ? 1 : 0}; }
(hooks_brought_up fixture t1 10)
printf 'RESULT=%s' "$?"`, ['jq'])
    expect(output).toContain(mode === 'matching-session' ? 'RESULT=0' : 'RESULT=1')
    if (mode !== 'matching-session') expect(output).toContain(mode === 'automatic-keys'
      ? 'required 1 automatic startup key call(s)' : 'no applied SessionStart for the recovered session')
  })
  test.each([
    ['opaque sentinel', 'unrecorded', 'S', true],
    ['zombie without recorded start', '', 'Z', true],
    ['dead task without recorded start', '', 'X', true],
    ['same process', '20', 'S', false],
    ['reused pid', '19', 'S', true],
    ['unknown recorded start', '', 'S', false],
    ['malformed stat', '20', 'malformed', false],
    ['absent pid', '20', 'absent', true],
    ['unmounted proc', '20', 'unmounted', false],
  ] as const)('scenario-25 exit judgement follows AD: %s', (_label, recorded, state, exited) => {
    const proc = join(home, 'proc')
    mkdirSync(join(proc, 'self'), { recursive: true })
    if (state === 'unmounted') rmSync(join(proc, 'self'), { recursive: true })
    else if (state !== 'absent') {
      mkdirSync(join(proc, '999999991'))
      // comm contains both a close parenthesis and a newline, legal in Linux stat.
      writeFileSync(join(proc, '999999991/stat'), state === 'malformed' ? 'unreadable identity' :
        `999999991 (fixture ) worker\nname) ${state} 11 12 13 ${Array(15).fill('0').join(' ')} 20\n`)
    }
    const snapshot = scenario.match(/^_scenario_delete_proc_snapshot\(\) \{\n[\s\S]*?^\}/m)?.[0] ?? ''
    const output = shell(`${snapshot.replace('_scenario_delete_proc_snapshot()', '_fixture_snapshot()')}
_scenario_delete_proc_snapshot() { _fixture_snapshot "$1" "$HOME/proc"; }
${helper('_scenario_delete_pid_exited')}
# The pre-fix helper uses these probes; never inspect a host PID in this control.
_scenario_proc_starttime() { [[ '${state}' == absent || '${state}' == unmounted || '${state}' == malformed ]] || printf '20'; }
_scenario_pid_gone() { [[ '${state}' == absent || '${state}' == Z || '${state}' == X ]]; }
_scenario_delete_pid_exited 999999991 '${recorded}'
printf 'RESULT=%s' "$?"`)
    expect(output).toBe(`RESULT=${exited ? 0 : 1}`)
  })
  test('scenario-25 stat diagnostics retain only identity metadata and escape comm controls', () => {
    mkdirSync(join(home, 'proc/999999991'), { recursive: true })
    writeFileSync(join(home, 'proc/999999991/stat'),
      `999999991 (fixture ) worker\nname) S 11 12 13 ${Array(15).fill('0').join(' ')} 20\n`)
    const output = shell(`${helper('_scenario_delete_proc_snapshot')}
_scenario_delete_proc_snapshot 999999991 "$HOME/proc"
jq -cn --arg start "$_SCENARIO_DELETE_OBS_START" --arg state "$_SCENARIO_DELETE_OBS_STATE" \\
  --arg comm "$_SCENARIO_DELETE_OBS_COMM" --arg ppid "$_SCENARIO_DELETE_OBS_PPID" \\
  --arg pgid "$_SCENARIO_DELETE_OBS_PGID" --arg sid "$_SCENARIO_DELETE_OBS_SID" \\
  '{start:$start,state:$state,comm:$comm,ppid:$ppid,pgid:$pgid,sid:$sid}'`, ['jq'])
    expect(output.split('\n')).toHaveLength(1)
    expect(JSON.parse(output)).toEqual({ start: '20', state: 'S', comm: 'fixture ) worker\nname', ppid: '11', pgid: '12', sid: '13' })
  })
  test.each([
    ['matching', 'fixture-ns', true], ['foreign', 'other-ns', false], ['unreadable', 'unreadable', false],
  ] as const)('scenario-25 checks the recorded namespace before accepting death: %s', (_label, observed, exited) => {
    const output = shell(`${helper('_scenario_delete_pid_exited')}
_scenario_delete_proc_snapshot() { _SCENARIO_DELETE_OBS_KNOWN=1; _SCENARIO_DELETE_OBS_ALIVE=0; }
readlink() { [[ '${observed}' != unreadable ]] || return 1; printf '%s' '${observed}'; }
_scenario_delete_pid_exited 999999991 unrecorded fixture-ns
printf 'RESULT=%s' "$?"`)
    expect(output).toBe(`RESULT=${exited ? 0 : 1}`)
  })
  // Without a UTF-8 client, tmux 3.2a sanitizes controls in formatted
  // records to underscores. Record-separating newlines are still emitted.
  const tmuxFormatTabFindings = (source: string) => [...source.matchAll(/'[^'\n]*'|"(?:\\.|[^"\\\n])*"/g)]
    .filter(match => match[0].includes('#{') && /\\t|\t/.test(match[0]))
    .map(match => source.slice(0, match.index).split('\n').length)
  test('tmux format strings in integration libraries and scenarios contain no tab delimiter', () => {
    const integration = join(import.meta.dir, 'integration')
    const files = (readdirSync(integration, { recursive: true }) as string[])
      .filter(file => /^(?:lib\/[^/]+|test-[^/]+)\.sh$/.test(file))
    expect(files).toContain('lib/scenario.sh')
    const findings = files.flatMap(file => tmuxFormatTabFindings(readFileSync(join(integration, file), 'utf8'))
      .map(line => `${file}:${line}: tab in tmux format`))
    expect(findings).toEqual([])
  })
  test('tmux format tab guard catches ANSI-C and literal tabs without rejecting unrelated TSV', () => {
    expect(tmuxFormatTabFindings("tmux list-panes -F $'#{session_id}\\t#{pane_id}'")).toEqual([1])
    expect(tmuxFormatTabFindings("tmux display-message -p '#{pane_id}\t#{pane_pid}'")).toEqual([1])
    expect(tmuxFormatTabFindings('out="$(tmux display-message -p $\'#{pane_id}\\t#{pane_pid}\')"')).toEqual([1])
    expect(tmuxFormatTabFindings("tmux list-panes -F '#{session_id} #{pane_id} #{pane_pid} #{@ad_pane}'")).toEqual([])
    expect(tmuxFormatTabFindings("IFS=$'\\t' read -r pid start; printf '%s\\t%s' pid start")).toEqual([])
  })
  const shimHelpers = ['_scenario_ad_contract', '_scenario_is_shim', '_scenario_check_shim_at', 'check_ad_shim'].map((name) => helper(name)).join('\n')
  test.each([
    ['covered', true], ['uncovered', true], ['old-release', true], ['already-exited', true],
    ['exit-timeout', false], ['wrong-refusal', false], ['changed-row', false],
    ['foreign-label', false], ['shared-pane', true], ['label-mismatch', true], ['absent-labels', true],
    ['other-instance', false], ['other-pane-label', false], ['no-pane', false], ['duplicate-pane', false], ['pid-reused', true],
    ['shared-pid-changed', false], ['shared-start-changed', false], ['shared-foreign-label', false], ['duplicate-survivor', false],
    ['last-session', true], ['worker-ended', true], ['worker-ended-last', true], ['worker-ended-live', false],
    ['prestop-pid-changed', false], ['prestop-start-changed', false], ['listing-error', false], ['survivor-listing-error', false],
  ] as const)('scenario-25 delete establishes process exit before removal: %s', (mode, accepted) => {
    const declarations = ['_scenario_delete_pid_exited', '_scenario_delete_processes_exited', '_scenario_delete_check_labels', '_scenario_delete_find_pane']
      .map(name => scenario.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))?.[0] ?? '').join('\n')
    const output = shell(`${declarations}
${helper('ad_delete_unusable_row')}
${['_scenario_poll_until', '_scenario_check_timeout', 'wait_until', '_scenario_worker_pane', '_scenario_check_labels', 'end_session'].map(name => helper(name)).join('\n')}
SCENARIO_ROOT="$HOME"
SCENARIO_WORKER_END_S=2
SCENARIO_POLL_S=1
MODE='${mode}'
NOW_MS=0
TOKEN=0123456789abcdef
STORE=fedcba9876543210
printf 'live' > "$HOME/life"
if [[ "$MODE" == already-exited || "$MODE" == pid-reused ]]; then printf 'gone' > "$HOME/life"; fi
printf '0' > "$HOME/polls"
printf '0' > "$HOME/deletes"
printf '0' > "$HOME/revision"
printf '0' > "$HOME/listings"
printf 'live' > "$HOME/worker"
printf 'live' > "$HOME/server"
printf 'live' > "$HOME/pane"
if [[ "$MODE" == already-exited ]]; then printf 'gone' > "$HOME/worker"; printf 'gone' > "$HOME/pane"; fi
if [[ "$MODE" == no-pane ]]; then printf 'gone' > "$HOME/pane"; fi
: > "$HOME/events"
require_ci_image() { :; }
require_scenario_home() { :; }
_scenario_check_instance_id() { :; }
_scenario_tmux_check() { :; }
check_ad_admin_shim() { :; }
ad_store_id() { printf '%s' "$STORE"; }
_scenario_tmux_err() { local error=''; IFS= read -r error < "$HOME/tmux.err" || :; printf '%s' "$error"; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
_scenario_now_ms() { printf '%s' "$NOW_MS"; }
sleep() { NOW_MS=$((NOW_MS + 1000)); printf 'poll-sleep\\n' >> "$HOME/events"; }
_scenario_row_json() { local revision; read -r revision < "$HOME/revision" || :; printf '[{"row_version":%s}]' "$revision"; }
_scenario_store_read() {
    case "$2" in
        *'SELECT tmux_session_name'*) printf 'fixture.unusable' ;;
        *'SELECT launch_token'*) printf '%s' "$TOKEN" ;;
        *'SELECT pane_id'*) printf '[{"pane_id":"%%8","pane_pid":999999991,"pane_starttime":"10"}]' ;;
        *'SELECT count(*)'*) printf '0' ;;
        *)
            [[ "$2" == *"'row pid' AS source"* && "$2" == *"'row pane_pid'"* ]] || exit 9
            if [[ "$2" == *busy_send_launch_processes* ]]; then
                [[ "$MODE" != uncovered && "$MODE" != old-release ]] || exit 9
                printf '[{"pid":999999991,"start_time":"10","pid_namespace":"","source":"row pid"},{"pid":999999992,"start_time":"20","pid_namespace":"","source":"row pane_pid"},{"pid":999999993,"start_time":"30","pid_namespace":"","source":"launch fixture role helper"}]'
            else
                [[ "$MODE" == uncovered || "$MODE" == old-release ]] || exit 9
                printf '[{"pid":999999991,"start_time":"10","pid_namespace":"","source":"row pid"},{"pid":999999992,"start_time":"20","pid_namespace":"","source":"row pane_pid"}]'
            fi ;;
    esac
}
ad_capture() {
    [[ "$*" == 'get --instance-id fixture' ]] || exit 9
    AD_OUT="$HOME/row.json"; AD_RC=0
    if [[ "$MODE" == old-release ]]; then printf '{}' > "$AD_OUT"
    elif [[ "$MODE" == uncovered ]]; then printf '{"busy_send":"not_covered"}' > "$AD_OUT"
    else printf '{"busy_send":"covered"}' > "$AD_OUT"; fi
}
_scenario_tmux() {
    fixture_tmux "$@" 2> "$HOME/tmux.err"
}
fixture_tmux() {
    local server worker pane_state target='' arg previous='' n=0 sid='$4' pid=999999991 session_exists=0
    read -r server < "$HOME/server" || :
    [[ "$server" == live ]] || { printf 'no server running on /fixture/socket\\n' >&2; return 1; }
    for arg in "$@"; do [[ "$previous" != -t ]] || target="$arg"; previous="$arg"; done
    read -r worker < "$HOME/worker" || :
    read -r pane_state < "$HOME/pane" || :
    if [[ "$worker" != live ]]; then sid='$5'; fi
    if [[ "$target" == '$4' && "$worker" == live || "$target" == '$5' && "$worker" != live && "$pane_state" == live \
        || "$target" == '$9' && "$MODE" != last-session && "$MODE" != worker-ended-last ]]; then session_exists=1; fi
    case "$1" in
        list-sessions)
            [[ "$worker" != live ]] || fixture_format "\${@: -1}" '$4' '%8' 999999991
            if [[ "$worker" != live && "$pane_state" == live ]]; then fixture_format "\${@: -1}" '$5' '%8' 999999991; fi
            [[ "$MODE" == last-session || "$MODE" == worker-ended-last ]] || fixture_format "\${@: -1}" '$9' '%9' 999999999 ;;
        list-panes)
            if [[ "$*" == *' -a '* ]]; then
                read -r n < "$HOME/listings" || :; n=$((n + 1)); printf '%s' "$n" > "$HOME/listings"
                if [[ "$MODE" == listing-error && "$n" -ge 2 || "$MODE" == survivor-listing-error && "$n" -ge 3 ]]; then printf 'connection refused\\n' >&2; return 1; fi
                if [[ "$MODE" == worker-ended* && "$n" -ge 2 ]]; then
                    printf 'gone' > "$HOME/worker"; printf 'gone' > "$HOME/pane"; worker=gone; pane_state=gone
                    [[ "$MODE" == worker-ended-live ]] || printf 'gone' > "$HOME/life"
                    if [[ "$MODE" == worker-ended-last ]]; then printf 'gone' > "$HOME/server"; printf 'no server running on /fixture/socket\\n' >&2; return 1; fi
                fi
                if [[ "$pane_state" == live && "$MODE" != no-pane ]]; then
                    if [[ "$MODE" == shared-pid-changed && "$worker" != live || "$MODE" == prestop-pid-changed && "$n" -ge 2 ]]; then pid=999999997; fi
                    fixture_format "\${@: -1}" "$sid" '%8' "$pid"
                    if [[ "$MODE" == duplicate-pane || "$MODE" == duplicate-survivor && "$worker" != live ]]; then fixture_format "\${@: -1}" '$5' '%8' "$pid"; fi
                fi
                [[ "$MODE" == last-session || "$MODE" == worker-ended-last ]] || fixture_format "\${@: -1}" '$9' '%9' 999999999
            else
                (( session_exists )) || { printf "can't find session: %s\\n" "$target" >&2; return 1; }
                if [[ "$target" == '$9' ]]; then fixture_format "\${@: -1}" '$9' '%9' 999999999
                else fixture_format "\${@: -1}" "$target" '%8' 999999991; fi
            fi ;;
        show-options)
            if [[ "$*" == *'-p '* ]]; then
                [[ "$target" != '%8' || "$pane_state" == live ]] || return 0
                [[ "$target" == '%8' || "$target" == '%9' && "$MODE" != last-session && "$MODE" != worker-ended-last ]] || return 0
                fixture_pane_label "$target"
            else
                (( session_exists )) || return 0
                fixture_owner "$target"
            fi ;;
        display-message)
            if [[ "$target" == '%8' && "$pane_state" == live ]]; then
                [[ "$MODE" != shared-pid-changed || "$worker" == live ]] || pid=999999997
                fixture_format "\${@: -1}" "$sid" '%8' "$pid"
            elif [[ "$target" == '%9' && "$MODE" != last-session && "$MODE" != worker-ended-last ]]; then fixture_format "\${@: -1}" '$9' '%9' 999999999
            else fixture_format "\${@: -1}" '' '' ''; fi ;;
        has-session|kill-session)
            (( session_exists )) || { printf "can't find session: %s\\n" "$target" >&2; return 1; }
            [[ "$1" == kill-session ]] || return 0
            [[ "$target" == '$4' ]] || exit 9
            printf 'gone' > "$HOME/worker"; printf 'session-ended:$4\\n' >> "$HOME/events"
            case "$MODE" in shared-*|duplicate-survivor) : ;; *) printf 'gone' > "$HOME/pane"; printf 'gone' > "$HOME/life" ;; esac
            [[ "$MODE" != last-session ]] || printf 'gone' > "$HOME/server" ;;
        kill-pane)
            [[ "$target" == '%8' && "$pane_state" == live ]] || { printf "can't find pane: %s\\n" "$target" >&2; return 1; }
            printf 'gone' > "$HOME/pane"; printf 'gone' > "$HOME/life"; printf 'pane-ended\\n' >> "$HOME/events" ;;
        *) exit 9 ;;
    esac
}
fixture_format() {
    local value="$1" owner label
    owner=''; label=''
    [[ -z "$2" ]] || owner="$(fixture_owner "$2")"
    [[ -z "$3" ]] || label="$(fixture_pane_label "$3")"
    value="\${value//'#{session_id}'/$2}"
    value="\${value//'#{pane_id}'/$3}"
    value="\${value//'#{pane_pid}'/$4}"
    value="\${value//'#{@ad_owner}'/$owner}"
    value="\${value//'#{@ad_pane}'/$label}"
    value="\${value//[[:cntrl:]]/_}"
    printf '%s\\n' "$value"
}
fixture_owner() {
    if [[ "\${1:-}" == '$5' ]]; then printf 'ad1 %s $5 viewer %s' "$TOKEN" "$STORE"; return; fi
    if [[ "\${1:-}" == '$9' && "$MODE" != no-pane ]]; then printf 'ad1 %s $9 other-worker %s' "$TOKEN" "$STORE"; return; fi
    case "$MODE" in
        label-mismatch) printf 'ad1 aaaaaaaaaaaaaaaa $4 fixture %s' "$STORE" ;;
        absent-labels) : ;;
        foreign-label) printf 'ad1 %s $4 fixture 1111111111111111' "$TOKEN" ;;
        other-instance) printf 'ad1 %s $4 other-instance %s' "$TOKEN" "$STORE" ;;
        no-pane) printf 'ad1 aaaaaaaaaaaaaaaa $9 fixture %s' "$STORE" ;;
        *) printf 'ad1 %s $4 fixture %s' "$TOKEN" "$STORE" ;;
    esac
}
fixture_pane_label() {
    if [[ "\${1:-}" == '%9' ]]; then printf '%s %%9' "$TOKEN"; return; fi
    local worker; read -r worker < "$HOME/worker" || :
    if [[ "$MODE" == shared-foreign-label && "$worker" != live ]]; then printf '%s %%9' "$TOKEN"; return; fi
    case "$MODE" in
        label-mismatch) printf 'aaaaaaaaaaaaaaaa %%8' ;;
        absent-labels) : ;;
        other-pane-label) printf '%s %%9' "$TOKEN" ;;
        *) printf '%s %%8' "$TOKEN" ;;
    esac
}
_scenario_proc_starttime() {
    local worker n; read -r worker < "$HOME/worker" || :; read -r n < "$HOME/listings" || :
    if [[ "$MODE" == pid-reused || "$MODE" == shared-start-changed && "$worker" != live || "$MODE" == prestop-start-changed && "$n" -ge 2 ]]; then printf '11'
    elif [[ "$1" == 999999991 ]]; then printf '10'; else printf '20'; fi
}
pid_alive() {
    local life n
    read -r life < "$HOME/life" || :
    [[ "$life" == gone ]] || return 0
    [[ "$MODE" != exit-timeout ]] || return 0
    [[ "$1" == 999999992 ]] || return 1
    read -r n < "$HOME/polls" || :; n=$((n + 1)); printf '%s' "$n" > "$HOME/polls"
    (( n < 3 ))
}
_scenario_pid_gone() { ! pid_alive "$1"; }
_scenario_delete_proc_snapshot() {
    _SCENARIO_DELETE_OBS_KNOWN=1; _SCENARIO_DELETE_OBS_ALIVE=0
    case "$1" in 999999991) _SCENARIO_DELETE_OBS_START=10 ;; 999999992) _SCENARIO_DELETE_OBS_START=20 ;; *) _SCENARIO_DELETE_OBS_START=30 ;; esac
    if [[ "$MODE" == pid-reused && "$1" == 999999991 ]]; then _SCENARIO_DELETE_OBS_START=11; fi
    _SCENARIO_DELETE_OBS_STATE=Z
    if pid_alive "$1"; then _SCENARIO_DELETE_OBS_ALIVE=1; _SCENARIO_DELETE_OBS_STATE=S; fi
    if [[ "$MODE" == pid-reused && "$1" == 999999991 ]]; then _SCENARIO_DELETE_OBS_ALIVE=1; _SCENARIO_DELETE_OBS_STATE=S; fi
    _SCENARIO_DELETE_OBS_COMM=$'fixture ) worker\\nname'
    _SCENARIO_DELETE_OBS_PPID=11; _SCENARIO_DELETE_OBS_PGID=12; _SCENARIO_DELETE_OBS_SID=13
}
ad_admin_capture() {
    [[ "$*" == 'delete --instance-id fixture' ]] || exit 9
    local life n; read -r life < "$HOME/life" || :
    read -r n < "$HOME/deletes" || :; printf '%s' "$((n + 1))" > "$HOME/deletes"
    printf 'delete:%s\\n' "$life" >> "$HOME/events"
    AD_OUT="$HOME/delete.json"; AD_ERR="$HOME/delete.err"; AD_RC=0
    if [[ "$life" == gone ]]; then
        read -r n < "$HOME/polls" || :
        (( n >= 3 )) || { printf '{"results":{"fixture":"ErrSpawnNotDeletable"}}' > "$AD_OUT"; return; }
    fi
    if [[ "$life" != gone && "$MODE" != uncovered && "$MODE" != old-release && "$MODE" != wrong-refusal ]]; then
        printf '{"results":{"fixture":"ErrSpawnNotDeletable"}}' > "$AD_OUT"
        if [[ "$MODE" == changed-row ]]; then printf '1' > "$HOME/revision"; fi
    else printf '{"results":{"fixture":"ok"}}' > "$AD_OUT"; fi
}
# P3/P5: a gone target is not an error for reads, but is for actions/list -s.
[[ "$(_scenario_tmux display-message -p -t %404 '#{pane_id} #{pane_pid}')" == ' ' ]] || exit 9
[[ -z "$(_scenario_tmux show-options -qv -t '$404' @ad_owner)" ]] || exit 9
[[ -z "$(_scenario_tmux show-options -p -qv -t %404 @ad_pane)" ]] || exit 9
for verb in kill-pane kill-session has-session; do if _scenario_tmux "$verb" -t %404; then exit 9; fi; done
if _scenario_tmux list-panes -s -t '$404' -F '#{pane_id}'; then exit 9; fi
printf 'gone' > "$HOME/server"
for verb in display-message show-options has-session kill-pane list-panes; do
    if _scenario_tmux "$verb" -t %404; then exit 9; fi
    [[ "$(_scenario_tmux_err)" == 'no server running on '* ]] || exit 9
done
printf 'live' > "$HOME/server"
(ad_delete_unusable_row fixture)
printf 'RESULT=%s\\n' "$?"
while IFS= read -r event; do printf '%s\\n' "$event"; done < "$HOME/events"`, ['jq', 'tr'])
    expect(output).toContain(`RESULT=${accepted ? 0 : 1}`)
    if (accepted) {
      expect(output).toContain(mode === 'already-exited' || mode === 'pid-reused' || mode.startsWith('worker-ended') ? 'delete:gone' : 'session-ended:$4')
      if (mode === 'pid-reused' || mode.startsWith('worker-ended')) expect(output).not.toContain('session-ended:')
      if (mode.startsWith('worker-ended')) expect(output).toContain('already gone before stop')
      if (mode === 'shared-pane') expect(output).toContain('pane-ended')
      else expect(output).not.toContain('pane-ended')
      if (mode === 'label-mismatch' || mode === 'absent-labels') expect(output).toContain('label difference:')
      expect(output).toContain('delete:gone')
      if (mode === 'covered' || mode === 'shared-pane') expect(output).toContain('delete:live\nsession-ended:$4')
      if (mode === 'uncovered' || mode === 'old-release') expect(output).not.toContain('delete:live')
    } else if (['foreign-label', 'other-instance', 'other-pane-label', 'no-pane', 'duplicate-pane'].includes(mode)) {
      expect(output).toContain(mode === 'no-pane' || mode === 'duplicate-pane' ? 'identity-matched session count' : 'foreign')
      expect(output).not.toContain('poll-sleep')
      expect(output).not.toContain('session-ended:')
      expect(output).not.toContain('delete:')
      if (mode === 'no-pane') {
        expect(output).toContain('"session_id":"$9"')
        expect(output).toContain('"pane_id":"%9"')
        expect(output).toContain('"pane_pid":"999999999"')
        expect(output).toContain('"owner":"ad1 aaaaaaaaaaaaaaaa $9 fixture fedcba9876543210"')
      }
    } else if (['shared-pid-changed', 'shared-start-changed', 'shared-foreign-label', 'duplicate-survivor', 'prestop-pid-changed', 'prestop-start-changed', 'listing-error', 'survivor-listing-error'].includes(mode)) {
      expect(output).not.toContain('delete:gone')
      expect(output).not.toContain('pane-ended')
      if (mode.startsWith('prestop-') || mode === 'listing-error') expect(output).not.toContain('session-ended:')
      expect(output).toContain(mode.includes('listing-error') ? 'could not list' : mode === 'duplicate-survivor' ? 'multiple' : mode === 'shared-foreign-label' ? 'foreign' : 'process identity changed')
    } else if (mode === 'worker-ended-live') {
      expect(output).toContain('already gone before stop')
      expect(output).toContain('owned processes did not exit')
      expect(output).toContain('session_ended=already_gone')
      expect(output).not.toContain('session-ended:')
      expect(output).not.toContain('delete:gone')
    } else if (mode === 'exit-timeout') {
      expect(output).toContain('owned processes did not exit')
      expect(output).not.toContain('delete:gone')
      expect(output).toContain('labelled_session=$4 session_ended=yes')
      const blockers = output.split('\n').filter(line => line.startsWith('  blocking process: '))
        .map(line => JSON.parse(line.slice('  blocking process: '.length)))
      expect(blockers.map(blocker => blocker.source)).toEqual(['row pid', 'row pane_pid', 'launch fixture role helper', 'captured pane'])
      for (const [index, blocker] of blockers.entries()) expect(blocker).toEqual({
        source: blocker.source, pid: String(999999991 + index % 3),
        recorded_start: String(10 + index % 3 * 10), observed_start: String(10 + index % 3 * 10),
        state: 'S', comm: 'fixture ) worker\nname', ppid: '11', pgid: '12', sid: '13', namespace_match: 'not_recorded',
      })
    } else expect(output).toContain(mode === 'changed-row' ? 'changed the row' : 'ErrSpawnNotDeletable')
  })
  const reshimHelpers = ['_scenario_place', '_scenario_is_shim', '_scenario_check_shim_at', '_scenario_shim_over', 'install_ad_shim', 'install_ad_admin_shim', 'reshim_ad'].map(name => helper(name)).join('\n')
  const versionId = 'a1'.repeat(32)
  const reShimFixture = (versioned: boolean) => {
    const root = join(home, 'scenario')
    const adRoot = join(root, 'home/.config/agent-director')
    const versionDir = join(adRoot, 'versions', versionId)
    mkdirSync(versionDir, { recursive: true })
    mkdirSync(join(adRoot, 'bin'))
    mkdirSync(join(adRoot, 'admin'))
    const shim = join(root, 'shim-source')
    writeFileSync(shim, '# inert fixture shim\nexit 97\n', { mode: 0o755 })
    writeFileSync(join(root, 'agent-director-unresponsive.json'), '{}')
    symlinkSync(`versions/${versionId}`, join(adRoot, 'current'))
    const entries = ['bin/agent-director', 'admin/agent-director-admin'].map(relative => {
      const name = relative.split('/').at(-1)!
      const target = join(versionDir, name)
      const entry = join(adRoot, relative)
      writeFileSync(target, `# inert ${name}\nexit 98\n`, { mode: 0o755 })
      if (versioned) symlinkSync(`../current/${name}`, entry)
      else copyFileSync(target, entry)
      return { entry, target }
    })
    const code = `${reshimHelpers}
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
SCENARIO_ROOT="$HOME/scenario"
SCENARIO_AD_ROOT="$SCENARIO_ROOT/home/.config/agent-director"
SCENARIO_AD_SHIM_SRC="$SCENARIO_ROOT/shim-source"
SCENARIO_AD_SHIM_MARKER='# inert fixture shim'
SCENARIO_FIXTURES="$SCENARIO_ROOT"
(reshim_ad fixture)
printf 'RESULT=%s' "$?"`
    return { root, adRoot, versionDir, shim, entries, code }
  }
  const immutableFile = (path: string) => ({ bytes: readFileSync(path, 'utf8'), mode: lstatSync(path).mode, inode: lstatSync(path).ino })
  const reshimTools = ['cp', 'chmod', 'mv', 'mktemp', 'dirname', 'realpath', 'grep']
  test.each([true, false])('re-shim preserves installed bytes and immutable layout (versioned=%s)', versioned => {
    const fixture = reShimFixture(versioned)
    const before = fixture.entries.map(({ target }) => immutableFile(target))
    const current = join(fixture.adRoot, 'current')
    const currentInode = lstatSync(current).ino
    expect(shell(fixture.code, reshimTools)).toBe('RESULT=0')
    for (const [index, { entry, target }] of fixture.entries.entries()) {
      expect(lstatSync(entry).isFile()).toBe(true)
      expect(lstatSync(entry).isSymbolicLink()).toBe(false)
      expect(readFileSync(entry, 'utf8')).toBe(readFileSync(fixture.shim, 'utf8'))
      expect(lstatSync(`${entry}.real`).isFile()).toBe(true)
      expect(lstatSync(`${entry}.real`).isSymbolicLink()).toBe(false)
      expect(readFileSync(`${entry}.real`)).toEqual(readFileSync(target))
      expect(immutableFile(target)).toEqual(before[index])
    }
    expect(readdirSync(fixture.versionDir).sort()).toEqual(['agent-director', 'agent-director-admin'])
    expect(readlinkSync(current)).toBe(`versions/${versionId}`)
    expect(lstatSync(current).ino).toBe(currentInode)
  })
  test.each(['runtime', 'admin'].flatMap(entry => [
    ['dangling', 'dangling or unresolvable symlink'],
    ['outside-version', 'outside the versioned install layout'],
    ['shim', 'is the shim itself'],
    ['outside-scenario', 'outside SCENARIO_ROOT'],
    ['wrong-basename', 'basename does not match'],
    ['not-executable', 'not a regular executable file'],
    ['invalid-version', 'outside the versioned install layout'],
  ].map(([mode, reason]) => [entry, mode, reason])))('re-shim refuses %s %s link without replacing it', (entryKind, mode, reason) => {
    const fixture = reShimFixture(true)
    const { entry, target } = fixture.entries[entryKind === 'runtime' ? 0 : 1]!
    const name = entry.split('/').at(-1)!
    let destination = target
    if (mode === 'dangling') destination = join(fixture.adRoot, 'missing', name)
    if (mode === 'outside-version') destination = join(fixture.adRoot, 'other', name)
    if (mode === 'outside-scenario') destination = join(home, 'outside', name)
    if (mode === 'wrong-basename') destination = join(fixture.versionDir, 'other-name')
    if (mode === 'invalid-version') destination = join(fixture.adRoot, 'versions', 'A'.repeat(64), name)
    if (destination !== target && mode !== 'dangling') {
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(target, destination)
    }
    if (mode === 'shim') copyFileSync(fixture.shim, destination)
    if (mode === 'not-executable') chmodSync(destination, 0o644)
    rmSync(entry)
    symlinkSync(destination, entry)
    const before = mode === 'dangling' ? undefined : immutableFile(destination)
    const output = shell(fixture.code, reshimTools)
    expect(output).toContain(reason!)
    expect(output).toContain('RESULT=1')
    expect(lstatSync(entry).isSymbolicLink()).toBe(true)
    expect(readlinkSync(entry)).toBe(destination)
    expect(existsSync(`${entry}.real`)).toBe(false)
    if (before) expect(immutableFile(destination)).toEqual(before)
  })
  const fixturePrelude = `${shimHelpers}
${helper('expect_fails_in_home', selfCheck)}
require_ci_image() { :; }
require_scenario_home() { :; }
fail() { printf 'FAIL: %s: %s\\n' "$TEST_NAME" "$*" >&2; exit 1; }
TEST_NAME=test-fixture
SCENARIO_ROOT="$HOME"
SCENARIO_AD_SHIM_MARKER='# inert fixture shim'
SCENARIO_AD_SHIM_SRC="$HOME/shim-source"
SCENARIO_RELEASE_BIN="$HOME/inert-binary"
printf '%s\\n' "$SCENARIO_AD_SHIM_MARKER" 'exit 97' > "$SCENARIO_AD_SHIM_SRC"
printf '%s\\n' 'exit 98' > "$SCENARIO_RELEASE_BIN"`
  test('versioned re-shim self-check uses an alternate HOME for both entries', () => {
    const output = shell(`${fixturePrelude}
${reshimHelpers}
${helper('check_ad_admin_shim')}
${helper('leg_versioned_reshim', selfCheck)}
SCENARIO_RELEASE_ADMIN="$HOME/inert-admin"
SCENARIO_FIXTURES="$HOME"
printf '%s\\n' 'exit 96' > "$SCENARIO_RELEASE_ADMIN"
printf '{}' > "$HOME/agent-director-unresponsive.json"
_scenario_ad_contract release
original_root="$SCENARIO_AD_ROOT"
leg_versioned_reshim
[[ "$SCENARIO_AD_ROOT" == "$original_root" ]] || exit 2
printf 'RESULT=0'`, [...reshimTools, 'mkdir', 'ln', 'cmp', 'readlink'])
    expect(output).toBe('RESULT=0')
  })
  test.each(['versioned', 'regular', 'legacy', 'invalid-version', 'unrelated-root', 'bare'])('stub stop line finds the shim log for %s hook paths', mode => {
    const relativeRoot = 'scenario space/home/.config/agent-director'
    const relativeBin = mode === 'versioned' ? `${relativeRoot}/versions/${versionId}/agent-director`
      : mode === 'invalid-version' ? `${relativeRoot}/versions/${'A'.repeat(64)}/agent-director`
      : mode === 'unrelated-root' ? `scenario/other/versions/${versionId}/agent-director`
      : mode === 'legacy' ? 'scenario/home/.agent-director/bin/agent-director.real'
      : mode === 'bare' ? 'agent-director' : `${relativeRoot}/bin/agent-director.real`
    const relativeLog = mode === 'versioned' ? `${relativeRoot}/bin/agent-director-shim.log`
      : `${dirname(relativeBin)}/agent-director-shim.log`
    const log = join(home, relativeLog)
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '')
    shell(`${helper('write_stop_line', worker)}
STATUS_BIN=${mode === 'bare' ? 'agent-director' : `"$HOME/${relativeBin}"`}
write_stop_line fixture-instance fixture-reason 2> "$HOME/fallback.log"`)
    const actual = readFileSync(mode === 'bare' ? join(home, 'fallback.log') : log, 'utf8')
    expect(actual).toMatch(/^stop\t[^\n]+\n$/)
    expect(actual.split('\t')).toHaveLength(6)
    expect(actual).toContain('fixture-instance: fixture-reason')
    if (mode === 'bare') expect(readFileSync(log, 'utf8')).toBe('')
    else expect(readFileSync(join(home, 'fallback.log'), 'utf8')).toBe('')
    assertNoLeak(actual)
  })
  test.each([
    ['colocated', true], ['legacy', true], ['versioned', true],
    ['foreign-root', false], ['uppercase-version', false], ['short-version', false],
    ['nested-version', false], ['wrong-name', false], ['version-directory-log', false],
    ['wrong-log-name', false], ['bare-command', false], ['missing-args', false],
  ] as const)('re-fire hold accepts only hook paths mapping to its shim log: %s', (mode, accepted) => {
    const root = join(home, 'scenario home/.config/agent-director')
    let bin = `${root}/bin/agent-director.real`
    let log = `${root}/bin/agent-director-shim.log`
    if (mode === 'legacy') { bin = `${home}/scenario/.agent-director/bin/agent-director.real`; log = `${dirname(bin)}/agent-director-shim.log` }
    if (['versioned', 'version-directory-log'].includes(mode)) bin = `${root}/versions/${versionId}/agent-director`
    if (mode === 'foreign-root') bin = `${home}/other/.config/agent-director/versions/${versionId}/agent-director`
    if (mode === 'uppercase-version') bin = `${root}/versions/${'A'.repeat(64)}/agent-director`
    if (mode === 'short-version') bin = `${root}/versions/${versionId.slice(1)}/agent-director`
    if (mode === 'nested-version') bin = `${root}/versions/${versionId}/nested/agent-director`
    if (mode === 'wrong-name') bin = `${root}/versions/${versionId}/agent-director-admin`
    if (mode === 'version-directory-log') log = `${dirname(bin)}/agent-director-shim.log`
    if (mode === 'wrong-log-name') log = `${root}/bin/other.log`
    if (mode === 'bare-command') bin = 'agent-director'
    const settings = { hooks: { SessionStart: [{ hooks: [{ command: bin, ...(mode === 'missing-args' ? {} : { args: ['hook'] }) }] }] } }
    const output = shell(`${helper('leg_refire_hold', selfCheck)}
SCENARIO_AD_ROOT="$HOME/no-install"
SCENARIO_AD_SHIM_LOG="${log}"
FIXTURE_SETTINGS='${JSON.stringify(settings)}'
REFIRE_GRACE_S=60
REFIRE_PERIOD_S=2
REFIRE_ID=fixture-instance
line_count() { printf '0'; }
cscb_ad_count() { printf '0'; }
hold_row() { HELD_PID=123; HELD_LS=1; HELD_LAUNCH=fixture; HELD_SETTINGS="$FIXTURE_SETTINGS"; }
seconds_plus() { printf '0'; }
sleep() { :; }
stub_running() { :; }
trail_read() { :; }
expect_row_state() { [[ "$*" == 're-fire hold fixture-instance pending' ]] || exit 9; printf 'CHECKED\\n'; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(leg_refire_hold)
printf 'RESULT=%s' "$?"`, ['jq'])
    expect(output).toContain(accepted ? 'CHECKED\nRESULT=0' : 'RESULT=1')
    if (!accepted) expect(output).toContain(mode === 'missing-args' ? 'not exec form' : 'SessionStart hook names')
  })
  test('shim self-check checks and rejects corruption in its alternate HOME', () => {
    const output = shell(`${fixturePrelude}
${helper('leg_shim_check', selfCheck)}
${helper('_scenario_check_shim_at').replace('_scenario_check_shim_at()', 'check_fixture_shim()')}
_scenario_check_shim_at() { printf '%s\\n' "$1"; check_fixture_shim "$@"; }
_scenario_ad_contract release
mkdir -p "$SCENARIO_AD_ROOT/bin"
cp "$SCENARIO_AD_SHIM_SRC" "$SCENARIO_AD_BIN"
cp "$SCENARIO_RELEASE_BIN" "$SCENARIO_AD_BIN.real"
chmod 0755 "$SCENARIO_AD_BIN" "$SCENARIO_AD_BIN.real"
leg_shim_check
printf '%s' "$SCENARIO_AD_ROOT"`, ['grep', 'sed', 'mkdir', 'cp', 'chmod', 'rm', 'ln'])
    expect(output).toBe(`${home}/home-shim-check/.config/agent-director/bin/agent-director\n${home}/.config/agent-director`)
  })
  test.each(['0.10.0', '0.11.0', '0.12.0'])('negative HOME fixture keeps the %s stage and leaves the parent contract intact', (version) => {
    const output = shell(`${fixturePrelude}
_scenario_ad_contract '${version}'
original_root="$SCENARIO_AD_ROOT"
original_flag="$SCENARIO_AD_ID_FLAG"
original_bin="$SCENARIO_AD_BIN"
original_log="$SCENARIO_AD_SHIM_LOG"
_SCENARIO_REAL_AD_SHIM_LOG="$original_log"
mkdir -p "$SCENARIO_AD_ROOT/bin"
cp "$SCENARIO_AD_SHIM_SRC" "$SCENARIO_AD_BIN"
cp "$SCENARIO_RELEASE_BIN" "$SCENARIO_AD_BIN.real"
chmod 0755 "$SCENARIO_AD_BIN" "$SCENARIO_AD_BIN.real"
fixture_home="$HOME/alternate"
fixture_root="$fixture_home/\${SCENARIO_AD_ROOT#"$HOME/"}"
mkdir -p "$fixture_root/bin"
cp "$SCENARIO_RELEASE_BIN" "$fixture_root/bin/agent-director.real"
chmod 0755 "$fixture_root/bin/agent-director.real"
ln -s "$SCENARIO_AD_SHIM_SRC" "$fixture_root/bin/agent-director"
expect_fails_in_home symlink "$fixture_home" 'is a symlink, not the shim' check_ad_shim
grep -qF "$fixture_root/bin/agent-director is a symlink" "$SCENARIO_ROOT/expect-fails.out" || exit 2
rm "$fixture_root/bin/agent-director"
cp "$SCENARIO_RELEASE_BIN" "$fixture_root/bin/agent-director"
chmod 0755 "$fixture_root/bin/agent-director"
expect_fails_in_home marker "$fixture_home" "does not carry the shim's marker" check_ad_shim
grep -qF "$fixture_root/bin/agent-director does not carry" "$SCENARIO_ROOT/expect-fails.out" || exit 3
[[ "$SCENARIO_AD_ROOT" == "$original_root" && "$SCENARIO_AD_ID_FLAG" == "$original_flag" ]] || exit 4
[[ "$SCENARIO_AD_BIN" == "$original_bin" && "$SCENARIO_AD_SHIM_LOG" == "$original_log" && "$_SCENARIO_REAL_AD_SHIM_LOG" == "$original_log" ]] || exit 5
printf '%s' "$SCENARIO_AD_ROOT"`, ['grep', 'sed', 'mkdir', 'cp', 'chmod', 'rm', 'ln'])
    expect(output).toBe(`${home}/${version === '0.12.0' ? '.config/agent-director' : '.agent-director'}`)
  })
  test('old seeder reaches capture with the guarded legacy argv and no agent flag', () => {
    const output = shell(`${helper('seed_010_row')}

require_ci_image() { :; }
require_scenario_home() { :; }
_scenario_tmux_check() { :; }
_scenario_require_010() { printf 'guard\n'; }
_scenario_check_instance_id() { :; }
_scenario_tmux() { return 1; }
_scenario_stub_mode_of() { printf 'silent'; }
ad_capture() { printf '<%s>' "$@"; exit 0; }
STUB_MODE_AT_ONCE=at-once
seed_010_row test-old old-session "$HOME" service=cscb`)
    expect(output).toBe(`guard\n<spawn><--cwd><${home}><--claude-instance-id><test-old><--tmux-session-name><old-session><--label><service=cscb>`)
    expect(output).not.toContain('<--agent>')
  })
  test.each(['0.10.0', '0.11.0', '0.12.0'])('row query for %s uses the installed schema column', (version) => {
    const output = shell(`${helper('_scenario_ad_contract')}
${helper('_scenario_row_json')}
_scenario_store_read() { printf '%s' "$2"; }
_scenario_ad_contract '${version}'
_scenario_row_json row test-id`)
    expect(output).toBe(`SELECT * FROM spawns WHERE ${version === '0.12.0' ? 'instance_id' : 'claude_instance_id'} = 'test-id'`)
  })
  test.each([
    ['--claude-instance-id test-id'], ['--claude-instance-id=test-id'],
    ['--instance-id test-id'], ['--instance-id=test-id'],
  ])('mixed upgrade call logs decode %s exactly', (args) => {
    const result = shell(`${helper('_scenario_ad_id')}\n_L_ARGS=(${args})\n_scenario_ad_id\nprintf '%s' "$_L_ID"`)
    expect(result).toBe('test-id')
  })
  test.each(['test0', 'test14'].flatMap((script) => ['pass', 'live-row', 'live-worker', 'live-session', 'metadata-loss', 'state-loss', 'cwd-loss'].map((mode) => [script, mode])))('%s seed migration %s: quiesce before install and preserve terminal rows with no host executables', (script, mode) => {
    const upgradeCheck = readFileSync(join(import.meta.dir, 'integration/test-14-fmk-kill-fails.sh'), 'utf8')
    const count = script === 'test14' ? 4 : 3
    const code = `${helper('_scenario_ad_contract')}
${(script === 'test14' ? ['t14_upgrade_row_quiescent', 't14_upgrade_seeded_rows'] : ['nested_seed_row_quiescent', 'nested_quiesce_seed_row', 'nested_migrate_seed_rows', 'nested_expect_row']).map((name) => helper(name, script === 'test14' ? upgradeCheck : selfCheck)).join('\n')}
SCENARIO_REAL_TMUX=fixture_tmux
SCENARIO_WORKER_END_S=2
SCENARIO_RELEASE_BIN=inert
SCENARIO_ROOT="$HOME"
AD_OUT="$HOME/row.json"
AD_ERR="$HOME/err"
MODE='${mode}'
UA_ID=t0-010-row
UB_ID=cscb_ops_team_C0T0AAA01
P_ID=cscb_C0T0BBB02
Q_ID=cscb_q
phase=old
polls=0
kills=0
_scenario_ad_contract 0.10.0
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
pid_alive() { [[ "$MODE" == live-worker ]]; }
fixture_tmux() { if [[ "$1" == display-message ]]; then printf 101; return 0; fi; [[ "$MODE" == live-session ]]; }
wait_until() {
    local bound="$1"; shift 2
    [[ "$bound" == 2 ]] || exit 9
    for attempt in 1 2 3; do
        polls=$((polls + 1))
        "$@" && return 0
    done
    fail bounded-quiescence
}
ad_capture() {
    AD_RC=0
    printf '%s %s %s\\n' "$phase" "$1" "\${2:-}" >> "$HOME/calls"
    case "$1" in
      kill) [[ "$2" == "$SCENARIO_AD_ID_FLAG" ]] || exit 10; kills=$((kills + 1));;
      find-missing) :;;
      get)
        local id="$3" session labels state=ended cwd="/fixture/$3"
        case "$id" in
          t0-010-row) session=t0_010_row; labels='{"team":"t0"}';;
          cscb_ops_team_C0T0AAA01) session=slack_bot_ops_team_C0T0AAA01; labels='{"service":"cscb","channel":"C0T0AAA01"}';;
          cscb_C0T0BBB02) session=slack_bot_C0T0BBB02; labels='{"service":"cscb","channel":"C0T0BBB02"}'; state=missing;;
          cscb_q) session=slack_bot_q; labels='{}';;
        esac
        [[ "$MODE" != live-row ]] || state=waiting
        if [[ "$phase" == release ]]; then
          [[ "$MODE" != metadata-loss ]] || labels='{}'
          [[ "$MODE" != state-loss ]] || state=waiting
          [[ "$MODE" != cwd-loss ]] || cwd=/corrupted
        fi
        printf '{"%s":"%s","tmux_session_name":"%s","labels":%s,"state":"%s","cwd":"%s"}\\n' "$SCENARIO_AD_ID_COLUMN" "$id" "$session" "$labels" "$state" "$cwd" > "$AD_OUT";;
      *) exit 11;;
    esac
}
install_ad_release() {
    [[ "$kills" == ${count} && "$polls" == ${count} ]] || exit 12
    printf 'INSTALL\\n'
    phase=release
    _scenario_ad_contract release
}
check_ad_shim() { :; }
expect_shim_in_place() { :; }
ad_store_id() { printf 0123456789abcdef; }
(${script === 'test14' ? 't14_upgrade_seeded_rows' : 'nested_migrate_seed_rows 101 102 103'})
printf 'RESULT=%s\\n' "$?"
while IFS= read -r line; do printf '%s\\n' "$line"; done < "$HOME/calls"`
    const output = shell(code, ['jq', 'head', 'tr', 'cmp'])
    assertNoLeak({ output })
    if (mode === 'pass') {
      expect(output).toContain('INSTALL')
      if (script === 'test0') expect(output).toContain('CHECK: seeded rows quiescent before install\nINSTALL\nCHECK: rows survive the release\'s install')
      expect(output).toContain('RESULT=0')
      expect(output.match(/old kill /g)).toHaveLength(count)
      expect(output.match(/old get /g)).toHaveLength(script === 'test14' ? 8 : 3)
      expect(output.match(/release get /g)).toHaveLength(count)
      expect(output).toContain('old kill --claude-instance-id')
      expect(output).toContain('release get --instance-id')
    } else {
      expect(output).toContain('RESULT=1')
      if (mode.startsWith('live-')) {
        expect(output).toContain('REFUSED: bounded-quiescence')
        expect(output).not.toContain('INSTALL')
        expect(output.match(/old find-missing /g)).toHaveLength(3)
      } else {
        expect(output).toContain('INSTALL')
        expect(output).not.toContain("CHECK: rows survive the release's install")
      }
    }
    expect(output).not.toMatch(/--agent|expire|delete/)
  })
  test.each(['reports', 'never-reports'])('reinstall %s: await an AD report before kill', (mode) => {
    const output = shell(`${helper('leg_reinstall', selfCheck)}
${helper('nested_seed_row_quiescent', selfCheck)}
${helper('nested_quiesce_seed_row', selfCheck)}
${helper('nested_seed_row_reported', selfCheck)}
SCENARIO_AD_ID_FLAG=--instance-id
SCENARIO_REAL_TMUX=fixture_tmux
SCENARIO_WORKER_END_S=10
SCENARIO_SEED_REPORT_S=90
T0_ROW_ID=t0-self-check
T0_SESSION=t0-self-check
AD_OUT="$HOME/row.json"
AD_ERR="$HOME/err"
state=pending
polls=0
killed=0
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
fixture_tmux() { [[ "$1" != display-message ]] || { printf 101; return 0; }; (( killed == 0 )); }
pid_alive() { (( killed == 0 )); }
ad_capture() {
  AD_RC=0
  case "$1" in
    get) printf '{"state":"%s","cwd":"/fixture"}' "$state" > "$AD_OUT";;
    kill) printf 'KILL:%s\\n' "$state"; killed=1;;
    find-missing) [[ "$state" != waiting ]] || state=missing;;
    *) exit 9;;
  esac
}
wait_until() {
  local bound="$1"; shift 2
  for attempt in 1 2 3; do
    polls=$((polls + 1))
    if [[ '${mode}' == reports && "$polls" == 2 ]]; then state=waiting; fi
    "$@" && return 0
  done
  fail "bounded wait $bound"
}
install_ad_release() { [[ "$state" == missing && "$killed" == 1 ]] || exit 10; printf 'INSTALL\\n'; exit 0; }
(leg_reinstall)
printf 'RESULT=%s' "$?"`, ['jq', 'head'])
    if (mode === 'reports') {
      expect(output).toBe('KILL:waiting\nINSTALL\nRESULT=0')
    } else {
      expect(output).toContain('REFUSED: bounded wait 90')
      expect(output).toContain('RESULT=1')
      expect(output).not.toContain('KILL:')
      expect(output).not.toContain('INSTALL')
    }
  })
  test('test-14 harness seeds report in without an approver and P becomes silent only after upgrade', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-14-fmk-kill-fails.sh'), 'utf8')
    const seed = source.slice(source.indexOf('U_CONFIG='), source.indexOf('\n# No worker may cross'))
    const output = shell(`
SCENARIO_TAG=inert
SCENARIO_ROOT="$HOME"
SVC_LABEL=service=cscb
PERSONA_LABEL=persona
STUB_MODE_SILENT=silent
STUB_MODE_AT_ONCE=at-once
declare -A modes
persona_key() { printf '%s' "$1"; }
t14_value() { printf -v "$1" p; }
make_workdir() { printf '/fixture/%s' "$1"; }
stub_mode() { modes[$1]="$2"; }
seed_prepersona_fleet() {
  [[ "\${modes[$UA_WORK]}" == at-once && "\${modes[$UB_WORK]}" == at-once ]] || exit 7
  printf '%s a a-session a-sid a-pane\\n%s b b-session b-sid b-pane\\n' "$UA_CHANNEL" "$UB_CHANNEL"
}
seed_010_row() { [[ "\${modes[$3]}" == at-once ]] || exit 7; }
fail() { exit 1; }
(set -e
${seed}
[[ "\${modes[$P_WORK]}" == at-once ]])
printf 'RESULT=%s' "$?"`, ['jq', 'grep'])
    expect(output).toBe('RESULT=0')
    const upgrade = source.indexOf('\nt14_upgrade_seeded_rows\n')
    const rebuild = source.indexOf('for fixture in A B P Q; do', upgrade)
    const silent = source.indexOf('stub_mode "${P_ROW_WORK}" "${STUB_MODE_SILENT}"', upgrade)
    expect(silent).toBeGreaterThan(upgrade)
    expect(silent).toBeLessThan(rebuild)
  })
  test('released malformed-config printer decodes the native error and preserves CONFIG onset', async () => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
    const start = source.indexOf('const CONFIG_MALFORMED_ERR_NAME')
    const end = source.indexOf('/** `adConfigMalformedOnset', start)
    const compiled = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const decode = new Function('fail', 'PRINTER_FAIL_EXIT', `${compiled}\nreturn configMalformedError;`)(
      (_code: number, reason: string) => { throw new Error(reason) }, 1,
    )
    const err = await decode('adConfigMalformedOnset', 'invalid timer', { importAgentDirectorClient: async () => agentDirectorClient })
    expect(err).toBeInstanceOf(agentDirectorClient.ErrConfigMalformed)
    expect(classifyAdError(err)).toEqual({ errorClass: AD_ERROR_CLASS_CONFIG, reportedName: 'ErrConfigMalformed', message: 'invalid timer' })
    expect(adConfigMalformedOnset(err)).toContain('invalid timer')
    await expectRejectionToThrow(decode('adConfigMalformedOnset', 'bad', { importAgentDirectorClient: async () => ({}) }), 'native malformed-config')
  })
  test.each([
    ['J', 't19_leg_removed_readded', 'the re-add'],
    ['K', 't19_leg_credentials_changed', 'the change'],
  ] as const)('test-19 %s reviews a fresh channel choice at the identity reset', (prefix, legName, step) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-19-fmk-reuse.sh'), 'utf8')
    const leg = helper(legName, source)
    // The config function contains a JSON heredoc with its own closing brace.
    const configBuilder = source.match(/^t19_config\(\) \{\n[\s\S]*?^EOF\n\}/m)
    expect(configBuilder).not.toBeNull()
    const apply = leg.indexOf(`    t19_apply_config "\${step}: ${step}"`)
    const editStart = leg.lastIndexOf('    t19_mark\n', apply)
    expect(apply).toBeGreaterThan(-1)
    expect(editStart).toBeGreaterThan(-1)
    // Run only the config builders and the actual operator-edit fragment.
    // No harness sourcing, lifecycle function, AD/tmux or server is run.
    const configs = shell(`set -eu
${helper('t19_persona_json', source)}
${configBuilder![0]}
${prefix}_NAME=fixture
${prefix}_CREDS="$HOME/first.json"
${prefix}_CREDS_TWO="$HOME/second.json"
${prefix}_WORK="$HOME/work"
${prefix}_CFG="$HOME/claude"
${prefix}_CHANNEL=C0TEST001
SCENARIO_PORT=12345
step=fixture
write_config() { jq -c .; }
t19_mark() { MARK_TIME=0; }
t19_apply_config() { shift 4; t19_config true "$@"; }
t19_config true ${prefix}
${prefix === 'J' ? 't19_config true' : ''}
${leg.slice(editStart, leg.indexOf('\n', apply))}`, ['jq'])
      .split('\n').map(line => JSON.parse(line) as PersonaConfigInput)
    expect(configs).toHaveLength(prefix === 'J' ? 3 : 2)
    let authority = makeSharedAuthority(home, configs[0]!)
    const original = authority.config().personas[0]!
    const oldLife = authority.incarnation(original.key)
    expect(original.channels).toEqual([{ id: 'C0TEST001', delivery: 'all' }])
    expect(original.dm.enabled).toBe(false)
    if (prefix === 'J') {
      expect(authority.applyReviewed(configBytes(configs[1]), authority.revision).kind).toBe('applied')
      authority = createSharedChannelAuthority(authority.path, readSharedState(home)!)
      expect(authority.config().personas).toEqual([])
    }
    const edited = configs.at(-1)!
    const copied = structuredClone(edited)
    copied.personas[0]!.channels = structuredClone(configs[0]!.personas[0]!.channels)
    expect(authority.previewReviewed(configBytes(copied)).personas[0]!.channels).toEqual([])
    const bytes = configBytes(edited)
    const preview = authority.previewReviewed(bytes).personas[0]!
    expect(preview.channels).toEqual([{ id: 'C0TEST001', delivery: 'mentions' }])
    expect(preview.dm.enabled).toBe(false)
    expect(preview.permission_prompts).toBe(original.permission_prompts)
    expect(preview.working_directory).toBe(original.working_directory)
    expect(preview.credentials_file).toBe(join(home, prefix === 'J' ? 'first.json' : 'second.json'))
    expect(authority.applyReviewed(bytes, authority.revision).kind).toBe('applied')
    expect(authority.incarnation(original.key)).not.toBe(oldLife)
    expect(authority.config().personas).toEqual([preview])
    expect(authority.sourceBytes()).toEqual(bytes)
    assertNoLeak(authority.snapshot())
  })
  // Execute only the extracted snapshot helper against inert store JSON. Never
  // source the integration harness or start AD/tmux on the development host.
  const refusalRow = {
    instance_id: 'fixture-row', agent: 'claude', state: 'waiting', settled_state: 'waiting',
    session_id: 'shared-session', jsonl_path: '/fixture/shared.jsonl', row_version: 7,
    life_number: 2, started_at: '2026-12-17T00:00:00Z', ended_at: null,
    launch_started_at: null, pid: 123, proc_starttime: '456', launch_token: '0123456789abcdef',
    tmux_session_name: 'fixture-session', tmux_socket: '/fixture/tmux', tmux_server_pid: 101,
    tmux_server_started: 1000, tmux_server_starttime: '111', pane_id: '%1', pane_pid: 122,
    pane_starttime: '455', launch_owner_pid: null, launch_owner_starttime: null, launch_owner_pidns: null,
  }
  const refusalSource = () => readFileSync(join(import.meta.dir, 'integration/test-19-fmk-reuse.sh'), 'utf8')
  const compareRefusalRows = (before: unknown, after: unknown): string => {
    writeFileSync(join(home, 'before.json'), JSON.stringify(before))
    writeFileSync(join(home, 'after.json'), JSON.stringify(after))
    return shell(`${helper('t19_refusal_row_snapshot', refusalSource())}
ad_store_row() { cat "$HOME/$1.json"; }
fail() { exit 1; }
before="$(t19_refusal_row_snapshot before)" || exit 1
after="$(t19_refusal_row_snapshot after)" || exit 1
[[ "$before" == "$after" ]]
printf '%s' "$?"`, ['jq', 'cat'])
  }
  test.each(['ended', 'waiting'])('test-19 refusal snapshot tolerates asynchronous bookkeeping on %s rows', state => {
    const before = [{ ...refusalRow, state, settled_state: state, process_evidence: null,
      liveness_unverified_since: null, observation_checked_at: 1000 }]
    const after = [{ ...before[0], process_evidence: '{"confirmed_at":2000}',
      liveness_unverified_since: '2026-12-17T00:00:02Z', observation_checked_at: 2000,
      future_bookkeeping_column: 'new observation' }]
    expect(compareRefusalRows(before, before)).toBe('0')
    expect(compareRefusalRows(before, after)).toBe('0')
  })
  test.each(Object.keys(refusalRow))('test-19 refusal snapshot catches a changed %s', field => {
    const before = [refusalRow]
    const previous = (refusalRow as Record<string, unknown>)[field]
    const changed = typeof previous === 'number' ? previous + 1 : previous === null ? 'new-value' : `${previous}-changed`
    expect(compareRefusalRows(before, [{ ...refusalRow, [field]: changed }])).toBe('1')
  })
  test.each([
    ['absent', []], ['duplicate', [refusalRow, refusalRow]],
    ['incomplete', [{ ...refusalRow, row_version: undefined }]],
  ] as const)(
    'test-19 refusal snapshot fails closed on an %s store row', (_label, rows) => {
      writeFileSync(join(home, 'row.json'), JSON.stringify(rows))
      const output = shell(`${helper('t19_refusal_row_snapshot', refusalSource())}
ad_store_row() { cat "$HOME/row.json"; }
fail() { exit 1; }
(t19_refusal_row_snapshot fixture) >/dev/null 2>&1
printf '%s' "$?"`, ['jq', 'cat'])
      expect(output).toBe('1')
    },
  )
  test('test-19 uses refusal snapshots for both the target and holder comparisons', () => {
    const leg = helper('t19_session_in_use', refusalSource())
    for (const statement of [
      'before="$(t19_refusal_row_snapshot "${R_ID}")"',
      'holder_before="$(t19_refusal_row_snapshot "${S_ID}")"',
      'after="$(t19_refusal_row_snapshot "${R_ID}")"',
      '[[ "${after}" == "${before}" ]]',
      '[[ "$(t19_refusal_row_snapshot "${S_ID}")" == "${holder_before}" ]]',
    ]) expect(leg).toContain(statement)
    expect(leg).not.toContain('$(ad_store_row ')
  })
  test.each([
    ['valid', { session_id: 'new', prior_sessions: [{ session_id: 'old', jsonl_path: '/archived' }] }, true],
    ['resumed old', { session_id: 'old', prior_sessions: [{ session_id: 'old' }] }, false],
    ['lost archive', { session_id: 'new', prior_sessions: [] }, false],
    ['duplicate archive', { session_id: 'new', prior_sessions: [{ session_id: 'old' }, { session_id: 'old' }] }, false],
    ['wrong archive', { session_id: 'new', prior_sessions: [{ session_id: 'other' }] }, false],
    ['no current', { session_id: null, prior_sessions: [{ session_id: 'old' }] }, false],
  ] as const)('same-agent fresh reuse %s preserves archive without resuming it', (_label, row, accepted) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-19-fmk-reuse.sh'), 'utf8')
    writeFileSync(join(home, 'row.json'), JSON.stringify(row))
    const output = shell(`${helper('t19_check_reuse_history', source)}
AD_OUT="$HOME/row.json"
TEST_NAME=inert
fail() { exit 1; }
(t19_check_reuse_history fixture old) 2>/dev/null
printf '%s' "$?"`, ['jq', 'sed'])
    expect(output).toBe(accepted ? '0' : '1')
  })
  test.each([299999, 300000, 300001])('abandoned-session age %s respects the real B boundary', (age) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-16-fmk-conflict.sh'), 'utf8')
    const output = shell(`${helper('s19_abandoned_session_ready', source)}
AD_STARTING_MS=300000
now_ms() { printf '%s' '${1000000 + age}'; }
s19_abandoned_session_ready 1000
printf '%s' "$?"`)
    expect(output).toBe(age < 300000 ? '1' : '0')
  })
  test('abandoned launch remains unavailable before B; native conflict after B uses own-id handling', () => {
    const description = 'instance p: this id\'s own abandoned launch: session "slack_bot_p" ($4); nothing was done'
    expect(classifyAdError(agentDirectorClient.errorFromEnvelope('spawn', 'ErrTmuxUnresponsive', description)).errorClass).toBe(AD_ERROR_CLASS_UNAVAILABLE)
    const conflict = agentDirectorClient.errorFromEnvelope('spawn', 'ErrTmuxSessionConflict', description)
    expect(classifyAdError(conflict).errorClass).toBe(AD_ERROR_CLASS_CONFLICT)
    expect(recogniseConflictCase(conflict.errDescription)).toBe(LATCH_CASE_OWN_ID)
  })
  test.each([
    ['own-id probe', 'read-pane', 'read-pane', '--n-lines 1', true],
    ['wrong own-id reuse', 'read-pane', 'spawn', '--reuse-finished', false],
    ['wrong probe width', 'read-pane', 'read-pane', '--n-lines 2', false],
    ['direct reuse control', 'reuse-spawn', 'spawn', '--reuse-finished', true],
    ['incomplete probe', 'read-pane', '', '', true],
  ])('latched round %s has the specified status/call shape', (_label, call, verb, args, accepted) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-16-fmk-conflict.sh'), 'utf8')
    const output = shell(`${helper('round_call_is', source)}
${helper('latch_rounds', source)}
CALL_PROBE=read-pane
CALL_RESUME=resume
CALL_PLAIN_SPAWN=plain-spawn
CALL_REUSE_SPAWN=reuse-spawn
us_of() { printf '%s' "$1"; }
ad_cscb_calls() {
  printf '1\\t100\\t9\\tstatus\\trow\\t--instance-id row\\n'
  ${verb ? `printf '2\\t110\\t9\\t${verb}\\trow\\t${args}\\n'` : ':'}
}
fail() { printf 'REFUSED'; exit 1; }
(latch_rounds fixture row '${call}' 0) 2>/dev/null
printf '\\nRESULT=%s' "$?"`, ['sed'])
    expect(output).toBe(accepted ? `${verb ? '1 100 2 110' : '1 100 - -'}\n\nRESULT=0` : 'REFUSED\nRESULT=1')
    if (call === 'read-pane') {
      expect(source).toMatch(/declare -A S19_CALL=[\s\S]*?\[\$\{PEND_KEY\}\]="\$\{CALL_PROBE\}"/)
    }
  })
  test.each([
    ['retained history', 'rotated', null, true],
    ['never written without history', 'never_written', null, false],
    ['recorded current transcript', 'present', '/current.jsonl', false],
  ] as const)('unmessaged reuse %s checks the real transcript status', (_label, status, path, accepted) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-19-fmk-reuse.sh'), 'utf8')
    writeFileSync(join(home, 'row.json'), JSON.stringify({ session_id: 'new', prior_sessions: [{ session_id: 'old' }], transcript_status: status, jsonl_path: path }))
    const output = shell(`${helper('t19_check_reuse_history', source)}
${helper('t19_check_unmessaged_reuse', source)}
AD_OUT="$HOME/row.json"
fail() { exit 1; }
(t19_check_unmessaged_reuse fixture old) 2>/dev/null
printf '%s' "$?"`, ['jq', 'sed'])
    expect(output).toBe(accepted ? '0' : '1')
    const step6 = source.slice(source.indexOf('    # 6. The harness'), source.indexOf('# Scenario 12: helpers', source.indexOf('    # 6. The harness')))
    expect(step6).toContain('--arg n "${JSONL_MISSING}"')
    expect(step6).not.toContain('${NEVER_WRITTEN}')
  })
  test.each(['native recovery', 'omitted sweep'])('own-id clear matcher %s preserves the full round call chain', (mode) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-16-fmk-conflict.sh'), 'utf8')
    const printed = (call: string, answer: string) => latchRecheckRoundLine('"pendleft" (key=pendleft)', LATCH_CASE_OWN_ID, 'step-2', call, answer)
    const chain = 'read-pane+find-missing+reuse-spawn'
    writeFileSync(join(home, 'native-template'), printed(chain, 'ANSWER') + '\n')
    writeFileSync(join(home, 'old-template'), printed('read-pane+reuse-spawn', 'ANSWER') + '\n')
    writeFileSync(join(home, 'actual-line'), printed(mode === 'native recovery' ? chain : 'read-pane+reuse-spawn', 'probe-cleared (gone); cleared (spawned)') + '\n')
    const output = shell(`${helper('s19_clear', source)}
PEND_KEY=p
CALL_PROBE=read-pane
CALL_REUSE_SPAWN=reuse-spawn
INTERVAL_S=120
SETTLE_S=30
declare -A PERSONA_ID=([p]=row) PERSONA_NAME=([p]=pendleft) S19_SESSION=([p]=slack_bot_p)
declare -A S19_CASE=([p]=own-id) S19_STEP=([p]=step-2)
declare -A S19_ROUND_HEAD=([p]=unused) S19_ROUND_BASE=([p]=0) S19_ROUNDS=([p]=1)
fail() { printf REFUSED; exit 1; }
fmk_text() {
  local line
  case "$5" in
    read-pane+find-missing+reuse-spawn) IFS= read -r line < "$HOME/native-template";;
    read-pane+reuse-spawn) IFS= read -r line < "$HOME/old-template";;
    *) fail;;
  esac
  printf '%s' "$line"
}
wait_for_count() {
  local actual
  IFS= read -r actual < "$HOME/actual-line"
  [[ "$actual" == *"$1"* && "$2" == 1 && "$3" == 180 ]] || fail
  printf MATCH; exit 0
}
(s19_clear p fixture)
printf '\\nRESULT=%s' "$?"`)
    expect(output).toBe(mode === 'native recovery' ? 'MATCH\nRESULT=0' : 'REFUSED\nRESULT=1')
  })
  test('released AD gone-session capture error is GONE and clears an own-id probe', () => {
    const err = agentDirectorClient.errorFromEnvelope('read-pane', 'ErrTmuxCaptureFailed', 'tmux: capture-pane failed: instance fix7-probe: the row\'s session is not there: no tmux session of this launch was found (recorded name "cscb-fix7-probe"); nothing was read')
    const failure = paneReadFailureOf(err)
    expect(failure.kind).toBe(PANE_READ_GONE)
    expect(decideLatchRecheckProbe(LATCH_CASE_OWN_ID, { kind: PANE_READ_GONE })).toBe(RECHECK_VERDICT_CLEARED)
  })
  test.each(['native', 'legacy unknown', 'wrong classification', 'counted', 'wrong description'])('forced unusable-name reuse %s checks the native error and refusal behavior', (mode) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-27-fmk-unusable-name.sh'), 'utf8')
    const body = helper('step_forced_reuse', source)
    const start = body.indexOf('    for want in ')
    const end = body.indexOf("    # The driver's record entry", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const description = 'instance cscb_unusable: tmux session "slack_bot_unusable.x": the recorded tmux session name contains a character tmux stores differently (\'.\'); no tmux call was made'
    const err = agentDirectorClient.errorFromEnvelope('spawn', 'ErrInternal', mode === 'wrong description' ? 'unrelated internal failure' : description)
    expect(err).toBeInstanceOf(agentDirectorClient.ErrInternal)
    const classification = classifyAdError(err)
    expect(classification.errorClass).toBe(mode === 'wrong description' ? AD_ERROR_CLASS_UNCLASSIFIED : AD_ERROR_CLASS_UNUSABLE_NAME)
    const line = `DRIVER: FORCED reuse-spawn called=true action=latched counted=${mode === 'counted'} latched=true error=${mode === 'legacy unknown' ? 'ErrUnknownErrorName' : err.errName} class=${mode === 'wrong classification' ? 'UNCLASSIFIED' : classification.errorClass}${mode === 'legacy unknown' ? ' unknown_name=ErrInternal' : ''} description=${JSON.stringify(err.errDescription)} result={}`
    writeFileSync(join(home, 'outcome'), line + '\n')
    const output = shell(`
IFS= read -r line < "$HOME/outcome"
CLASS_UNUSABLE=UNUSABLE_NAME
UNUSABLE_PHRASE='the recorded tmux session name'
U_UNUSABLE=slack_bot_unusable.x
step=fixture
fail() { printf REFUSED; exit 1; }
(${body.slice(start, end)})
printf '\\nRESULT=%s' "$?"`, ['jq'])
    expect(output).toBe(mode === 'native' ? 'RESULT=0' : 'REFUSED\nRESULT=1')
  })
  test.each(['0.13', '0.14.0', '0.15.0'].flatMap((layout) => [true, false].map((linked) => [layout, linked] as const)))('scratch layout %s with AD link=%s seeds only historical directories', (layout, linked) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-30-state-dir-upgrade.sh'), 'utf8')
    const output = shell(`${['enter_layout', 'seed_layout', 'seed_into'].map((name) => helper(name, source)).join('\n')}
SCENARIO_ROOT="$HOME"
REAL_HOME="$HOME/container"
SEED="$HOME/seed"
CREDENTIALS_NAME=credentials-alpha.json
mkdir -p "$REAL_HOME" "$SEED/prompts"
${linked ? 'mkdir -p "$REAL_HOME/.config/agent-director"' : ':'}
for name in config.json credentials-alpha.json crontab server.log server.pid; do printf fixture > "$SEED/$name"; done
printf prompt > "$SEED/prompts/daily.md"
fail() { printf 'REFUSED: %s' "$*"; exit 1; }
enter_layout '${layout}'
[[ ! -e "$N" && ! -L "$N" ]] || exit 7
seed_layout '${layout}'
[[ ! -e "$N" && ! -L "$N" ]] || exit 8
printf seeded`, ['mkdir', 'ln', 'cp'])
    expect(output).toBe('seeded')
    const scratchHome = join(home, `home-${layout}`)
    const old = join(scratchHome, '.claude/channels/slack')
    const xdg = join(scratchHome, '.config/cscb')
    expect(existsSync(join(scratchHome, '.config/claude-slack-channel-bots'))).toBe(false)
    const ad = join(scratchHome, '.config/agent-director')
    expect(existsSync(ad)).toBe(linked)
    if (linked) expect(readlinkSync(ad)).toBe(join(home, 'container/.config/agent-director'))
    const allFiles = ['config.json', 'credentials-alpha.json', 'crontab', 'prompts', 'server.log', 'server.pid'].sort()
    expect(readdirSync(old).sort()).toEqual(allFiles)
    if (layout === '0.13') {
      expect(existsSync(xdg)).toBe(false)
      expect(lstatSync(old).isDirectory()).toBe(true)
      expect(lstatSync(join(old, 'crontab')).isFile()).toBe(true)
    } else if (layout === '0.14.0') {
      expect(readdirSync(xdg).sort()).toEqual(['crontab', 'prompts'])
      expect(readlinkSync(join(old, 'crontab'))).toBe(join(xdg, 'crontab'))
      expect(readlinkSync(join(old, 'prompts'))).toBe(join(xdg, 'prompts'))
    } else {
      expect(readdirSync(xdg).sort()).toEqual(allFiles)
      expect(readlinkSync(old)).toBe(xdg)
    }
  })
  test('scratch AD parent creation failure is reported before attempting the link', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-30-state-dir-upgrade.sh'), 'utf8')
    const output = shell(`${helper('enter_layout', source)}
SCENARIO_ROOT="$HOME"
REAL_HOME="$HOME/container"
mkdir -p "$REAL_HOME/.config/agent-director" "$SCENARIO_ROOT/home-0.13"
printf blocked > "$SCENARIO_ROOT/home-0.13/.config"
fail() { printf 'REFUSED: %s' "$*"; exit 1; }
(enter_layout 0.13) 2>/dev/null
printf '\\nRESULT=%s' "$?"`, ['mkdir', 'ln'])
    expect(output).toBe(`REFUSED: setup: could not create ${home}/home-0.13/.config\nRESULT=1`)
  })
  test.each(['target', 'target-partial', 'other', 'empty'])('rebuilt A must exercise its targeted kill fault: %s log', (mode) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-14-fmk-kill-fails.sh'), 'utf8')
    const call = mode === 'empty' ? '' : `call\t100\t1\t2\t3\tkill-session -t =${mode.startsWith('target') ? 'ua' : 'unrelated'}${mode === 'target-partial' ? '' : '\n'}`
    writeFileSync(join(home, 'tmux.log'), call)
    const output = shell(`${helper('_scenario_complete_log')}
${helper('t14_note_kills_at', source)}
SCENARIO_TMUX_SHIM_LOG="$HOME/tmux.log"
MARK_TIME=90
TEST_NAME=inert
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
(t14_note_kills_at fault ua)
printf 'RESULT=%s' "$?"`, ['awk'])
    expect(output).toContain(mode === 'target' ? 'RESULT=0' : 'RESULT=1')
    if (mode !== 'target') expect(output).toContain('the fail-kill fault was not exercised')
  })
  test('released fixture rebuilding explicitly reuses migrated terminal rows', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-14-fmk-kill-fails.sh'), 'utf8')
    const start = source.indexOf('for fixture in A B P Q; do')
    const end = source.indexOf("\n# P's intentionally injected", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const loop = source.slice(start, end)
    const run = (body: string): string => shell(`
UA_ID=a; UB_ID=b; P_ID=p; Q_ID=q
UA_SESSION=a; UB_SESSION=b; P_SESSION=p; Q_SESSION=q
UA_WORK="$HOME"; UB_WORK="$HOME"; P_ROW_WORK="$HOME"; Q_WORK="$HOME"
UA_CHANNEL=C_A; UB_CHANNEL=C_B; SVC_LABEL=service=cscb; PERSONA_LABEL=persona; P_KEY=p; Q_KEY=q
AD_ERR="$HOME/err"
printf ErrSpawnExists > "$AD_ERR"
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
ad_capture() {
  AD_RC=1
  for arg in "$@"; do [[ "$arg" != --reuse-finished ]] || AD_RC=0; done
  if (( AD_RC == 0 )); then printf 'REUSED\\n'; fi
}
(${body})
printf 'RESULT=%s' "$?"`, ['head'])
    expect(run(loop).match(/REUSED/g)).toHaveLength(4)
    expect(run(loop.replace('--reuse-finished', ''))).toContain('RESULT=1')
    const reinstall = helper('leg_reinstall', selfCheck)
    expect(reinstall).toContain('--no-pre-trust --reuse-finished --label "t0=edited"')
  })
  test('test-20 passing prerelease meets native and all CSCB floors', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-20-fmk-old-binary.sh'), 'utf8')
    const assignment = source.match(/^IFS=\. read -r floor_major floor_minor floor_patch[^\n]*\nPASSING_VERSION=[^\n]*/m)
    expect(assignment).not.toBeNull()
    const passing = shell(`CODEX_FLOOR='${CODEX_BOTS_FLOOR_VERSION}'\n${assignment![0]}\nprintf '%s' "$PASSING_VERSION"`)
    expect(compareAdVersions(`${PHASE1_FLOOR_VERSION}-rc.1`, CLIENT_MIN_VERSION)).toBe(-1)
    expect(compareAdVersions(passing, CLIENT_MIN_VERSION)).toBe(1)
    expect(meetsPhase1Floor(passing)).toBe(true)
    expect(meetsAgentDeliveryFloor(passing)).toBe(true)
    expect(meetsCodexBotsFloor(passing)).toBe(true)
    for (const leg of ['8a', '8c', '8e']) {
      expect(source).toMatch(new RegExp(`expect_one_floor_entry "${leg}"[^\n]*"\\$\\{TOO_OLD_LABEL\\}"`))
    }
    for (const site of ['startup', 'runtime']) expect(source).toContain(`buildBelowCodexBotsFloorMessage \"\${DELIVERY_FLOOR}\" \"\${AD_BIN_PATH}\" ${site}`)
    expect(source).toContain("expect_counts_unchanged 'Codex Bots runtime: after downgrade' touch_codex")
    expect(source).toContain("t20_no_new_workers || fail 'Codex Bots floor refusal created a worker'")
    expect(source).toContain('buildBelowPhase1FloorMessage "${DEV_SENTINEL}"')
  })
  test.each([
    ['unchanged', undefined], ['row-version', 'row changed'], ['row-pid', 'row changed'],
    ['worker-gone', 'worker disappeared'], ['session-gone', 'session disappeared'],
    ['touch', 'more resume call(s)'], ['invalid-baseline', 'baseline is not a reported-in versioned row'],
  ] as const)('test-20 Codex runtime compares its recovered worker, retaining refusal guards: %s', (mode, failure) => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-20-fmk-old-binary.sh'), 'utf8')
    const start = source.indexOf('leg codex-runtime\n')
    const end = source.indexOf('\n# ---------------------------------------------------------------------------\n# 8d:', start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    const touchVerbs = source.match(/^TOUCH_VERBS=\([^\n]+\)$/m)?.[0]
    expect(touchVerbs).toBeDefined()
    // Execute the actual leg and row/count readers with inert process/session
    // observations. A restart replaces the old worker before the downgrade.
    const output = shell(`
mode='${mode}'
P_NAME=p; P_ID=p; P_SESSION=old-session; P_PID0=101
P_ROW0='{"state":"waiting","row_version":7,"pid":101}'
GATE_WAIT_S=1; REPORT_WAIT_S=1; RECHECK_WAIT_S=1; SERVER_PID=999
TEXTS=unused; DELIVERY_FLOOR=unused; AD_BIN_PATH=unused; CODEX_FLOOR_LABEL=unused; RECHECK_SHUTDOWN_LINE=shutdown
AD_OUT="$HOME/row.json"; TRACE="$HOME/order"; : > "$TRACE"
${touchVerbs}
recovered=0; downgraded=0
trace() { printf '%s\\n' "$1" >> "$TRACE"; }
fail() { printf 'REFUSED: %s\\n' "$*"; exit 1; }
leg() { :; }
completion_match() { printf complete; }
count_log() { printf 0; }
session_barrier_mark() { [[ "$*" == '--position p' ]] || exit 9; trace mark; }
start_server() { trace start; recovered=1; }
wait_server_probe() { :; }
settle_probe() { :; }
wait_for_count() { [[ "$1 $2" == 'complete 1' ]] || exit 9; trace recovered; }
session_barrier_wait() { trace connected; }
wait_until() { shift 2; "$@"; }
row_state_is() { [[ "$recovered" == 1 && "$*" == 'p waiting' ]] || exit 9; trace waiting; }
ad_capture() { AD_RC=0; printf '%s' '{"tmux_session_name":"new-session"}' > "$AD_OUT"; }
ad_store_row() {
  local version=8 pid=202
  [[ "$mode" != invalid-baseline ]] || version=null
  [[ "$downgraded:$mode" != 1:row-version ]] || version=9
  [[ "$downgraded:$mode" != 1:row-pid ]] || pid=303
  printf '[{"state":"waiting","row_version":%s,"pid":%s}]' "$version" "$pid"
}
pid_alive() { [[ "$1" == 202 && "$downgraded:$mode" != 1:worker-gone ]]; }
has_session() { [[ "$1" == new-session && "$downgraded:$mode" != 1:session-gone ]]; }
cscb_ad_count() {
  if [[ "$downgraded:$mode:$1" == 1:touch:resume ]]; then printf 4; else printf 3; fi
}
${helper('row_snapshot', source)}
${helper('cscb_counts', source)}
${helper('expect_counts_unchanged', source)}
bun() { printf 'synthetic message'; }
floor_entries_any() { printf 0; }; floor_entries() { printf 0; }
install_ad_stand_in() { trace downgrade; downgraded=1; }
_scenario_pid_gone() { :; }; _scenario_cscb_after() { :; }
expect_one_floor_entry() { :; }; expect_count() { :; }; swap_ad_binary() { :; }
(
${source.slice(start, end)}
)
printf 'RESULT=%s\\n' "$?"
cat "$TRACE"`, ['jq', 'cat'])
    expect(output).toContain(failure ? 'RESULT=1' : 'RESULT=0')
    if (failure) expect(output).toContain(failure)
    expect(output).toContain('mark\nstart\nrecovered\nconnected\nwaiting')
    expect(output.endsWith('downgrade')).toBe(mode !== 'invalid-baseline')
  })
  test.each(['startup', 'runtime'] as const)('test-20 native %s message printer uses the real builder and client minimum', async (finder) => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
    const declarations = source.slice(source.indexOf('const clientMinimumVersion: Entry'), source.indexOf('/** `formatPersonaNotice'))
    const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const functions: Record<string, unknown> = {
      readClientMinVersion: () => CLIENT_MIN_VERSION,
      buildSystemInstallTooOldMessage,
      renderInstallSkillInstructions,
    }
    const printer = new Function('packageFunction', 'packageString', 'expectArguments', 'usageFail', 'builtString', 'FOUND_BY_EXPORTS', `${compiled}\nreturn systemInstallTooOldMessage;`)(
      async (_context: unknown, _file: string, name: string) => {
        expect(functions[name]).toBeTypeOf('function')
        return functions[name]
      },
      async (_context: unknown, _file: string, name: string) => name === 'FOUND_BY_STARTUP_CHECK' ? FOUND_BY_STARTUP_CHECK : FOUND_BY_RUNTIME_RECHECK,
      (_entry: string, args: string[], expected: string[]) => expect(args).toHaveLength(expected.length),
      (message: string) => { throw new Error(message) },
      (_entry: string, value: unknown) => { expect(value).toBeTypeOf('string'); return value },
      { startup: 'FOUND_BY_STARTUP_CHECK', runtime: 'FOUND_BY_RUNTIME_RECHECK' },
    ) as { print: (args: string[], context: object) => Promise<string> }
    const foundBy = finder === 'startup' ? FOUND_BY_STARTUP_CHECK : FOUND_BY_RUNTIME_RECHECK
    const expected = buildSystemInstallTooOldMessage({ foundVersion: '0.10.0', binaryPath: '/fixture/bin/agent-director', requiredVersion: CLIENT_MIN_VERSION }, foundBy)
      + (finder === 'startup' ? renderInstallSkillInstructions() : '')
    expect(await printer.print(['0.10.0', '/fixture/bin/agent-director', finder], {})).toBe(expected.replace(/\r?\n/g, ' ').replace(/\r/g, ' '))
  })
  test('swapping a below-floor binary never changes the installed stage contract', () => {
    expect(helper('swap_ad_binary')).not.toContain('_scenario_ad_contract')
    const install = helper('install_ad_release')
    expect(install.indexOf('_scenario_ad_contract release')).toBeGreaterThan(install.indexOf('if [[ "${rc}" -ne 0 ]]'))
    expect(install.indexOf('_scenario_ad_contract release')).toBeLessThan(install.indexOf('reshim_ad'))
  })
  test('legacy seeder verifies version and schema before spawn; a rename regression is detected', () => {
    const guard = helper('_scenario_require_010')
    expect(guard).toContain('"${ver}" == "${SCENARIO_AD_010_VERSION}"')
    expect(guard).toContain("WHERE name = 'claude_instance_id'")
    const seed = helper('seed_010_row')
    expect(seed.indexOf('_scenario_require_010')).toBeLessThan(seed.indexOf('ad_capture spawn'))
    expect(seed).toContain('spawn --cwd "${dir}" --claude-instance-id "${id}"')
    const renamed = seed.replace('--claude-instance-id', '--instance-id').replace('spawn --cwd', 'spawn --agent claude --cwd')
    expect(renamed).not.toContain('spawn --cwd "${dir}" --claude-instance-id "${id}"')
  })
})

/** Old tokens are permitted only inside specific old-release/mixed-log helper
 * bodies, with a deliberate legacy comment and the expected number of lines.
 * Neither a whole file nor the integration tree gets an exemption. */
const LEGACY_HELPER_CONTRACTS: Record<string, Record<string, number>> = {
  'lib/scenario.sh': { _scenario_ad_contract: 5, _scenario_require_010: 2, _scenario_row_left_pending: 1, seed_010_row: 2, _scenario_ad_id: 2, ad_trail_events: 1 },
  'fixtures/stub-claude.sh': { read_grace: 1, refire_tick: 1 },
  'test-0-fmk-harness-self-check.sh': { leg_guard_refusals: 4 },
}
const LEGACY_TOKEN = /claude_instance_id|claude-instance-id|claude_session_id|claude_args|AGENT_DIRECTOR_CLAUDE_INSTANCE_ID|\.agent-director(?:\/|["'])/
function legacyIntegrationFindings(file: string, source: string): string[] {
  const allowed = LEGACY_HELPER_CONTRACTS[file] ?? {}
  const permitted = new Set<number>()
  const problems: string[] = []
  for (const [name, count] of Object.entries(allowed)) {
    const re = new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm')
    const match = re.exec(source)
    if (!match) { problems.push(`${file}: missing legacy helper ${name}`); continue }
    const start = source.slice(0, match.index).split('\n').length - 1
    const comment = source.slice(Math.max(0, source.lastIndexOf('\n}', match.index) + 2), match.index) + match[0]
    if (!/Deliberate pre-0\.12/.test(comment)) problems.push(`${file}: ${name} lacks its deliberate legacy comment`)
    const hits = match[0].split('\n').flatMap((line, offset) => !/^\s*#/.test(line) && LEGACY_TOKEN.test(line) ? [start + offset] : [])
    if (hits.length !== count) problems.push(`${file}: ${name} has ${hits.length} legacy lines, expected ${count}`)
    for (const line of hits) permitted.add(line)
  }
  source.split('\n').forEach((line, index) => {
    if (!/^\s*#/.test(line) && LEGACY_TOKEN.test(line) && !permitted.has(index)) problems.push(`${file}:${index + 1}: legacy token outside an old-release contract`)
  })
  return problems
}
describe('old-name audit exempts only deliberate old-release contracts', () => {
  const base = join(import.meta.dir, 'integration')
  const files = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)])
  test('the integration tree has no old token outside its documented helper contracts', () => {
    expect(files(base).flatMap((file) => legacyIntegrationFindings(file.slice(base.length + 1), readFileSync(file, 'utf8')))).toEqual([])
  })
  test.each(['other.sh', 'lib/other.sh', 'fixtures/driver.ts', 'test-13-fmk-switch-over.sh'])('an old call in %s has no exemption', (file) => {
    expect(legacyIntegrationFindings(file, 'ad spawn --claude-instance-id x')).toHaveLength(1)
  })
  test('an extra legacy call inside a sanctioned helper is refused', () => {
    const source = readFileSync(join(base, 'lib/scenario.sh'), 'utf8')
    const planted = source.replace('seed_010_row() {', 'seed_010_row() {\n    ad get --claude-instance-id planted')
    expect(legacyIntegrationFindings('lib/scenario.sh', planted)).toContain('lib/scenario.sh: seed_010_row has 3 legacy lines, expected 2')
  })
  test('an extra old config read inside the worker grace helper is refused', () => {
    const source = readFileSync(join(base, 'fixtures/stub-claude.sh'), 'utf8')
    const planted = source.replace('read_grace() {', 'read_grace() {\n    cat "$HOME/.agent-director/config.toml"')
    expect(legacyIntegrationFindings('fixtures/stub-claude.sh', planted)).toContain('fixtures/stub-claude.sh: read_grace has 2 legacy lines, expected 1')
    const outside = `${source}\ncat "$HOME/.agent-director/config.toml"\n`
    expect(legacyIntegrationFindings('fixtures/stub-claude.sh', outside)).toEqual([`fixtures/stub-claude.sh:${source.split('\n').length + 1}: legacy token outside an old-release contract`])
  })
})

describe('test-17 loses only a successful, targeted AD launch response', () => {
  const fixtureDir = join(import.meta.dir, 'integration/fixtures')
  const shim = readFileSync(join(fixtureDir, 'agent-director-shim.sh'), 'utf8')
  const scenario = readFileSync(join(import.meta.dir, 'integration/test-17-fmk-launch-pending.sh'), 'utf8')
  const declaration = (name: string) => scenario.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]
  const leg = declaration('leg_launch_timeouts')
  const selectionStart = leg.indexOf('    # Step 3:')
  const selection = leg.slice(selectionStart, leg.indexOf('    log0=', selectionStart))
  // Execute the complete shim against an inert binary replacement. No AD,
  // tmux, native agent or scenario is run.
  const envelope = readFileSync(join(fixtureDir, 'agent-director-unresponsive.json'), 'utf8')
  let root: string, real: string, log: string, faults: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pending-launch-response-'))
    real = join(root, 'agent-director.real'); log = join(root, 'agent-director-shim.log'); faults = join(root, 'agent-director-shim.faults')
    writeFileSync(join(root, 'inert-shim'), shim, { mode: 0o755 })
    writeFileSync(join(root, 'agent-director-unresponsive.json'), envelope)
    writeFileSync(`${real}.status`, '0\n')
    writeFileSync(real, '#!/bin/bash\nprintf "%s\\n" "$*" >> "$0.calls"\nprintf "real-stdout\\n"\nprintf "real-stderr\\n" >&2\nread -r rc < "$0.status"\nexit "$rc"\n', { mode: 0o755 })
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })
  function configure(useSlowCreate = false) {
    const script = [
      'set -euo pipefail', 'SCENARIO_AD_SHIM_LOG="$1"', 'LT_ROLES=(spawn reuse resume)',
      'declare -A LT_ID=([spawn]=fixture_spawn [reuse]=fixture_reuse [resume]=fixture_resume)',
      'require_ci_image() { :; }', 'require_scenario_home() { :; }', 'fail() { exit 97; }',
      'tmux_shim_mode() { :; }', declaration('lt_launch_reply_faults'),
      useSlowCreate ? selection.replace('    lt_launch_reply_faults', '    tmux_shim_mode slow-create 15') : selection,
    ].join('\n')
    const result = spawnSync('bash', ['-c', script, 'inert-selection', log], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'flock'] }), encoding: 'utf8', timeout: 5000,
    })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(0)
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  }
  function invoke(args: string[], rc = 0) {
    writeFileSync(`${real}.status`, `${rc}\n`)
    const result = spawnSync('bash', ['-p', join(root, 'inert-shim'), ...args], {
      env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 5000,
    })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }
  function actualFaults() { return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(line => line.startsWith('fault\t')) : [] }
  function decodedReply(reply: ReturnType<typeof invoke>, verb: 'spawn' | 'resume') {
    expect(reply.status).toBe(1)
    expect(reply.stdout).toBe('')
    const parsed = JSON.parse(reply.stderr)
    return agentDirectorClient.errorFromEnvelope(verb, parsed.err_name, parsed.err_description)
  }
  function expectLaunchTimeout(reply: ReturnType<typeof invoke>, verb: 'spawn' | 'resume') {
    const error = decodedReply(reply, verb)
    expect(classifyAdError(error).errorClass).toBe(AD_ERROR_CLASS_UNAVAILABLE)
    expect(launchTimeoutFormOf(error, verb)).toBe(LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE)
    expect(error.errDescription).toContain(LAUNCH_TIMEOUT_PHRASE)
    expect(error.errDescription).not.toContain('the keys may have been delivered')
    return error
  }

  test.each([
    ['plain spawn', ['spawn', '--instance-id', 'fixture_spawn']],
    ['reuse spawn', ['spawn', '--instance-id', 'fixture_reuse', '--reuse-finished']],
    ['resume', ['resume', '--instance-id', 'fixture_resume']],
    ['client global arguments', ['--store-path', '/inert/store', 'spawn', '--instance-id', 'fixture_spawn']],
    ['equals global and instance arguments', ['--store-path=/inert/store', 'spawn', '--instance-id=fixture_spawn']],
  ])('%s executes the launch once, replaces only its successful reply, then exhausts the fault', (_name, args) => {
    configure()
    expectLaunchTimeout(invoke(args as string[]), args.includes('resume') ? 'resume' : 'spawn')
    expect(actualFaults()).toHaveLength(1)
    const words = args as string[]
    const id = words.find(word => word.startsWith('--instance-id='))?.split('=')[1]
      ?? words[words.indexOf('--instance-id') + 1]
    expect(actualFaults()[0]!.split('\t')[5]).toBe(`${words.includes('resume') ? 'resume' : 'spawn'} instance=${id} launch-reply-timeout 1`)
    expect(readFileSync(`${real}.calls`, 'utf8').trim().split('\n')).toEqual([(args as string[]).join(' ')])
    expect(invoke(args as string[])).toEqual({ status: 0, stdout: 'real-stdout\n', stderr: 'real-stderr\n' })
    expect(actualFaults()).toHaveLength(1)
    expect(readdirSync(root).filter(name => name.includes('.reply.'))).toEqual([])
  })

  test.each([
    ['reuse collision', 'spawn', 'fixture_reuse', 23],
    ['resume error', 'resume', 'fixture_resume', 24],
    ['plain launch error', 'spawn', 'fixture_spawn', 25],
  ])('%s preserves both streams and status, reserving the timeout for the next successful launch', (_name, verb, id, rc) => {
    configure()
    const args = [verb as string, '--instance-id', id as string]
    const rulesBefore = readFileSync(faults, 'utf8')
    expect(invoke(args, rc as number)).toEqual({ status: rc, stdout: 'real-stdout\n', stderr: 'real-stderr\n' })
    expect(actualFaults()).toEqual([])
    expect(readFileSync(faults, 'utf8')).toBe(rulesBefore)
    expectLaunchTimeout(invoke(args), verb as 'spawn' | 'resume')
    expect(actualFaults()).toHaveLength(1)
  })

  test.each([
    ['other persona', ['spawn', '--instance-id', 'fixture_other']],
    ['prefix-only persona', ['spawn', '--instance-id', 'fixture_spawn_extra']],
    ['target only in a label', ['spawn', '--instance-id', 'fixture_other', '--label', 'fixture_spawn']],
    ['other verb', ['get', '--instance-id', 'fixture_spawn']],
    ['wrong launch kind', ['resume', '--instance-id', 'fixture_spawn']],
    ['resume persona’s initial plain spawn', ['spawn', '--instance-id', 'fixture_resume']],
  ])('%s passes through without consuming another persona’s fault', (_name, args) => {
    configure()
    const rulesBefore = readFileSync(faults, 'utf8')
    expect(invoke(args as string[])).toEqual({ status: 0, stdout: 'real-stdout\n', stderr: 'real-stderr\n' })
    expect(actualFaults()).toEqual([])
    expect(readFileSync(faults, 'utf8')).toBe(rulesBefore)
  })

  test('the actual leg configures all three scoped launch faults and retains the report delay and fixed deadline', () => {
    configure()
    expect(readFileSync(faults, 'utf8')).toBe('spawn instance=fixture_spawn launch-reply-timeout 1\nspawn instance=fixture_reuse launch-reply-timeout 1\nresume instance=fixture_resume launch-reply-timeout 1\n')
    // Mutating the actual leg back to slow-create loses the timeout oracle.
    rmSync(faults)
    configure(true)
    expect(invoke(['spawn', '--instance-id', 'fixture_spawn'])).toEqual({ status: 0, stdout: 'real-stdout\n', stderr: 'real-stderr\n' })
    expect(scenario).toContain('LT_REPORT_WAIT_S=60')
    expect(scenario).toContain('LT_REPORT_DELAY_S=$(( ${#LT_ROLES[@]} * ((CREATE_TIMEOUT_MS + 999) / 1000) + LT_HOLD_SLACK_S ))')
    expect(leg).toContain('deadline=$(( $(_scenario_now_ms) + (LAUNCH_END_WAIT_S + LT_REPORT_WAIT_S) * 1000 ))')
  })

  test('the older unknown-typed action fails the collision pass-through control', () => {
    configure()
    writeFileSync(faults, readFileSync(faults, 'utf8').replaceAll('launch-reply-timeout', 'unknown-typed'))
    expect(invoke(['spawn', '--instance-id', 'fixture_reuse'], 23)).toEqual({ status: 1, stdout: '', stderr: envelope })
    expect(actualFaults()).toHaveLength(1)
  })

  test.each(['spawn', 'reuse', 'resume'] as const)('%s reply ends the production launch window and owns its pending row', async role => {
    configure()
    const verb = role === 'resume' ? 'resume' : 'spawn'
    const error = expectLaunchTimeout(invoke([verb, '--instance-id', `fixture_${role}`]), verb)
    const h = makeRecoveryHarness({ harnessNow: true })
    const persona = h.config.personas[0]!, key = persona.key
    const startMs = Date.parse('2026-01-01T00:00:00Z'), takesMs = 3_000
    let launched = false
    try {
      await h.clock.advanceTo(startMs)
      if (role !== 'spawn') h.script(collided(h, requireSupportedPersona(persona), {
        state: 'ended', session_id: 'saved-session',
        ...(role === 'reuse' ? { cwd: h.home } : {}),
      }))
      const timedCall = async () => {
        launched = true
        await h.clock.advance(takesMs)
        return error
      }
      h.script({
        ...(verb === 'resume' ? { resumeFn: timedCall } : { spawnFn: params => {
          if (role === 'reuse' && !params.reuse_finished) return undefined
          return timedCall()
        } }),
        getFn: () => launched ? personaRow(h, key, { state: 'pending', launch_started_at: new Date(startMs + 1).toISOString() }) : undefined,
      })
      expect(await h.launch(key)).toEqual({ key, action: 'retrying' })
      expect(launchCallWindowOf(key)).toEqual({ verb, startMs, endMs: startMs + takesMs, end: LAUNCH_CALL_END_LAUNCH_TIMEOUT })
      expect(thisLaunchRowOf(key)).toEqual({ launchStartMs: startMs + 1, window: { verb, startMs, endMs: startMs + takesMs, end: LAUNCH_CALL_END_LAUNCH_TIMEOUT } })
      expect(h.stub.calls.readPaneCalls).toEqual([])
      expect(h.stub.calls.sendKeysCalls).toEqual([])
      expect(h.stub.calls.killCalls).toEqual([])
      expect(h.stub.calls.deleteCalls).toEqual([])
      assertNoLeak(h.captured())
    } finally {
      h.cleanup()
    }
  })

  test('the old send-keys envelope fails the launch-timeout oracle on the executable shim', () => {
    configure()
    const broken = shim.replace(/            printf '\{"err_name":"ErrTmuxUnresponsive"[^\n]+/, '            /usr/bin/cat "${log%/*}/agent-director-unresponsive.json" >&2 || exit 70')
    expect(broken).not.toBe(shim)
    writeFileSync(join(root, 'inert-shim'), broken)
    const reply = invoke(['spawn', '--instance-id', 'fixture_spawn'])
    const error = decodedReply(reply, 'spawn')
    expect(classifyAdError(error).errorClass).toBe(AD_ERROR_CLASS_UNAVAILABLE)
    expect(launchTimeoutFormOf(error, 'spawn')).toBeUndefined()
    expect(() => expectLaunchTimeout(reply, 'spawn')).toThrow()
  })

  test.each(['send-keys instance=fixture_spawn', 'spawn *'])('launch timeout fault refuses an unsafe scope: %s', rule => {
    writeFileSync(faults, `${rule} launch-reply-timeout 1\n`)
    expect(invoke(['spawn', '--instance-id', 'fixture_spawn']).status).toBe(70)
    expect(existsSync(`${real}.calls`)).toBe(false)
    expect(actualFaults()).toEqual([])
  })
})

describe('integration configuration and discovery prerequisites', () => {
  const source = readFileSync(join(import.meta.dir, 'integration/test-29-invited-channels.sh'), 'utf8')
  const builder = source.slice(source.indexOf('write_persona_config() {'), source.indexOf('\n\n# --- Start'))
  const helpers = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const declaration = (text: string, name: string) => {
    const found = text.match(new RegExp(`^${name}\\(\\) \{\n[\\s\\S]*?^\}`, 'm'))
    if (!found) throw new Error(`missing declaration ${name}`)
    return found[0]
  }
  const channels = source.slice(source.indexOf('A1="$(scenario_id'), source.indexOf('ALPHA_BOT_USER='))
  const ids = Object.fromEntries([...channels.matchAll(/^(\w+)="\$\(scenario_id ([CG]) ([\w-]+)\)"/gm)]
    .map(([, name, kind, label]) => [name, kind + createHash('sha256').update(`fixture\n${label}`).digest('hex').slice(0, 20).toUpperCase()]))
  const control = [
    declaration(helpers, 'slack_stub_inventory_body'), declaration(helpers, 'slack_stub_inventory_page'),
    `_scenario_stub_control_patch() { shift; jq -cn "$@" '{label:$l,memberships:[$page[0].channels[].id]}'; }`,
    'inventory() {',
    ...source.slice(source.indexOf('slack_stub_controls "'), source.indexOf('# --- Configurations')).split('\n')
      .filter(line => line.startsWith('slack_stub_inventory_page ') || /^(ALPHA|BRAVO)_MEMBERS=\(/.test(line)),
    '}', "inventory | jq -s '{tokens:.}'",
  ].join('\n')
  function build(mode: string, body = builder, root?: string) {
    const home = root ?? mkdtempSync(join(tmpdir(), 'membership-config-contract-'))
    try {
      const state = readSharedState(home)
      writeFileSync(join(home, 'audit-personas.json'), JSON.stringify(state?.personas ?? {}))
      return spawnSync('/bin/bash', ['--noprofile', '--norc', '-uc', `
SCENARIO_TAG=fixture TEST_NAME=fixture
require_ci_image() { :; }
fail() { printf '%s' "$1" >&2; exit 1; }
${declaration(helpers, 'scenario_id')}
${channels}
ALPHA_KEY=alpha BRAVO_KEY=bravo
shared_persona_facts() { jq -c --arg key "$1" '.[$key]' "$FIXTURE_ROOT/audit-personas.json"; }
shared_channel_saved() { jq -r --arg key "$1" --arg channel "$2" '.[$key].assignments[$channel].delivery // empty' "$FIXTURE_ROOT/audit-personas.json"; }
SWITCH_KEY=channel_mode
ALPHA=alpha BRAVO=bravo ALPHA_CREDS=/tmp/alpha-creds BRAVO_CREDS=/tmp/bravo-creds
ALPHA_CREDS="\${FIXTURE_ROOT}/alpha-creds" BRAVO_CREDS="\${FIXTURE_ROOT}/bravo-creds"
ALPHA_DIR="\${FIXTURE_ROOT}/alpha-work" BRAVO_DIR="\${FIXTURE_ROOT}/bravo-work" CONTACT=U0CONTACT SCENARIO_PORT=3100 MCP_CONFIG="\${FIXTURE_ROOT}/mcp.json"
ALPHA_SUFFIX=alpha BRAVO_SUFFIX=bravo ALPHA_LABEL=alpha BRAVO_LABEL=bravo
ALPHA_BOT_USER=U0MEMBER0 ALPHA_BOT_ID=B0MEMBER0 BRAVO_BOT_USER=U0MEMBER1 BRAVO_BOT_ID=B0MEMBER1
STUB_CONTROL="\${FIXTURE_ROOT}/control.json" CONFIG="\${FIXTURE_ROOT}/config.json" LAST="\${FIXTURE_ROOT}/config.json.last-applied"
write_config() { cat; }
write_file() { cat; }
fail() { printf '%s' "$1" >&2; exit 1; }
${body}
write_persona_config '${mode}'`], { encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home, { tools: ['cat', 'jq', 'sha256sum', 'tr', 'sort'], extras: { FIXTURE_ROOT: home } }) })
    } finally { if (!root) rmSync(home, { recursive: true, force: true }) }
  }
  test.each(['strict-upgrade', 'open', 'switch-off'])('test29 %s builder executes with nounset and retains distinct intended channel values', mode => {
    const result = build(mode)
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    expect(result.status).toBe(0); expect(result.stderr).toBe('')
    const config = JSON.parse(result.stdout)
    expect(config.channel_mode).toBe(mode === 'strict-upgrade' ? undefined : mode === 'open' ? 'open' : 'strict')
    for (const persona of config.personas) {
      const channelIds = persona.channels.map((entry: { id: string }) => entry.id)
      expect(new Set(channelIds).size).toBe(channelIds.length)
      expect(channelIds.every((id: string) => /^[CG][A-Z0-9]+$/.test(id))).toBe(true)
      if (mode !== 'strict-upgrade') {
        // U1 was discovered off in phase A; both personas explicitly share it after the mode change.
        expect(persona.channels).toContainEqual({ id: ids.U1!, delivery: 'all' })
        expect(persona.channels).toContainEqual({ id: ids.F1!, delivery: 'mentions' })
      }
    }
  })
  test('regression control: the original undefined S1 aborts the actual extracted builder', () => {
    const result = build('open', builder.replaceAll('${U1}', '${S1}'))
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('S1: unbound variable')
  })
  test('test29 U0 shell oracles require both current-membership drops, no dedupe and a later eligible delivery', async () => {
    const { makeMembershipHarness, membershipPage } = await import('./test-helpers/shared-channels.ts')
    const { makeManagedRouting } = await import('./test-helpers/persona-routing-managed.ts')
    const { resetRoutingState } = await import('./test-helpers/persona-routing-harness.ts')
    const { makeAppMention, makeChannelMessage } = await import('./test-helpers/slack-stub.ts')
    const { createChannelDeliveryStore } = await import('../src/channel-delivery.ts')
    const { createPersonaEventRouter } = await import('../src/persona-event-router.ts')
    const { renderPersonaRef } = await import('../src/persona-identity.ts')
    const { formatPersonaDiagnostic, UNCLAIMED_CHANNEL, unclaimedChannelCause } = await import('../src/persona-diagnostics.ts')
    const home = mkdtempSync(join(tmpdir(), 'test29-membership-drop-'))
    resetRoutingState()
    const f = makeMembershipHarness(home, { names: ['alpha', 'bravo'] })
    const managed = makeManagedRouting(f.h, home, { membership: f.membership, getChannelDelivery: () => createChannelDeliveryStore(f.authority) })
    const routerLines: string[] = []
    f.h.onEvent = createPersonaEventRouter({ membership: f.membership, routing: managed.routing, clientFor: f.h.clientFor, getPersona: f.h.getPersona, log: line => routerLines.push(line) })
    try {
      const initial = build('strict-upgrade', builder, home), inventory = build('strict-upgrade', `${control}\nwrite_persona_config() { :; }`, home)
      expect(initial.status).toBe(0); expect(inventory.status).toBe(0)
      expect(f.authority.applyReviewed(Buffer.from(initial.stdout), f.authority.revision).kind).toBe('applied')
      for (const token of JSON.parse(inventory.stdout).tokens as Array<{ label: string; memberships: string[] }>) {
        f.h.stub(f.h.p(token.label)).script.inventory.push(membershipPage(token.memberships))
      }
      await f.start(); await f.scan(); await managed.ready
      const channel = ids.U0!, eligible = ids.A2!
      const stub = f.h.stub(f.h.p('alpha'))
      const text = `  <@${stub.identity.botUserId}> original\r\n\r\nmention  `
      const message = makeChannelMessage({ channel, text, ts: '1700000001.000001' })
      expect(f.membership.read('alpha', channel, 'strict')).toEqual({ kind: 'ineligible', reason: 'absent' })
      const authorityBefore = f.authority.snapshot()
      for (const event of [makeAppMention({ channel, text, ts: message.ts }), message]) {
        await stub.socket.deliver(event)
        expect(managed.queued('alpha')).toEqual([])
        expect(managed.queued('bravo')).toEqual([])
        expect(managed.queue.lookupSlackKey('alpha', { chat_id: channel, ts: String(message.ts) })).toBeUndefined()
      }
      expect(stub.socket.acks).toHaveLength(2)
      const drops = [...managed.logs]
      expect(drops).toHaveLength(2)
      const positive = makeChannelMessage({ channel: eligible, text, ts: '1700000001.000002' })
      await stub.socket.deliver(positive)
      expect(stub.socket.acks).toHaveLength(3)
      expect(managed.queued('alpha').map(({ accepted: { channel, key, text, via } }) => ({ channel, key, text, via }))).toEqual([
        { channel: eligible, key: { chat_id: eligible, ts: String(positive.ts) }, text, via: 'mention' },
      ])
      expect(managed.queued('bravo')).toEqual([])
      expect(managed.logs).toEqual(drops)
      expect(f.authority.snapshot()).toEqual(authorityBefore)

      // Run the scenario's own wait/count assertions over production evidence.
      // Only pure matcher declarations are extracted; no harness is sourced.
      const helpers = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
      const assertions = source.split('\n').filter(line => /^(wait_since|expect_since) "\$\{A_U0_MARK\}"/.test(line))
      expect(assertions).toHaveLength(2)
      const declaration = (body: string, name: string) => {
        const match = body.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))
        if (!match) throw new Error(`Missing test29 drop declaration: ${name}`)
        return match[0]
      }
      const script = [
        'set -euo pipefail', 'A_U0_MARK=0 EVENT_WAIT_S=15',
        'fail() { printf "%s\\n" "$1" >&2; exit 1; }',
        'wait_until() { shift 2; "$@"; }', // evidence is settled; no wall-clock wait
        ...['matcher', 'matcher_text', '_scenario_scan', 'count_in'].map(name => declaration(helpers, name)),
        ...['plain_drop', 'count_since', 'count_since_at_least', 'wait_since', 'expect_since'].map(name => declaration(source, name)),
        ...source.split('\n').filter(line => /^DROP_[A-Z_]+=/.test(line)),
        ...assertions,
      ].join('\n')
      const legacy = formatPersonaDiagnostic({ class: UNCLAIMED_CHANNEL, key: 'alpha', name: 'alpha', index: 0, cause: unclaimedChannelCause(channel) })
      const check = (lines: string[]) => {
        writeFileSync(join(home, 'server.log'), lines.join('\n') + '\n')
        const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], { encoding: 'utf8', timeout: 5000,
          env: hostSafeChildEnv(home, { tools: ['awk', 'tail'], extras: {
            SCENARIO_ROOT: home, SLACK_STATE_DIR: home, SCENARIO_SEP: '\x1f',
            ALPHA_REF: renderPersonaRef('alpha', 'alpha'), U0: channel, U0_UNCLAIMED: legacy,
          } }),
        })
        assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
        return result.status
      }
      expect(check(drops)).toBe(0)
      for (const invalid of [[], drops.slice(0, 1), [...drops, drops[0]!], [legacy, legacy],
        drops.map(line => line.replaceAll(channel, eligible)), drops.map(line => line.replaceAll('alpha', 'bravo'))]) {
        expect(check(invalid)).not.toBe(0)
      }
      // Missing evidence is a hold, distinct from the established absence above.
      const queues = structuredClone(['alpha', 'bravo'].map(key => managed.queued(key)))
      f.membership.invalidate('alpha')
      await stub.socket.deliver(message)
      expect(stub.socket.acks).toHaveLength(3)
      expect(managed.logs).toEqual(drops)
      expect(['alpha', 'bravo'].map(key => managed.queued(key))).toEqual(queues)
      assertNoLeak({ captured: f.captured(), logs: managed.logs, routerLines, initial, inventory, log: writtenFile(join(home, 'server.log')) })
      expect(JSON.stringify(managed.logs)).not.toContain('original')
    } finally {
      await managed.close(); await f.close(); resetRoutingState()
      expect(f.h.clock.pendingCount()).toBe(0)
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('test29 actual discovery and phase-A oracle agree, retain an unlisted control and preserve choices across both mode switches', async () => {
    const { makeMembershipHarness, membershipPage } = await import('./test-helpers/shared-channels.ts')
    const home = mkdtempSync(join(tmpdir(), 'phase-a-inventory-')), f = makeMembershipHarness(home, { names: ['alpha', 'bravo'] })
    const check = source.slice(source.indexOf('check_phase_a_inventory() {'), source.indexOf('\ncheck_phase_a_inventory ||'))
    const checkBody = `${check}\nwrite_persona_config() { check_phase_a_inventory; }`
    try {
      const initial = build('strict-upgrade', builder, home), inventory = build('strict-upgrade', `${control}\nwrite_persona_config() { :; }`, home)
      expect(initial.status).toBe(0); expect(inventory.status).toBe(0)
      assertNoLeak({ initial, inventory })
      writeFileSync(join(home, 'config.json'), initial.stdout)
      expect(f.authority.applyReviewed(Buffer.from(initial.stdout), f.authority.revision).kind).toBe('applied')
      const tokens = JSON.parse(inventory.stdout).tokens as Array<{ label: string; memberships: string[] }>
      for (const token of tokens) {
        expect(token.memberships).not.toContain(ids.U0!)
        f.h.stub(f.h.p(token.label)).script.inventory.push(membershipPage(token.memberships))
      }
      await f.start(); await f.scan()
      for (const key of ['alpha', 'bravo']) {
        expect(f.scanner.status(key).state).toBe('complete')
        expect(f.authority.snapshot().personas[key]!.assignments[ids.U1!]?.delivery).toBe('off')
        expect(f.authority.snapshot().personas[key]!.assignments[ids.U0!]).toBeUndefined()
      }
      expect(build('strict-upgrade', checkBody, home).status).toBe(0)
      const strict = f.authority.snapshot()
      expect(_assignFixture(f.authority, 'alpha', f.authority.incarnation('alpha')!, ids.U1!, 'mentions', f.authority.revision, f.threadHybridSince).kind).toBe('applied')
      expect(build('strict-upgrade', checkBody, home).status).not.toBe(0)
      expect(_assignFixture(f.authority, 'alpha', f.authority.incarnation('alpha')!, ids.U1!, 'off', f.authority.revision, f.threadHybridSince).kind).toBe('applied')
      expect(build('strict-upgrade', checkBody, home).status).toBe(0)
      expect(_assignFixture(f.authority, 'alpha', f.authority.incarnation('alpha')!, ids.U0!, 'off', f.authority.revision, f.threadHybridSince).kind).toBe('applied')
      expect(build('strict-upgrade', checkBody, home).status).not.toBe(0)
      // Resume the untouched strict authority, then use the actual builders.
      const authority = createSharedChannelAuthority(f.authority.path, strict)
      const threadHybridSince = fixtureThreadHybridSince(strict)
      for (const mode of ['open', 'switch-off']) {
        const next = build(mode, builder, home)
        expect(next.status).toBe(0)
        expect(authority.applyReviewed(Buffer.from(next.stdout), authority.revision).kind).toBe('applied')
        for (const key of ['alpha', 'bravo']) {
          expect(authority.snapshot().personas[key]!.assignments[ids.U0!]).toBeUndefined()
          expect(authority.snapshot().personas[key]!.assignments[ids.U1!]?.delivery).toBe('all')
          expect(authority.snapshot().personas[key]!.assignments[ids.F1!]?.delivery).toBe(mode === 'open' ? 'mentions' : 'all')
        }
        expect(authority.snapshot().personas.alpha!.assignments[ids.F2!]?.delivery).toBe('off')
        expect(authority.snapshot().personas.bravo!.assignments[ids.F2!]?.delivery).toBe('mentions')
        if (mode === 'open') for (const key of ['alpha', 'bravo']) {
          expect(_assignFixture(authority, key, authority.incarnation(key)!, ids.F1!, 'all', authority.revision, threadHybridSince).kind).toBe('applied')
        }
      }
      assertNoLeak(f.captured())
    } finally { await f.close(); expect(f.h.clock.pendingCount()).toBe(0); rmSync(home, { recursive: true, force: true }) }
  })
})

describe('test29 negotiated schema protocol', () => {
  const scenario = readFileSync(join(import.meta.dir, 'integration/test-29-invited-channels.sh'), 'utf8')
  const helpers = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const stub = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-mcp-session.ts'), 'utf8')
  const schemaCheck = scenario.slice(scenario.indexOf('SCHEMA_RESULT='), scenario.indexOf('\nexpect_tool "phase A:'))
  // Execute the actual declarations and dispatch body, never the image-only
  // entry points. Only the poll wait and client transport are injected.
  function dispatcher(client: object, source = stub) {
    const declarations = source.slice(source.indexOf('/** One request from the request file'), source.indexOf('\nasync function main('))
    const call = source.slice(source.indexOf('  const call = async (request:'), source.indexOf('\n  /** One poll:'))
    expect(declarations).not.toBe(''); expect(call).not.toBe('')
    const js = ts.transpileModule(`${declarations}\n${call}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    return new Function('client', `let inFlight, result; const describe = String;
      const answer = (id, line) => { result = { id, ...line }; };
      ${js}
      return async line => { const request = parseRequest(line);
        if ('invalid' in request) throw new Error(request.invalid);
        result = undefined; await call(request); return result; };`)(client) as (line: string, root?: string) => Promise<Record<string, unknown>>
  }
  // The same parser and dispatch with the client's own arguments-file reader
  // and limits, over the exchange's stub directory and working-directory key.
  function fileDispatcher(client: object, source = stub) {
    const declarations = source.slice(source.indexOf('/** One request from the request file'), source.indexOf('\nasync function main('))
    const call = source.slice(source.indexOf('  const call = async (request:'), source.indexOf('\n  /** One poll:'))
    const limits = ['ARGUMENTS_PREFIX', 'ARGUMENTS_SUFFIX', 'ARGUMENTS_FILE_MAX_BYTES'].map(name => source.match(new RegExp(`^const ${name} = .+$`, 'm'))![0])
    const js = ts.transpileModule(`${limits.join('\n')}\n${declarations}\n${call}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const workKey = (root: string) => createHash('sha256').update(realpathSync(join(root, 'work')), 'utf8').digest('hex')
    return new Function('client', 'lstatSync', 'readFileSync', 'join', 'workKey', `let inFlight, result; const describe = String;
      const answer = (id, line) => { result = { id, ...line }; };
      ${js}
      return async (line, root) => { const request = parseRequest(line, argumentsFileReader(join(root, 'stub'), workKey(root)));
        if ('invalid' in request) throw new Error(request.invalid);
        result = undefined; await call(request); return result; };`)(client, lstatSync, readFileSync, join, workKey) as (line: string, root?: string) => Promise<Record<string, unknown>>
  }
  async function exchange(command: string, dispatch: ReturnType<typeof dispatcher>, extras: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'schema-protocol-'))
    mkdirSync(join(root, 'stub')); mkdirSync(join(root, 'work'))
    writeFileSync(join(root, 'stub/stub-mcp-session.ts'), '')
    const declarations = helpers.slice(helpers.indexOf('SCENARIO_STUB_DELIVERIES_PREFIX='), helpers.indexOf('\n# fmk mode setup'))
    const child = Bun.spawn(['/bin/bash', '--noprofile', '--norc', '-euc', `
SCENARIO_ROOT="$FIXTURE_ROOT" SCENARIO_STUB_DIR="$FIXTURE_ROOT/stub"
SCENARIO_STUB_MCP_SRC=stub-mcp-session.ts SCENARIO_TAG=fixture SCENARIO_POLL_S=0
ALPHA_DIR="$FIXTURE_ROOT/work"
fail() { printf '%s\\n' "$1" >&2; exit 1; }
require_ci_image() { printf 'checked\\n' >> "$FIXTURE_ROOT/guards"; }
_scenario_now_ms() { printf 0; }
sleep() {
    local path response
    for path in "$SCENARIO_STUB_DIR"/stub-mcp-requests.*.jsonl; do cat "$path" >&2; done
    IFS= read -r response || exit 1
    printf '%s\\n' "$response" >> "\${path/stub-mcp-requests./stub-mcp-results.}"
}
${declarations}
${command}`], {
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 5000,
      env: hostSafeChildEnv(root, { tools: ['cat', 'jq', 'python3', 'realpath', 'sha256sum', 'cut', 'grep'], extras: { FIXTURE_ROOT: root, ...extras } }),
    })
    // Every file the exchange wrote, arguments files included, by name and content.
    const written = () => Object.fromEntries(readdirSync(join(root, 'stub')).filter(p => p !== 'stub-mcp-session.ts')
      .map(p => [p, readFileSync(join(root, 'stub', p), 'utf8')]))
    // Captures, partial output and any caught error are leak-checked with the
    // written files on every path, failures included, before the root goes.
    const requests: unknown[] = [], responses: unknown[] = [], errors: string[] = [], caught: unknown[] = []
    const output = new Response(child.stdout).text()
    let pending = '', stdout = ''
    try {
      // The injected wait hands the already persisted request to this process;
      // the real stub parser/dispatch returns its correlated result via stdin.
      for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream())) {
        pending += chunk
        let end: number
        while ((end = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, end); pending = pending.slice(end + 1)
          if (!line.startsWith('{')) { errors.push(line); continue }
          requests.push(JSON.parse(line))
          const result = await dispatch(line, root)
          responses.push(result)
          child.stdin.write(JSON.stringify(result) + '\n'); await child.stdin.flush()
        }
      }
      expect(pending).toBe('')
      const status = await child.exited
      stdout = await output
      const files = written()
      return { status, stdout, errors, requests, responses, recordCount: Object.keys(files).filter(p => p.endsWith('.jsonl')).length, files }
    } catch (error) {
      caught.push(error)
      throw error
    } finally {
      try {
        try { child.stdin.end() } catch (error) { caught.push(error) }
        child.kill(); await child.exited
        stdout = await output.catch(error => { caught.push(error); return stdout })
        assertNoLeak({ requests, responses, errors, pending, stdout, caught, files: written() })
      } finally { rmSync(root, { recursive: true, force: true }) }
    }
  }

  test.each(['strict', 'open'] as const)('%s runs test29 schema assertion through the shell request, stub parser and negotiated SDK listing', async channel_mode => {
    const { makeReloadHarness } = await import('./test-helpers/reload-harness.ts')
    const h = makeReloadHarness()
    try {
      const alpha = h.persona('alpha'); h.materialize(alpha)
      h.writeConfig({ channel_mode, personas: [alpha] })
      const run = await h.start({ realLifecycle: true }); run.registerSession('alpha')
      let listings = 0, calls = 0
      const dispatch = dispatcher({
        listTools: () => { listings++; return run.listTools('alpha') },
        callTool: () => { calls++; throw new Error('schema discovery must not call a tool') },
      })
      const result = await exchange(schemaCheck, dispatch)
      expect(result.errors).toEqual([]); expect(result.status).toBe(0)
      expect(listings).toBe(1); expect(calls).toBe(0)
      expect(result.requests).toHaveLength(1)
      expect(result.requests[0]).toEqual({ id: expect.any(String), method: 'tools/list' })
      expect(result.responses[0]).toMatchObject({ id: (result.requests[0] as { id: string }).id, isError: false })

      // Keep the schema oracle sensitive to actual negotiated omissions. These
      // controls change only the SDK result, never replace it with a local schema.
      for (const omission of ['tool', 'attempt_id', 'intent', 'delivery'] as const) {
        const broken = dispatcher({ listTools: async () => {
          const listing = structuredClone(await run.listTools('alpha'))
          if (omission === 'tool') listing.tools = listing.tools.filter(t => t.name !== 'set_channel_delivery')
          else {
            const schema = listing.tools.find(t => t.name === 'set_channel_delivery')!.inputSchema
            if (omission === 'delivery') (schema.properties!.delivery as { enum: string[] }).enum.pop()
            else schema.required = schema.required!.filter(field => field !== omission)
          }
          return listing
        } })
        const rejected = await exchange(schemaCheck, broken)
        expect(rejected.status).toBe(1)
        expect(rejected.errors).toEqual([omission === 'tool' ? 'missing negotiated tool' : 'negotiated attempt schema differs'])
      }
      assertNoLeak(run.captured({ result }))
    } finally { await h.cleanup() }
  })

  test.each(['tools/list', 'bad/name', '', 'x'.repeat(129)])('tool calls still reject invalid tool name %s before writing a request', async tool => {
    const result = await exchange('stub_session_call "$ALPHA_DIR" "$CALL_TOOL" "{}"', dispatcher({}), { CALL_TOOL: tool })
    expect(result.status).toBe(1); expect(result.errors.join('\n')).toContain('is not a tool name')
    expect(result.requests).toEqual([]); expect(result.responses).toEqual([]); expect(result.recordCount).toBe(0)
  })

  test('the original test29 tools/list-as-tool invocation remains rejected by the retained validator', async () => {
    const original = schemaCheck.replace('stub_session_list_tools "${ALPHA_DIR}"', 'stub_session_call "${ALPHA_DIR}" tools/list \'{}\'')
    expect(original).not.toBe(schemaCheck)
    const result = await exchange(original, dispatcher({}))
    expect(result.status).toBe(1); expect(result.errors.join('\n')).toContain("'tools/list' is not a tool name")
    expect(result.requests).toEqual([]); expect(result.recordCount).toBe(0)
  })

  test('tool-call records retain assignment and retry arguments and correlated results through the real stub dispatch', async () => {
    const { deliveryAttempt, retryAttempt, SHARED_CHANNEL_IDS } = await import('./test-helpers/shared-channels.ts')
    const { SET_CHANNEL_DELIVERY_TOOL } = await import('../src/channel-delivery.ts')
    const assignment = deliveryAttempt('retained-protocol-attempt', SHARED_CHANNEL_IDS.primary, 'off')
    const calls: unknown[] = []
    const dispatch = dispatcher({ callTool: async (request: unknown) => {
      calls.push(request); return { isError: false, content: [{ type: 'text', text: 'fixture result' }] }
    } })
    for (const args of [assignment, retryAttempt(assignment)]) {
      const result = await exchange('stub_session_call "$ALPHA_DIR" "$CALL_TOOL" "$CALL_ARGS"', dispatch,
        { CALL_TOOL: SET_CHANNEL_DELIVERY_TOOL, CALL_ARGS: JSON.stringify(args) })
      expect(result.status).toBe(0); expect(result.errors).toEqual([])
      expect(result.requests).toEqual([{ id: expect.any(String), method: 'tools/call', tool: SET_CHANNEL_DELIVERY_TOOL, arguments: args }])
      expect(JSON.parse(result.stdout)).toEqual({ id: (result.requests[0] as { id: string }).id, isError: false, text: 'fixture result' })
    }
    expect(calls).toEqual([assignment, retryAttempt(assignment)].map(args => ({ name: SET_CHANNEL_DELIVERY_TOOL, arguments: args })))
    assertNoLeak(calls)
  })

  test('listing errors fail the schema assertion instead of becoming an empty successful listing', async () => {
    const result = await exchange(schemaCheck, dispatcher({ listTools: async () => { throw new Error('fixture listing failure') } }))
    expect(result.status).toBe(1); expect(result.errors).toEqual(['missing negotiated tool'])
    expect(result.responses).toEqual([{ id: expect.any(String), isError: true, text: '', error: 'Error: fixture listing failure' }])
  })

  // test-67 Phase 19's reply: two parts that exceed the default reply chunk
  // limit together, too long for one request line.
  const longReply = { chat_id: 'C0CHUNK0001', reply_in: 'channel', text: `${'abcdefgh'.repeat(375)}\n${'ijklmnop'.repeat(375)}` }
  test('an oversized inline tool request is still refused before anything is written, and the refusal never quotes its arguments', async () => {
    const args = { ...longReply, text: `${longReply.text} ${fakeToken(BOT_TOKEN_PREFIX, 'inline-refusal')}` }
    const result = await exchange('stub_session_call "$ALPHA_DIR" reply "$CALL_ARGS"', dispatcher({}), { CALL_ARGS: JSON.stringify(args) })
    expect(result.status).toBe(1)
    expect(result.errors).toEqual([expect.stringMatching(/ reply: the request line takes \d+ bytes; at most 3999 reach the file in one write$/)])
    expect(result.requests).toEqual([]); expect(result.files).toEqual({})
  })

  test('test-67 Phase 19\'s 6,001-character reply reaches the tool whole through its arguments file, on a request line within the bound', async () => {
    expect(longReply.text).toHaveLength(6001)
    const recovery = readFileSync(join(import.meta.dir, 'integration/test-67-shared-channel-recovery-identity-repair.sh'), 'utf8')
    const helper = readFileSync(join(import.meta.dir, 'integration/lib/shared-channel-recovery.sh'), 'utf8')
    const between = (text: string, from: string, to: string) => {
      const start = text.indexOf(from), end = text.indexOf(to, start)
      if (start < 0 || end < 0) throw new Error(`missing chunk scenario block: ${from}`)
      return text.slice(start, end)
    }
    const { parsePersonaConfigBytes } = await import('../src/config.ts')
    const { chunkText } = await import('../src/lib.ts')
    const home = mkdtempSync(join(tmpdir(), 'recovery-chunk-config-'))
    let settings: ReturnType<typeof parsePersonaConfigBytes>
    try {
      mkdirSync(join(home, 'p')); mkdirSync(join(home, 'q'))
      const config = spawnSync('bash', ['-euc', [
        'declare -A NAME=([p]=alpha [q]=bravo) CREDS=([p]="$HOME/p.json" [q]="$HOME/q.json") WORK=([p]="$HOME/p" [q]="$HOME/q")',
        'A=C0ALL001 B=C0HYBRID1 NOTICE=C0NOTICE1 CONTACT=U0CONTACT SCENARIO_PORT=4100 MCP_CONFIG="$HOME/mcp.json"',
        'write_config() { cat; }', between(helper, 'write_config <<EOF', '\n\n# These helpers'),
      ].join('\n')], { encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home, { tools: ['bash', 'cat'] }) })
      assertNoLeak({ stdout: config.stdout, stderr: config.stderr })
      expect(config.error).toBeUndefined(); expect({ status: config.status, stderr: config.stderr }).toEqual({ status: 0, stderr: '' })
      settings = parsePersonaConfigBytes(config.stdout, join(home, 'config.json'), home, { home })
    } finally { rmSync(home, { recursive: true, force: true }) }
    const calls: unknown[] = []
    const dispatch = fileDispatcher({ callTool: async (request: unknown) => {
      const { arguments: args } = request as { arguments: typeof longReply }
      expect(chunkText(args.text, settings.reply_chunk_limit, settings.reply_chunk_mode))
        .toEqual([`${'abcdefgh'.repeat(375)}\n`, 'ijklmnop'.repeat(375)])
      calls.push(request); return { isError: false, content: [{ type: 'text', text: 'fixture result' }] }
    } })
    const payload = between(recovery, 'first_chunk=', '\nslack_stub_post_fail ')
    const call = between(recovery, 'result="$(stub_session_call ', '\nprintf ')
    const result = await exchange([
      'declare -A WORK=([p]="$ALPHA_DIR")', `chunk_channel=${longReply.chat_id}`, payload, call, 'printf "%s\\n" "$result"',
    ].join('\n'), dispatch)
    expect(result.status).toBe(0); expect(result.errors).toEqual([])
    expect(result.requests).toEqual([{ id: expect.any(String), method: 'tools/call', tool: 'reply', arguments_file: expect.any(String) }])
    const request = result.requests[0] as { id: string; arguments_file: string }
    expect(request.arguments_file).toMatch(new RegExp(`^stub-mcp-arguments\\.[0-9a-f]{64}\\.${request.id.replace(/[.]/g, '\\.')}\\.json$`))
    expect(JSON.stringify(request).length + 1).toBeLessThan(4000)
    expect(result.files[request.arguments_file]).toBe(`${JSON.stringify(longReply)}\n`)
    expect(calls).toEqual([{ name: 'reply', arguments: longReply }])
    expect(JSON.parse(result.stdout)).toEqual({ id: request.id, isError: false, text: 'fixture result' })
  })

  // The shared recovery lib's real write_config, read by the production
  // parser. Both personas start in manual receipt mode, and a reply reminder
  // would hold a turn no receipt releases (b.vv3).
  test('the shared recovery config turns reply reminders off for both personas', async () => {
    const helper = readFileSync(join(import.meta.dir, 'integration/lib/shared-channel-recovery.sh'), 'utf8')
    const start = helper.indexOf('write_config <<EOF'), end = helper.indexOf('\n\n# These helpers', start)
    expect(start).toBeGreaterThanOrEqual(0); expect(end).toBeGreaterThan(start)
    const { parsePersonaConfigBytes } = await import('../src/config.ts')
    const home = mkdtempSync(join(tmpdir(), 'recovery-reminder-config-'))
    try {
      mkdirSync(join(home, 'p')); mkdirSync(join(home, 'q'))
      const config = spawnSync('bash', ['-euc', [
        'declare -A NAME=([p]=alpha [q]=bravo) CREDS=([p]="$HOME/p.json" [q]="$HOME/q.json") WORK=([p]="$HOME/p" [q]="$HOME/q")',
        'A=C0ALL001 B=C0HYBRID1 NOTICE=C0NOTICE1 CONTACT=U0CONTACT SCENARIO_PORT=4100 MCP_CONFIG="$HOME/mcp.json"',
        'write_config() { cat; }', helper.slice(start, end),
      ].join('\n')], { encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home, { tools: ['bash', 'cat'] }) })
      assertNoLeak({ stdout: config.stdout, stderr: config.stderr })
      expect(config.error).toBeUndefined(); expect({ status: config.status, stderr: config.stderr }).toEqual({ status: 0, stderr: '' })
      const settings = parsePersonaConfigBytes(config.stdout, join(home, 'config.json'), home, { home })
      expect(settings.personas.map(p => [p.name, p.stop_hook_bootstrap])).toEqual([['alpha', false], ['bravo', false]])
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  test.each([
    ['not a JSON object', '"$CALL_ARGS"', ': the arguments are not a JSON object'],
    ['over the arguments-file bound', '"$(jq -cn --arg t "$CALL_ARGS" \'{text: ($t + ("x" * 70000))}\')"', ': the arguments take 70'],
  ])('a request is refused before anything is written when its arguments for a file are %s, and the refusal never quotes them', async (_name, args, reason) => {
    const plant = fakeToken(BOT_TOKEN_PREFIX, 'file-refusal')
    const result = await exchange(`stub_session_call "$ALPHA_DIR" reply ${args} arguments-file`, fileDispatcher({}),
      { CALL_ARGS: args === '"$CALL_ARGS"' ? JSON.stringify([plant]) : plant })
    expect(result.status).toBe(1); expect(result.errors).toEqual([expect.stringContaining(reason)])
    expect(result.requests).toEqual([]); expect(result.files).toEqual({})
  })

  test('the client reads only the request\'s own arguments file, as a regular file within the bound, and its refusals never quote the file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'arguments-file-'))
    const refusals: string[] = []
    try {
      mkdirSync(join(root, 'stub')); mkdirSync(join(root, 'work'))
      const key = createHash('sha256').update(realpathSync(join(root, 'work')), 'utf8').digest('hex')
      const secret = fakeToken(BOT_TOKEN_PREFIX, 'arguments-file')
      const name = (id: string) => `stub-mcp-arguments.${key}.${id}.json`
      const line = (id: string, fields: Record<string, unknown> = { arguments_file: name(id) }) => JSON.stringify({ id, method: 'tools/call', tool: 'reply', ...fields })
      writeFileSync(join(root, 'stub', name('other')), JSON.stringify({ text: secret }))
      writeFileSync(join(root, 'stub', name('notjson')), `{"text":"${secret}"`)
      writeFileSync(join(root, 'stub', name('array')), JSON.stringify([secret]))
      writeFileSync(join(root, 'stub', name('large')), JSON.stringify({ text: `${secret}${'x'.repeat(65_536)}` }))
      symlinkSync(join(root, 'stub', name('other')), join(root, 'stub', name('link')))
      writeFileSync(join(root, 'outside.json'), JSON.stringify({ text: secret }))
      const dispatch = fileDispatcher({ callTool: async () => { throw new Error('a refused request must not call a tool') } })
      const notOwn = '"arguments_file" is not this request\'s arguments file'
      for (const [text, reason] of [
        [line('mine', { arguments_file: name('other') }), notOwn],
        [line('mine', { arguments_file: '../outside.json' }), notOwn],
        [line('missing'), 'the arguments file could not be read'],
        [line('link'), 'the arguments file is not a regular file'],
        [line('notjson'), 'the arguments file is not JSON'],
        [line('array'), '"arguments" is not a JSON object'],
        [line('large'), 'the arguments file is too large'],
        [line('other', { arguments: {}, arguments_file: name('other') }), 'a request takes "arguments" or "arguments_file", not both'],
        [JSON.stringify({ id: 'other', method: 'tools/list', arguments_file: name('other') }), 'tools/list takes no tool or arguments'],
      ] as const) {
        const error = await dispatch(text, root).then(() => undefined, (e: Error) => e)
        refusals.push(error?.message ?? 'accepted')
        expect(error?.message).toBe(reason)
      }
      // The same reader accepts the request's own regular file.
      const own = await fileDispatcher({ callTool: async (request: unknown) => ({ isError: false, content: [{ type: 'text', text: JSON.stringify(request).length.toString() }] }) })(line('other'), root)
      expect(own).toEqual({ id: 'other', isError: false, text: String(JSON.stringify({ name: 'reply', arguments: { text: secret } }).length) })
    } finally {
      try { assertNoLeak({ refusals }) } finally { rmSync(root, { recursive: true, force: true }) }
    }
  })

  test.each([
    { method: 'tools/call', tool: 'tools/list', arguments: {} },
    { method: 'tools/list', tool: 'set_channel_delivery', arguments: {} },
    { method: 'unknown' },
  ])('the actual stub parser refuses an invalid method/tool envelope: %j', async fields => {
    await expectRejectionToThrow(dispatcher({})(JSON.stringify({ id: 'fixture-invalid', ...fields })))
  })
})

test('test29 restart authority assertion accepts fresh inventory but detects changed choices, identities, reviewed bytes and invalid state', async () => {
  const { isDeepStrictEqual } = await import('node:util')
  const { dirname } = await import('node:path')
  const config = await import('../src/config.ts')
  const shared = await import('../src/shared-channels.ts')
  const { makeMembershipHarness, membershipPage, SHARED_CHANNEL_IDS: ids } = await import('./test-helpers/shared-channels.ts')
  const root = mkdtempSync(join(tmpdir(), 'restart-authority-'))
  const f = makeMembershipHarness(root)
  try {
    f.h.stub(f.h.p('alpha')).script.inventory.push(membershipPage([ids.primary]))
    await f.start(); await f.scan()
    _assignFixture(f.authority, 'alpha', f.authority.incarnation('alpha')!, ids.primary, 'off', f.authority.revision, f.threadHybridSince)
    const input = join(root, 'config.json'), before = join(root, 'before.json')
    writeFileSync(input, f.authority.sourceBytes()); writeFileSync(before, readFileSync(f.authority.path))
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
    const declarations = source.slice(source.indexOf('async function readSharedConfiguration('), source.indexOf('const sharedAuthorityStartLine: Entry'))
    const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const modules: Record<string, Record<string, unknown>> = { 'config.ts': config, 'shared-channels.ts': shared }
    const printer = new Function('packageFunction', 'expectArguments', 'PrinterFailure', 'PRINTER_FAIL_EXIT', 'isDeepStrictEqual', 'dirname', 'Buffer',
      'copyFileSync', 'mkdtempSync', 'rmSync', 'tmpdir', 'join', `${compiled}\nreturn sharedAuthorityPreserved;`)(
      async (_context: unknown, file: string, name: string) => { expect(modules[file]?.[name]).toBeTypeOf('function'); return modules[file]![name] },
      (_entry: string, args: string[], expected: string[]) => expect(args).toHaveLength(expected.length),
      Error, 1, isDeepStrictEqual, dirname, Buffer, copyFileSync, mkdtempSync, rmSync, () => root, join,
    ) as { print(args: string[], context: object): Promise<string> }
    const args = [input, before, f.authority.path]
    f.h.stub(f.h.p('alpha')).script.inventory.push(membershipPage([ids.primary]))
    f.scanner.request('alpha'); await f.scan()
    expect(readFileSync(before).equals(readFileSync(f.authority.path))).toBe(false)
    expect(await printer.print(args, {})).toBe('')
    assertNoLeak({ captured: f.captured(), input: writtenFile(input), before: writtenFile(before) })
    for (const mutation of ['choice', 'identity', 'installation', 'reviewed-bytes', 'invalid'] as const) {
      const original = shared.parseSharedChannelState(readFileSync(before), f.authority.path)!
      const authority = createSharedChannelAuthority(f.authority.path, original)
      const threadHybridSince = fixtureThreadHybridSince(original)
      if (mutation === 'choice') _assignFixture(authority, 'alpha', authority.incarnation('alpha')!, ids.primary, 'all', authority.revision, threadHybridSince)
      if (mutation === 'identity') {
        const source = structuredClone(original.source)
        ;(source.personas as Array<Record<string, unknown>>)[0]!.working_directory = join(root, 'replacement')
        authority.applyReviewed(configBytes(source), authority.revision)
      }
      if (mutation === 'installation') expect(authority.observeMembership('alpha', authority.incarnation('alpha')!, {
        event: 'EvREPLACED', channel: ids.primary, member: true, identity: JSON.stringify(['T0OTHER', 'A0OTHER', 'U0OTHER', 'B0OTHER']),
        boundary: original.personas.alpha!.membership[ids.primary]!.boundary,
      }, authority.revision).kind).toBe('applied')
      if (mutation === 'reviewed-bytes') authority.applyReviewed(Buffer.concat([authority.sourceBytes(), Buffer.from('\n')]), authority.revision)
      // Inspect each valid written authority before intentionally corrupting
      // it or replacing it on the next iteration.
      assertNoLeak(writtenFile(f.authority.path))
      if (mutation === 'invalid') writeFileSync(f.authority.path, '{')
      await expectRejectionToThrow(printer.print(args, {}))
    }
    const scenario = readFileSync(join(import.meta.dir, 'integration/test-29-invited-channels.sh'), 'utf8')
    expect(scenario).toContain('sharedAuthorityPreserved "${CONFIG}" "${STORE_BEFORE_RESTART}" "${STORE_FILE}"')
    expect(scenario).not.toContain('cmp -s -- "${STORE_FILE}" "${STORE_BEFORE_RESTART}"')
    assertNoLeak({ logs: f.lines, manager: f.h.lines, statuses: f.h.statuses })
  } finally { await f.close(); expect(f.h.clock.pendingCount()).toBe(0); rmSync(root, { recursive: true, force: true }) }
})

// Execute only extracted shell declarations with inert AD/receipt/Slack stubs.
// These controls never source a scenario, start a native agent or grant readiness.
describe('test-34 compaction trigger by coverage', () => {
  const integration = join(import.meta.dir, 'integration')
  const scenario = readFileSync(join(integration, 'test-34-fmk-real-compact.sh'), 'utf8')
  const helpers = readFileSync(join(integration, 'lib/real-scenario.sh'), 'utf8')
  const shell = readFileSync(join(integration, 'lib/scenario.sh'), 'utf8')
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cscb-compact-wiring-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  const declaration = (source: string, name: string) => {
    const block = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0]
    if (!block) throw new Error(`Missing shell helper ${name}`)
    return block
  }
  const run = (code: string) => spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail\n${code}`, 'control', home], {
    encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home, { extras: { TMPDIR: home } }),
  })
  const phase = (source: string) => {
    const begin = source.indexOf('\nreal_wait_idle "${REAL_KEY}"\n')
    if (begin < 0) throw new Error('Missing compact phase')
    return source.slice(begin)
  }
  const branch = (source: string, coverage?: string, proof = true) => run(`
SCENARIO_ROOT="$1"; REAL_KEY=alpha; REAL_LABEL=alpha; TEST_NAME=compact
real_wait_idle() { :; }
real_instance() { printf 'cscb_alpha'; }
real_ad() {
    if [[ "$1" == get ]]; then printf '%s' '${JSON.stringify({ session_id: 'session', ...(coverage === undefined ? {} : { busy_send: coverage }) })}';
    else printf 'ad:%s\\n' "$*" >> "$SCENARIO_ROOT/ad.calls"; fi
}
_scenario_now_ms() { printf '0'; }
SCENARIO_POLL_S=0.2
${declaration(helpers, 'real_ad_input')}
_real_session_starts() { printf '1'; }
real_type_agent_command() { printf 'typed:%s:%s\\n' "$1" "$2"; }
real_wait_compact() { printf 'proof:%s:%s:%s\\n' "$1" "$2" "$3"; ${proof ? ':' : 'return 1'}; }
real_dm() { printf 'dm:%s\\n' "$2"; }
real_wait_delivery() { printf 'delivery:%s\\n' "$2"; }
case_assert() { printf 'assert:%s\\n' "$1"; }
real_finish() { printf 'finish:%s\\n' "$1"; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
${phase(source)}
`)
  const afterProof = ['dm:during compact 1', 'dm:during compact 2', 'dm:during compact 3', 'delivery:4', 'assert:launches', 'finish:alpha', 'PASS: compact', ''].join('\n')
  test('disables automatic reply reminders before starting the scenario', () => {
    const configured = scenario.match(/^real_write_config(?: .*)?$/m)?.[0]
    expect(configured).toBe(`real_write_config '{"stop_hook_bootstrap":false}'`)
    expect(scenario.indexOf(configured!)).toBeLessThan(scenario.indexOf('start_server --live'))
  })
  test.each(['covered', 'not_covered', undefined])('routes %s and proves compaction before all three original DMs', coverage => {
    const result = branch(scenario, coverage)
    expect(result.status).toBe(0)
    // The legacy call redirects stdout; its exact bytes are also pinned below.
    expect(result.stdout).toBe((coverage === 'covered' ? 'typed:alpha:/compact\n' : '') + 'proof:alpha:session:1\n' + afterProof)
    const calls = join(home, 'ad.calls')
    expect(existsSync(calls) ? readFileSync(calls, 'utf8') : '').toBe(coverage === 'covered' ? '' : 'ad:send-keys --instance-id cscb_alpha --text /compact\n')
    expect(scenario).toContain(`real_ad_input send-keys "$(real_instance "\${REAL_KEY}")" --text '/compact' >/dev/null`)
  })
  test('unknown coverage fails and missing compaction proof admits no DM', () => {
    expect(branch(scenario, 'future').status).not.toBe(0)
    expect(branch(scenario, 'future').stdout).toBe('')
    const blocked = branch(scenario, 'covered', false)
    expect(blocked.status).not.toBe(0)
    expect(blocked.stdout).toBe('typed:alpha:/compact\nproof:alpha:session:1\n')
  })
  test.each(['drop covered', 'drop legacy', 'covered AD command'])('branch controls detect %s', mutation => {
    let changed = scenario
    if (mutation === 'drop covered') changed = changed.replace('\ncovered)', '\nremoved)')
    if (mutation === 'drop legacy') changed = changed.replace('not_covered)', 'removed)')
    if (mutation === 'covered AD command') changed = changed.replace('real_type_agent_command "${REAL_KEY}" /compact', "real_ad send-keys --instance-id cscb_alpha --text /compact")
    expect(changed).not.toBe(scenario)
    const result = branch(changed, mutation === 'drop legacy' ? 'not_covered' : 'covered')
    if (mutation === 'covered AD command') {
      expect(result.stdout).not.toStartWith('typed:alpha:/compact\n')
      expect(readFileSync(join(home, 'ad.calls'), 'utf8')).toContain('--text /compact')
    }
    else expect(result.status).not.toBe(0)
  })
  const idleRow = () => ({ instance_id: 'cscb_alpha', session_id: 'session', busy_send: 'covered', state: 'waiting',
    tmux_session_name: 'cscb_alpha', tmux_socket: `${home}/tmux/default`,
    delivery: { held_count: 0, handover_count: 0, awaiting_turn_start: 0, startup_wait: null },
    confirmations: { state: { status: 'confirmed', confirmed_at: '2026-12-02T00:00:00Z', source: 'agent_event', reason: null } },
  })
  const typeLine = (fault = '', source = helpers) => {
    const row = idleRow()
    if (fault === 'no confirmations') Reflect.deleteProperty(row, 'confirmations')
    if (fault === 'foreign socket') row.tmux_socket = '/foreign/default'
    if (fault === 'working') row.state = 'working'
    if (fault === 'wrong instance') row.instance_id = 'foreign'
    for (const key of ['held_count', 'handover_count', 'awaiting_turn_start'] as const) if (fault === key) row.delivery[key] = 1
    if (fault === 'startup_wait') Object.assign(row.delivery, { startup_wait: { reason: 'starting' } })
    if (fault.startsWith('confirmation:')) row.confirmations.state.status = fault.split(':')[1]!
    if (fault === 'confirmation time') row.confirmations.state.confirmed_at = ''
    writeFileSync(join(home, 'row.json'), JSON.stringify(row))
    return run(`
SCENARIO_ROOT="$1"; SCENARIO_FMK=1; TMUX_TMPDIR="$1/tmux"; unset TMUX
SCENARIO_REAL_TMUX=control_tmux; REAL_COMPACT_WAIT_S=1
${fault === 'TMUX_TMPDIR' ? 'TMUX_TMPDIR=/foreign' : ''}
${fault === 'TMUX' ? 'TMUX=/foreign,1,1' : fault === 'empty TMUX' ? "TMUX=''" : ''}
require_ci_image() { :; }; require_scenario_home() { :; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
real_instance() { printf cscb_alpha; }
real_ad() { cat "$SCENARIO_ROOT/row.json"; }
wait_until() { shift 2; "$@" || "$@" || fail undrained; }
ad_store_id() { printf '1111111111111111'; }
control_tmux() {
    printf '%s\\n' "$*" >> "$SCENARIO_ROOT/tmux.calls"
    case " $* " in
        *' display-message '*) printf '%s/tmux/default\\n' "$SCENARIO_ROOT" ;;
        *' list-sessions '*) printf '$7 cscb_alpha\\n' ;;
        *' show-options '*) printf 'ad1 0123456789abcdef $7 ${fault === 'owner instance' ? 'foreign' : 'cscb_alpha'} ${fault === 'owner store' ? '2222222222222222' : '1111111111111111'}${fault === 'owner extra' ? ' extra' : ''}\\n' ;;
        *' list-panes '*) printf '%s\\n' '%8 ${fault === 'pane token' ? 'bad' : '0123456789abcdef'} ${fault === 'pane id' ? '%9' : '%8'}' ;;
    esac
}
${declaration(shell, '_scenario_tmux_check')}
${declaration(source, '_real_agent_command_ready')}
${declaration(source, 'real_type_agent_command')}
real_type_agent_command alpha ${fault === 'blank' ? "'   '" : fault === 'control' ? "$'/compact\\nmore'" : "'/compact'"}
`)
  }
  test('types literal /compact and Enter only into the owned pane on the scenario socket', () => {
    const result = typeLine()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const calls = readFileSync(join(home, 'tmux.calls'), 'utf8')
    expect(calls).toContain('send-keys -t %8 -l -- /compact\n')
    expect(calls).toContain('send-keys -t %8 Enter\n')
    expect(calls).not.toMatch(/capture|read-pane/)
    expect(declaration(helpers, 'real_type_agent_command')).not.toMatch(/capture-pane|read-pane/)
  })
  test('permits an otherwise drained row when the optional confirmations field is absent', () => {
    expect(typeLine('no confirmations').status).toBe(0)
    expect(readFileSync(join(home, 'tmux.calls'), 'utf8')).toContain('send-keys -t %8 Enter')
  })
  test.each(['TMUX_TMPDIR', 'TMUX', 'empty TMUX', 'foreign socket', 'owner instance', 'owner store', 'owner extra', 'pane token', 'pane id',
    'blank', 'control', 'working', 'wrong instance', 'held_count', 'handover_count', 'awaiting_turn_start', 'startup_wait',
    'confirmation:pending', 'confirmation:unknown', 'confirmation:not_confirmed', 'confirmation time'])('refuses %s without typing', fault => {
    expect(typeLine(fault).status).not.toBe(0)
    const path = join(home, 'tmux.calls')
    expect(existsSync(path) ? readFileSync(path, 'utf8') : '').not.toContain('send-keys')
  })
  test('mutation removing the drained wait exposes the unsafe send', () => {
    const changed = helpers.replace(/wait_until "\$\{REAL_COMPACT_WAIT_S\}"[^\n]*\n\s*_real_agent_command_ready[^\n]*/, 'real_ad get --instance-id "${instance}" > "${row}"')
    expect(changed).not.toBe(helpers)
    expect(typeLine('held_count', changed).status).toBe(0)
    expect(readFileSync(join(home, 'tmux.calls'), 'utf8')).toContain('send-keys')
  })
  test('compact hook is installed only in the scenario settings and logs its JSON payload', () => {
    const result = run(`
SCENARIO_ROOT="$1"; HOME="$1/home"; mkdir -p "$HOME/.claude"
printf '{"permissions":{"allow":["existing"]},"hooks":{"Stop":[{"matcher":"kept"}]}}' > "$HOME/.claude/settings.json"
require_scenario_home() { :; }
fail() { exit 1; }
${declaration(helpers, 'real_install_compact_hook')}
real_install_compact_hook
printf '%s\\n' "$REAL_COMPACT_PROOF"
`)
    expect(result.status).toBe(0)
    const settings = JSON.parse(readFileSync(join(home, 'home/.claude/settings.json'), 'utf8'))
    expect(settings.permissions.allow).toEqual(['existing'])
    expect(settings.hooks.Stop).toEqual([{ matcher: 'kept' }])
    expect(settings.hooks.SessionStart[0].matcher).toBe('compact')
    const payload = { source: 'compact', session_id: 'session', hook_event_name: 'SessionStart' }
    const hook = spawnSync('/bin/bash', ['-c', settings.hooks.SessionStart[0].hooks[0].command], {
      input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home),
    })
    expect(hook.status).toBe(0)
    expect(JSON.parse(readFileSync(result.stdout.trim(), 'utf8'))).toEqual(payload)
    expect(scenario.indexOf('real_install_compact_hook')).toBeGreaterThan(scenario.indexOf('real_prepare'))
    expect(scenario.indexOf('real_install_compact_hook')).toBeLessThan(scenario.indexOf('start_server --live'))
  })
  test.each(['complete', 'missing', 'wrong source', 'wrong session', 'AD not reached'])('compaction proof: %s', fault => {
    writeFileSync(join(home, 'proof.jsonl'), fault === 'missing' ? '' : JSON.stringify({ source: fault === 'wrong source' ? 'startup' : 'compact', session_id: fault === 'wrong session' ? 'foreign' : 'session' }) + '\n')
    const result = run(`
REAL_COMPACT_PROOF="$1/proof.jsonl"; REAL_COMPACT_WAIT_S=1
fail() { exit 1; }
wait_until() { shift 2; "$@" || fail no-proof; }
real_instance() { printf cscb_alpha; }
ad_trail_events() { printf '%s\\n' '${JSON.stringify({ event_name: 'SessionStart', session_id: 'session', upsert_outcome: 'updated' })}'; ${fault === 'AD not reached' ? ':' : "printf '%s\\n' '{\"event_name\":\"SessionStart\",\"session_id\":\"session\",\"upsert_outcome\":\"updated\"}'"}; }
${declaration(helpers, '_real_session_starts')}
${declaration(helpers, '_real_compact_observed')}
${declaration(helpers, 'real_wait_compact')}
real_wait_compact alpha session 1
`)
    expect(result.status === 0).toBe(fault === 'complete')
  })
  const unsafeCommands = (source: string) => {
    let legacy = false
    return source.split('\n').filter(line => {
      if (/^\s*not_covered\)/.test(line)) legacy = true
      else if (/^\s*(;;|esac|covered\))/.test(line)) legacy = false
      return /^\s*real_ad\s+send-keys\b/.test(line) && /--text\s+['"]?\s*[\/!]/.test(line) && !legacy
    })
  }
  test('all integration scripts keep raw slash/bang AD sends within not_covered branches', () => {
    for (const name of readdirSync(integration).filter(name => name.endsWith('.sh'))) {
      expect(unsafeCommands(readFileSync(join(integration, name), 'utf8'))).toEqual([])
    }
    expect(unsafeCommands("real_ad send-keys --text '/compact'")).toHaveLength(1)
    expect(unsafeCommands('real_ad send-keys --text "!command"')).toHaveLength(1)
    expect(unsafeCommands("not_covered)\nreal_ad send-keys --text '/compact'\n;;")).toEqual([])
  })
})

describe('latency admission wiring', () => {
  const realScenario = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const orderScenario = readFileSync(join(import.meta.dir, 'integration/test-32-fmk-real-order.sh'), 'utf8')
  const receipts = readFileSync(join(import.meta.dir, 'integration/fixtures/transcript-receipts.ts'), 'utf8')
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cscb-latency-wiring-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  const run = (code: string) => spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail\n${code}`, 'control', home], {
    encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(home),
  })
  const latencyLoop = (source: string) => {
    const start = source.lastIndexOf('for n in {1..20}; do'), end = source.indexOf('\n\ncase_assert launches', start)
    if (start < 0 || end < start) throw new Error('Missing complete 20-sample phase')
    return source.slice(start, end)
  }
  const runLoop = (source: string, blocked = 0) => run(`
REAL_KEY=alpha
REAL_LABEL=alpha
real_wait_latency_admission() { printf 'ready:%s\\n' "$2"; [[ "$2" != '${blocked}' ]]; }
real_wait_idle() { printf 'idle\\n'; }
real_dm() { printf 'dm:%s\\n' "$n"; }
real_wait_delivery() { printf 'delivered:%s\\n' "$2"; }
real_assert_latency() { printf 'latency:%s\\n' "$2"; }
${latencyLoop(source)}
`)
  const expectedLoop = Array.from({ length: 20 }, (_, i) => [`ready:${34 + i}`, `dm:${i + 1}`, `delivered:${35 + i}`]).flat().concat('latency:20', '').join('\n')
  test('all 20 original samples require admission and delivery, with no skipped/filtered/retried input', () => {
    const result = runLoop(orderScenario)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(expectedLoop)
    expect(result.stderr).toBe('')
    const blocked = runLoop(orderScenario, 36)
    expect(blocked.status).toBe(1)
    expect(blocked.stdout.trim().split('\n')).toEqual(expectedLoop.split('\n').slice(0, 7))
    // b.r6d: the covered leg proves its lost reply at the same first relaunch delivery, 34.
    expect(orderScenario).toContain('case_assert reply-permission-resume "${REAL_KILLED_ROW}" "${SCENARIO_ROOT}/relaunch-${REAL_KEY}.json"\nif [[ "${ORDER_COVERAGE}" == covered ]]; then\n    real_wait_delivery "${REAL_KEY}" 34 -- case_assert covered-lost-reply-proof 34 "${FAULT_MARK}"\nelse\n    real_wait_delivery "${REAL_KEY}" 34\nfi')
    expect(orderScenario).toContain("real_persona order 'For every relayed Slack message, call the Slack reply tool with text exactly OK")
    expect(orderScenario).toContain('for n in {1..20}; do real_dm "${REAL_LABEL}" "fault order ${n}"; done')
  })
  test.each(['waiting only', 'omitted admission', 'fewer samples', 'ignored admission failure'])('loop audit rejects %s', mutation => {
    let source = orderScenario
    if (mutation === 'waiting only') source = source.replace('real_wait_latency_admission "${REAL_KEY}" "$((34+n-1))"', 'real_wait_idle "${REAL_KEY}"')
    if (mutation === 'omitted admission') source = source.replace('real_wait_latency_admission "${REAL_KEY}" "$((34+n-1))"', ':')
    if (mutation === 'fewer samples') source = source.replace('real_assert_latency "${REAL_KEY}" 20', 'real_assert_latency "${REAL_KEY}" 19')
    if (mutation === 'ignored admission failure') source = source.replace('real_wait_latency_admission "${REAL_KEY}" "$((34+n-1))"', 'real_wait_latency_admission "${REAL_KEY}" "$((34+n-1))" || true')
    expect(source).not.toBe(orderScenario)
    const result = runLoop(source, mutation === 'ignored admission failure' ? 36 : 0)
    if (mutation === 'ignored admission failure') expect(result.status).not.toBe(1)
    else expect(result.stdout).not.toBe(expectedLoop)
  })
  test.each([
    [2000, 10000, 20, true], [2000.001, 10000, 20, false], [2000, 10000.001, 20, false], [1, 1, 19, false],
  ])('actual latency CLI keeps typing=%s delivery=%s count=%s boundary', (typing, delivery, count, passes) => {
    const block = receipts.match(/const n = Number\(count\)[\s\S]*?if \(typing > 2000 \|\| delivery > 10000\) throw new Error\('[^']*latency exceeded'\)/)?.[0]
    expect(block).toBeDefined()
    const output: string[] = []
    const check = () => new Function('result', 'count', 'percentile', 'console', block!)({ timings:
      Array.from({ length: Number(count) }, (_, i) => ({ typing_ms: i < 18 ? 1 : typing, delivery_ms: i < 18 ? 1 : delivery })) },
    20, percentile, { log: (line: string) => output.push(line) })
    if (passes) { expect(check).not.toThrow(); expect(output[0]).toContain('samples=20') }
    else expect(check).toThrow(count === 19 ? 'Insufficient latency samples' : 'latency exceeded')
  })
})


describe('shared scenario consumer evidence boundaries', () => {
  const integration = join(import.meta.dir, 'integration')
  const recovery = {
    helper: readFileSync(join(integration, 'lib/shared-channel-recovery.sh'), 'utf8'),
    ownPost: readFileSync(join(integration, 'test-66-shared-channel-recovery-own-post.sh'), 'utf8'),
    identity: readFileSync(join(integration, 'test-67-shared-channel-recovery-identity-repair.sh'), 'utf8'),
  }
  const healthy = readFileSync(join(integration, 'test-29-invited-channels.sh'), 'utf8')
  const clean = (source: string) => source.replace(/\\\n\s*/g, ' ').split('\n')
    .filter(line => !line.trim().startsWith('#')).map(line => line.trim()).join('\n')
  const fn = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'))?.[0] ?? ''
  const ordered = (source: string, pieces: readonly string[]) => {
    let offset = 0
    for (const piece of pieces) {
      const at = source.indexOf(piece, offset)
      if (at < 0) return false
      offset = at + piece.length
    }
    return true
  }
  function recoveryFindings(source: typeof recovery): string[] {
    const findings: string[] = [], pending = clean(fn(source.helper, 'pending_post')), hold = clean(fn(source.helper, 'post_hold'))
    const ownPost = clean(source.ownPost), identity = clean(source.identity)
    const exact = 'shared_wait_own_post_state "${KEY[p]}" "${OP_ID}" "${OP_CHANNEL}" "${OP_STAMP}" unresolved'
    if (!ordered(pending, [
      'OP_STAMP="$(stamp p "${OP_CHANNEL}")"', 'before="$(shared_own_post_records',
      'OP_CALL="$(stub_session_submit', 'OP_ID="$(jq -ser --argjson before "${before}" --arg c "${OP_CHANNEL}" --argjson stamp "${OP_STAMP}"',
      '.operationId as $id|$before|index($id)|not', 'length==1 and .[0].channel==$c and .[0].stamp==$stamp',
      '.incarnation==$stamp.incarnation and .assignments[$channel].threadHybridSince==$stamp.threadHybridSince',
      exact + '  > "${EVIDENCE}/post-${case_name}-unresolved.json"',
    ])) findings.push('pending post lacks independent identity/stamp or exact unresolved observation')
    if (!ordered(hold, [
      '.operations==[$operation] and .stamp==$stamp',
      '.incarnation==$stamp.incarnation and .assignments[$channel].threadHybridSince==$stamp.threadHybridSince',
      exact + '  > "${EVIDENCE}/post-${case_name}-held-unresolved.json"',
    ])) findings.push('post hold lacks exact operation/stamp or unresolved observation')
    // Each composed crash first reaches the guarded pending_post declaration.
    for (const [all, pair] of [
      [ownPost, ['pending_post "recovered-${performed}" "${performed}"', 'post_hold "recovered-${performed}"']],
      [ownPost, ['pending_post "lookup-${problem}" true']], [ownPost, ['pending_post stale-value true']],
      [ownPost, ['pending_post ambiguous true']], [identity, ['pending_post "identity-${reset}" true']],
    ] as const) {
      const start = all.indexOf(pair[0]!), end = all.indexOf('\ncrash', start)
      if (start < 0 || end < 0 || !ordered(all.slice(start, end), pair)) findings.push('missing pending/crash boundary: ' + pair[0])
    }
    const leave = ownPost.slice(ownPost.indexOf('for boundary in before after; do'), ownPost.indexOf('pending_post stale-value true'))
    if (!ordered(leave, [
      'pending_post "leave-${boundary}" true', 'post_hold "leave-${boundary}"',
      'old_channel="${OP_CHANNEL}"; old_stamp="${OP_STAMP}"',
      'no_ack "${leave}"',
      'shared_wait_own_post_state "${KEY[p]}" "${OP_ID}" "${old_channel}" "${old_stamp}" unresolved  > "${EVIDENCE}/leave-before-kill-intent.json"',
      'ack "${leave}"',
      'shared_wait_own_post_state "${KEY[p]}" "${OP_ID}" "${old_channel}" "${old_stamp}" unresolved  > "${EVIDENCE}/leave-after-kill-historical-intent.json"',
      '\ncrash',
    ])) findings.push('leave boundary lacks historical exact observation')
    for (const [all, start, target] of [
      [ownPost, 'pending_post live-hold true', 'post-live-hold-after-receipts.json'],
      [identity, 'pending_post confirmed-unsaved true 25000', 'confirmed-unsaved-before-kill.json'],
    ]) {
      const begin = all.indexOf(start), end = all.indexOf('\ncrash', begin)
      const boundary = all.slice(begin, end)
      if (begin < 0 || end < 0 || !boundary.includes(exact) || !boundary.includes(target)) findings.push('missing fresh unresolved boundary: ' + target)
    }
    const unresolved = clean([source.helper, source.ownPost, source.identity].join('\n')).split('\n')
      .filter(line => line.startsWith('shared_wait_own_post_state ') && line.includes(' unresolved'))
    if (unresolved.length !== 6 || unresolved.some(line => /\|\||;|&&/.test(line))) findings.push('missing or ignored unresolved assertion')
    if (!ordered(clean(fn(source.helper, 'recovery_finish')), [
      'stop_server --stop-bots', 'for who in p q; do snapshot "${who}"; done',
      'if (( $# > 1 )); then "$2"; fi', 'shared_assert_accounting --per-server-run ',
    ]) || !/^recovery_finish 0 assert_chunk_posts$/m.test(source.identity)) findings.push('missing final stopped-worker chunk assertion')
    return findings
  }
  function healthyFindings(source: string): string[] {
    const findings: string[] = [], all = clean(source), notice = clean(fn(source, 'notice_phase')), queued = clean(fn(source, 'wait_queued'))
    if (!ordered(all, ['shared_stub_permission_setup "${ALPHA_DIR}"', 'shared_stub_permission_setup "${BRAVO_DIR}"',
      'RECEIPT_MODE["${ALPHA_KEY}"]=manual', 'RECEIPT_MODE["${BRAVO_KEY}"]=manual', 'start_server --live'])) findings.push('manual hook setup must precede launch')
    if (!ordered(notice, ['shared_stub_notice end ', 'shared_stub_notice ended ', 'RECEIPT_MODE["${key}"]=ordinary',
      'matrix_message "${phase}-trigger"', 'post="$(slack_wait_messages_waiting', 'ts="$(jq -er \'.ts\' <<< "${post}")"',
      'shared_stub_notice resume '])) findings.push('notice lifecycle or independent successful-post root changed')
    if (!ordered(queued, ['EXPECTED_QUEUE_ROWS["${identity}"]="$(shared_delivery_expectation',
      'EXPECTED_INPUTS["${identity}"]="${PUSHED_EVENTS[$2|$3]}"',
      'if [[ "${RECEIPT_MODE[${QUEUE_KEY[$1]}]:-ordinary}" == manual ]]', 'shared_stub_permission receipt'])) findings.push('independent input/acceptance or manual receipt gate changed')
    const other = clean(fn(source, 'other_value_threads'))
    if (!other.includes('[[ ! -e "${SLACK_STATE_DIR}/threads/${THREAD_KEY}.jsonl" ]]') ||
      !other.includes('[[ "$(shared_thread_created "${THREAD_KEY}")" == false ]]') ||
      !ordered(all, ['other_value_threads "strict: other values" "${ALPHA_LABEL}" "${VIA_RECEIVE_ALL_SHARED}" true', 'ALPHA_THREADS=true'])) findings.push('early persona-wide no-file/no-marker evidence changed')
    if (!ordered(all, ['\nrequest_ms="$(printed MEMBERSHIP_REQUEST_TIMEOUT_MS)"',
      '\nslack_stub_inventory_fault alpha \'\' delay "delay_ms=$(( request_ms * 4 / 5 ))"\n',
      '[[ "$(slack_stub_record_count fault-settled "request_id=${request_id}")" == 0 ]]',
      'expect_attempt unverified-refusal',
      '[[ "$(slack_stub_record_count fault-settled "request_id=${request_id}")" == 0 ]]',
      'resolution=delay > /dev/null',
      '\nslack_stub_faults_clear alpha\n'])) findings.push('membership refusal is not bracketed by the delayed successful scan')
    return findings
  }
  test('healthy and recovery consumers retain independent observations and fail-closed boundaries', () => {
    expect(recoveryFindings(recovery)).toEqual([])
    expect(healthyFindings(healthy)).toEqual([])
  })
  test.each([
    ['recovery observer', 'recovery', 'shared_wait_own_post_state "${KEY[p]}" "${OP_ID}" "${OP_CHANNEL}" "${OP_STAMP}" unresolved', ':'],
    ['recovery identity', 'recovery', 'OP_STAMP="$(stamp p "${OP_CHANNEL}")"', 'OP_STAMP=from-own-post'],
    ['historical leave stamp', 'recovery', '"${OP_ID}" "${old_channel}" "${old_stamp}" unresolved', '"${OP_ID}" "${OP_CHANNEL}" "${OP_STAMP}" unresolved'],
    ['final chunk assertion', 'recovery', 'recovery_finish 0 assert_chunk_posts', 'recovery_finish 0'],
    ['manual receipt boundary', 'healthy', 'RECEIPT_MODE["${key}"]=ordinary', ':'],
    ['independent input', 'healthy', 'EXPECTED_INPUTS["${identity}"]="${PUSHED_EVENTS[$2|$3]}"', 'EXPECTED_INPUTS["${identity}"]=queue'],
    ['early marker', 'healthy', '[[ "$(shared_thread_created "${THREAD_KEY}")" == false ]]', 'true'],
    ['unverified scan guard', 'healthy', '[[ "$(slack_stub_record_count fault-settled "request_id=${request_id}")" == 0 ]]', 'true'],
    ['request-deadline delay bound', 'healthy', '"delay_ms=$(( request_ms * 4 / 5 ))"', 'delay_ms=20000'],
    ['printed request deadline', 'healthy', 'request_ms="$(printed MEMBERSHIP_REQUEST_TIMEOUT_MS)"', 'request_ms=20000'],
    ['settled one-shot fault clear', 'healthy', '    slack_stub_faults_clear alpha\n', '    # slack_stub_faults_clear alpha\n'],
  ])('consumer audit detects removed %s in a scratch copy', (_name, kind, needle, replacement) => {
    mkdirSync('/tmp/c9', { recursive: true })
    const root = mkdtempSync('/tmp/c9/consumer-audit-'), path = join(root, 'scenario.sh')
    try {
      let findings: string[]
      if (kind === 'recovery') {
        expect(Object.values(recovery).join('\n')).toContain(needle!)
        const copy = { ...recovery }
        for (const name of ['helper', 'ownPost', 'identity'] as const) {
          const file = join(root, `${name}.sh`)
          writeFileSync(file, copy[name].replaceAll(needle!, replacement!))
          copy[name] = readFileSync(file, 'utf8')
        }
        findings = recoveryFindings(copy)
      } else {
        expect(healthy).toContain(needle!)
        writeFileSync(path, healthy.replaceAll(needle!, replacement!))
        findings = healthyFindings(readFileSync(path, 'utf8'))
      }
      assertNoLeak(findings)
      expect(findings.length).toBeGreaterThan(0)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each([
    'test-46-shared-channel-recovery.sh',
    'test-65-shared-channel-recovery-membership-memory.sh',
    'test-66-shared-channel-recovery-own-post.sh',
    'test-67-shared-channel-recovery-identity-repair.sh',
  ])('CI discovery selects %s by short and complete name with no duplicate script number', async fileName => {
    const ci = await import('../scripts/ci-run.ts')
    const entries = ci.readIntegrationEntries(join(import.meta.dir, '..'))
    expect(entries.ok).toBe(true)
    if (!entries.ok) throw new Error('integration directory unreadable')
    expect(ci.checkScriptNames(entries.value)).toEqual([])
    expect(ci.checkDuplicateNumbers(entries.value)).toEqual([])
    const scripts = ci.scriptListOf(entries.value)
    const shortName = fileName.match(/^test-\d+/)![0]
    const selected = ci.matchScript(shortName, scripts)
    expect(selected?.fileName).toBe(fileName)
    expect(ci.matchScript(fileName, scripts)).toEqual(selected)
    expect(ci.checkDuplicateNumbers([...entries.value, { name: `${shortName}-duplicate.sh`, kind: 'regular' }])).toHaveLength(1)
  })
})

describe('shared MCP client transport, grouping and session evidence', () => {
  mkdirSync('/tmp/c9', { recursive: true })
  const scratch = mkdtempSync('/tmp/c9/mcp-client-audit-')
  const copy = join(scratch, 'stub-mcp-session.ts')
  writeFileSync(copy, readFileSync(join(import.meta.dir, 'integration/fixtures/stub-mcp-session.ts')))
  const source = readFileSync(copy, 'utf8')
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))
  const declarations = source.slice(source.indexOf('function errorCode('), source.indexOf('\nasync function main('))
  const control = source.slice(source.indexOf('  const parent = parentPid()'), source.indexOf('\n  const schedulePoll'))
  const js = ts.transpileModule(`
  const { Client, StreamableHTTPClientTransport, ListRootsRequestSchema,
    AsyncLocalStorage, pathToFileURL, fetch, readFileSync, lstatSync, appendLine, say, setTimeout, clearTimeout } = deps;
  const url = 'http://127.0.0.1/mcp', cwd = '/scratch/persona';
  const requestsPath = 'requests', resultsPath = 'results', sessionsPath = 'sessions', deliveriesPath = 'deliveries';
  const concurrencyPath = 'concurrency';
  const readArguments = argumentsFileReader('/scratch/stub', 'scratchkey');
  const CLIENT_INFO = {name:'scratch-probe',version:'1'}, CHANNEL_NOTIFICATION_METHOD = 'notifications/claude/channel';
  const NEWLINE = 10;
  ${source.match(/^const ROOTS_READY_TIMEOUT_MS = .+$/m)![0]}
  ${source.match(/^const SUBMISSION_BARRIER_TIMEOUT_MS = .+$/m)![0]}
  const parentPid = () => 1, describe = e => e instanceof Error ? e.name + ': ' + e.message : String(e);
  ${declarations}
  ${control}
  return { connect, poll, parseRequest, end, ended,
    bounds: { roots: ROOTS_READY_TIMEOUT_MS, barrier: SUBMISSION_BARRIER_TIMEOUT_MS },
    close: async () => { end(0, 'probe done'); await client?.close(); } };
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const build = new Function('deps', js)
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => { for (const close of cleanups.splice(0)) await close() })

  function deferred<T = void>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(r => { resolve = r })
    return { promise, resolve }
  }

  function rpcResponse(id: number | string, result: object, sid?: string) {
    return Response.json({ jsonrpc: '2.0', id, result }, { headers: sid ? { 'mcp-session-id': sid } : {} })
  }

  function harness(files = new Map<string, string>(), respond?: (message: any, sid: string) => Promise<Response> | Response,
    rootGate?: (sid: string) => Promise<void>, Transport = StreamableHTTPClientTransport) {
    const clock = createFakeClock()
    const starts: Array<{ sid: string; name: string; args: unknown }> = []
    const roots: string[] = [], reads: string[] = [], cancels: string[] = [], logs: string[] = [], closed: string[] = []
    const recordWaiters: Array<{event:string, resolve: (value: any) => void}> = []
    const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
    const observed = (path: string) => (files.get(path) ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line))
    let serial = observed('sessions').filter(x => x.event === 'connected').length
    const appendLine = (path: string, record: any) => {
      files.set(path, (files.get(path) ?? '') + JSON.stringify(record) + '\n')
      for (const waiter of recordWaiters) if (record.event === waiter.event) waiter.resolve(record)
    }
    const toolResponse = (id: number | string, name: string) => {
      const body = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: name }] } }))) },
        pull(controller) { controller.close() },
      })
      const cancel = body.cancel.bind(body)
      body.cancel = (reason?: unknown) => { cancels.push(name); return cancel(reason) }
      const response = new Response(body, { headers: { 'content-type': 'application/json' } })
      const json = response.json.bind(response)
      response.json = () => { reads.push(name); return json() }
      return response
    }
    const fakeFetch = async (_input: unknown, init: RequestInit): Promise<Response> => {
      const headers = new Headers(init.headers), sid = headers.get('mcp-session-id') ?? ''
      if (init.method === 'GET') {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(sid, controller)
            controller.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify({jsonrpc:'2.0',id:'roots-'+sid,method:'roots/list'})}\n\n`))
            init.signal?.addEventListener('abort', () => { closed.push(sid); try { controller.close() } catch {} }, { once: true })
          },
        })
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
      }
      const message = JSON.parse(String(init.body))
      if (message.method === 'initialize') {
        return rpcResponse(message.id, { protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} }, serverInfo: { name: 'scratch-probe', version: '1' } }, `probe-${++serial}`)
      }
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (message.result?.roots) {
        expect(message.result.roots).toEqual([{ uri: 'file:///scratch/persona', name: '/scratch/persona' }])
        await rootGate?.(sid)
        roots.push(sid)
        return new Response(null, { status: 202 })
      }
      if (message.method === 'notifications/cancelled') return new Response(null, { status: 202 })
      if (message.method === 'tools/list') return rpcResponse(message.id, { tools: [] })
      if (message.method !== 'tools/call') throw new Error('unexpected protocol message')
      expect(roots).toContain(sid)
      starts.push({sid, name: message.params.name, args: message.params.arguments})
      let abort!: () => void
      const stopped = new Promise<Response>((_resolve, reject) => {
        abort = () => reject(new Error('fetch aborted'))
        init.signal?.addEventListener('abort', abort, { once: true })
      })
      try {
        return await Promise.race([Promise.resolve(respond ? respond(message, sid) : toolResponse(message.id, message.params.name)), stopped])
      } finally { init.signal?.removeEventListener('abort', abort) }
    }
    const api: {
      connect: (reason: 'start' | 'lost_response' | 'replacement') => Promise<void>; poll: () => Promise<void>; close: () => Promise<void>;
      parseRequest: (value: string) => any; ended: Promise<number>; end: (code: number, reason: string) => void;
      bounds: { roots: number; barrier: number };
    } = build({ Client: MCPClient, StreamableHTTPClientTransport: Transport, ListRootsRequestSchema, AsyncLocalStorage, pathToFileURL,
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
      fetch: fakeFetch, appendLine, say: (line: string) => logs.push(line), readFileSync: (path: string, encoding?: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return encoding ? text : Buffer.from(text)
      },
      // The concurrency control (absent unless a case writes it) reads through the same files.
      lstatSync: (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return { isFile: () => true, size: Buffer.byteLength(text) }
      } })
    cleanups.push(async () => {
      await api.close(); await clock.flush()
      expect(clock.pendingCount()).toBe(0)
      assertNoLeak({ results: observed('results'), sessions: observed('sessions'), logs })
    })
    return { ...api, clock, files, starts, roots, reads, cancels, logs, closed, toolResponse, observed,
      onRecord: (event: string) => new Promise<any>(resolve => recordWaiters.push({event,resolve})),
      write: (requests: unknown[]) => { files.set('requests', requests.map(r => JSON.stringify(r)).join('\n') + '\n') },
      notify: (sid: string, params: object) => streams.get(sid)!.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify({jsonrpc:'2.0',method:'notifications/claude/channel',params})}\n\n`)),
    }
  }

  const request = (id: string, fields: object = {}) => ({id, method:'tools/call', tool:id, arguments:{attempt_id:'retained',intent:'assignment'}, ...fields})
  const turns = async () => { for (let i = 0; i < 80; i++) await Promise.resolve() }
  // Feed real captured client output into test29's actual data-only reader.
  // No integration entrypoint or scenario declaration is executed here.
  function test29Records(command: 'skipped' | 'once', files: Record<string, string>) {
    const consumer = readFileSync(join(import.meta.dir, 'integration/test-29-invited-channels.sh'), 'utf8')
      .match(/cat > "\$\{STUB_RECORDS\}" << 'EOF'\n([\s\S]*?)\nEOF/)?.[1]
    expect(consumer).toBeDefined()
    const root = mkdtempSync(join(scratch, 'records-')), reader = join(root, 'reader.py')
    try {
      writeFileSync(reader, consumer!)
      for (const [name, bytes] of Object.entries(files)) writeFileSync(join(root, name), bytes)
      const args = command === 'skipped' ? ['log', 'ids'] : ['requests', 'results']
      const child = spawnSync('python3', [reader, command, ...args.map(name => join(root, name))], {
        encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['python3'] }),
      })
      assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
      return child.status
    } finally { rmSync(root, { recursive: true, force: true }) }
  }

  test('ordinary requests remain serial, preserve line shapes, and retain skip state across a new client', async () => {
    const first = deferred<Response>()
    const h = harness(undefined, m => m.params.name === 'first' ? first.promise : h.toolResponse(m.id, m.params.name))
    await h.connect('start')
    h.write([request('first'), request('second')])
    const pending = h.poll(); await turns()
    expect(h.starts.map(x => x.name)).toEqual(['first']); expect(h.observed('results')).toEqual([])
    first.resolve(h.toolResponse(1, 'first')); await pending
    expect(h.starts.map(x => x.name)).toEqual(['first','second'])
    expect(h.observed('results')).toEqual([{id:'first',isError:false,text:'first'}, {id:'second',isError:false,text:'second'}])
    h.notify('probe-1', {content:'unchanged',meta:{via:'thread'}}); await turns()
    expect(h.observed('deliveries')).toEqual([{content:'unchanged',meta:{via:'thread'}}])
    await h.close()
    const restart = harness(h.files)
    await restart.connect('start'); await restart.poll()
    expect(restart.starts).toEqual([])
    expect(restart.observed('sessions').filter((x: any) => x.event === 'connected')).toHaveLength(2)
    expect(test29Records('skipped', { log: restart.logs.join('\n'), ids: 'first\nsecond\n' })).toBe(0)
    expect(test29Records('skipped', { log: restart.logs.filter(line => !line.includes('request second ')).join('\n'), ids: 'first\nsecond\n' })).toBe(1)
    expect(restart.observed('results')).toEqual([{id:'first',isError:false,text:'first'}, {id:'second',isError:false,text:'second'}])
    expect(test29Records('once', { requests: h.files.get('requests')!, results: h.files.get('results')! })).toBe(0)
    expect(test29Records('once', { requests: h.files.get('requests')!, results: h.files.get('results')! + h.files.get('results')! })).toBe(1)
  })

  test('same-poll groups start all members before an answer and await all before the next batch', async () => {
    const a = deferred<Response>(), b = deferred<Response>()
    const h = harness(undefined, m => m.params.name === 'a' ? a.promise : m.params.name === 'b' ? b.promise : h.toolResponse(m.id, m.params.name))
    await h.connect('start')
    h.write([request('a',{group:'together'}), request('later'), request('b',{group:'together'}), request('a',{group:'together'})])
    const pending = h.poll(); await turns()
    expect(h.starts.map(x=>x.name)).toEqual(['a','b']); expect(h.observed('results')).toEqual([])
    b.resolve(h.toolResponse(2,'b')); await turns()
    expect(h.starts.map(x=>x.name)).toEqual(['a','b'])
    a.resolve(h.toolResponse(1,'a')); await pending
    expect(h.starts.map(x=>x.name)).toEqual(['a','b','later'])
    expect(h.observed('results').map((x:any)=>x.id).sort()).toEqual(['a','b','later'])
    expect(h.logs.some(line => /request a .*scheduled.*not run/.test(line))).toBe(true)
    expect(test29Records('skipped', { log: h.logs.join('\n'), ids: 'a\n' })).toBe(1)
  })

  test('loss cancels an unread response and retry in the same poll uses a fresh roots-acknowledged session', async () => {
    const gate = deferred(), entered = deferred()
    const h = harness(undefined, undefined, sid => {
      if (sid === 'probe-2') { entered.resolve(); return gate.promise }
      return Promise.resolve()
    })
    await h.connect('start')
    h.write([request('lost',{lose_response:true}), request('retry',{arguments:{attempt_id:'retained',intent:'retry'}})])
    const pending = h.poll(); await entered.promise
    expect(h.starts.map(x=>x.name)).toEqual(['lost'])
    expect(h.reads).toEqual([])
    expect(h.cancels).toEqual(['lost'])
    expect(h.observed('results')).toEqual([{id:'lost',isError:true,text:'',status:'lost',session_id:'probe-1'}])
    gate.resolve(); await pending
    expect(h.starts).toEqual([
      {sid:'probe-1',name:'lost',args:{attempt_id:'retained',intent:'assignment'}},
      {sid:'probe-2',name:'retry',args:{attempt_id:'retained',intent:'retry'}},
    ])
    expect(h.reads).toEqual(['retry'])
    expect(h.observed('results')[1]).toEqual({id:'retry',isError:false,text:'retry'})
    expect(h.observed('sessions').filter((x:any)=>x.event === 'connected').map((x:any)=>x.reason)).toEqual(['start','lost_response'])
    expect(h.observed('sessions').filter((x:any)=>x.event === 'request').map((x:any)=>[x.id,x.session_id])).toEqual([['lost','probe-1'],['retry','probe-2']])
    await h.close()
    const restarted = harness(h.files)
    await restarted.connect('start'); await restarted.poll()
    expect(restarted.starts).toEqual([])
  })

  test('closing a lost-response group answers every in-flight member once and continues on the new session', async () => {
    const never = deferred<Response>()
    const h = harness(undefined, m => m.params.name === 'peer' ? never.promise : h.toolResponse(m.id,m.params.name))
    await h.connect('start')
    h.write([request('lose',{group:'g',lose_response:true}),request('peer',{group:'g'}),request('next')])
    await h.poll()
    expect(h.starts.map(x=>[x.name,x.sid])).toEqual([['lose','probe-1'],['peer','probe-1'],['next','probe-2']])
    const results = h.observed('results')
    expect(results).toHaveLength(3)
    expect(results.find((x:any)=>x.id==='lose').status).toBe('lost')
    expect(results.find((x:any)=>x.id==='peer')).toMatchObject({isError:true,text:'',error:expect.any(String)})
    expect(results.find((x:any)=>x.id==='next')).toEqual({id:'next',isError:false,text:'next'})
  })

  test('failure before response headers is an error, never a claimed response loss', async () => {
    const h = harness(undefined, () => { throw new Error('fixture pre-headers disconnect') })
    await h.connect('start'); h.write([request('failed',{lose_response:true})]); await h.poll()
    expect(h.observed('results')).toEqual([{id:'failed',isError:true,text:'',error:expect.stringContaining('fixture pre-headers disconnect')}])
    expect(h.observed('sessions').filter((x:any)=>x.event === 'connected')).toHaveLength(1)
  })

  test('two already received responses lost together each retain their loss marker', async () => {
    const h = harness(); await h.connect('start')
    h.write([request('loss-a',{group:'g',lose_response:true}),request('loss-b',{group:'g',lose_response:true})])
    await h.poll()
    expect(h.reads).toEqual([])
    expect(h.cancels).toEqual(['loss-a','loss-b'])
    expect(h.observed('results').map((x:any)=>[x.id,x.status])).toEqual([['loss-a','lost'],['loss-b','lost']])
    expect(h.observed('sessions').filter((x:any)=>x.event==='connected')).toHaveLength(2)
  })

  test('incomplete lines wait for a later poll and groups never include unread partial members', async () => {
    const h = harness(); await h.connect('start')
    h.files.set('requests', JSON.stringify(request('one',{group:'g'}))+'\n'+JSON.stringify(request('two',{group:'g'})))
    await h.poll(); expect(h.starts.map(x=>x.name)).toEqual(['one'])
    h.files.set('requests',h.files.get('requests')+'\n'); await h.poll()
    expect(h.starts.map(x=>x.name)).toEqual(['one','two'])
    for (const fields of [{group:''},{group:1},{lose_response:'true'},{method:'tools/list',lose_response:false}]) {
      expect(h.parseRequest(JSON.stringify(request('invalid',fields)))).toHaveProperty('invalid')
    }
  })

  const pairRequest = (id: string, role: 'stale' | 'replacement', fields: object = {}) => request(id, {
    group: 'replacement-pair',
    arguments: {attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'assignment',_stub_session:role},
    ...fields,
  })

  test('two real SDK transports retain roots and one barrier, refuse stale HTTP without retry and keep the replacement', async () => {
    const rootsGate = deferred(), rootsEntered = deferred(), stale = deferred<Response>(), current = deferred<Response>()
    const h = harness(undefined, (message, sid) => message.params.name === 'old' ? stale.promise :
      message.params.name === 'new' ? current.promise : h.toolResponse(message.id, message.params.name),
      sid => { if (sid === 'probe-2') { rootsEntered.resolve(); return rootsGate.promise }; return Promise.resolve() })
    await h.connect('start')
    h.write([pairRequest('old','stale'), pairRequest('new','replacement'), request('historical', {
      arguments:{attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'retry'},
    })])
    const pending = h.poll(); await rootsEntered.promise
    expect(h.starts).toEqual([])
    expect(h.closed).toEqual([])
    rootsGate.resolve(); await turns()
    expect(h.roots).toEqual(['probe-1','probe-2'])
    expect(h.starts.map(x=>[x.name,x.sid])).toEqual([['old','probe-1'],['new','probe-2']])
    for (const start of h.starts) expect(start.args).toEqual({attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'assignment'})
    const events = h.observed('sessions')
    expect(events.filter((x:any)=>x.event==='connected').map((x:any)=>x.reason)).toEqual(['start','replacement'])
    expect(events.filter((x:any)=>x.event==='submission_ready').map((x:any)=>[x.id,x.session_id])).toEqual([['old','probe-1'],['new','probe-2']])
    const barrier = events.find((x:any)=>x.event==='submission_barrier')
    expect(barrier.requests.map((x:any)=>[x.id,x.session_id,x.session_role])).toEqual([['old','probe-1','stale'],['new','probe-2','replacement']])
    const starts = events.filter((x:any)=>x.event==='http_start')
    expect(starts.map((x:any)=>x.in_flight)).toEqual([['old'],['old','new']])
    expect(events.indexOf(barrier)).toBeLessThan(events.indexOf(starts[0]))
    expect(h.observed('results')).toEqual([])
    stale.resolve(new Response('stale transport refused', {status:404})); await turns()
    expect(h.starts.map(x=>x.name)).toEqual(['old','new'])
    expect(h.observed('results')).toEqual([{id:'old',isError:true,text:'',error:expect.stringContaining('stale transport refused'),group:'replacement-pair',session_id:'probe-1',session_role:'stale'}])
    expect(h.closed).toEqual([])
    current.resolve(h.toolResponse(1,'new')); await pending
    expect(h.closed).toEqual(['probe-1'])
    expect(h.starts.map(x=>[x.name,x.sid])).toEqual([['old','probe-1'],['new','probe-2'],['historical','probe-2']])
    expect(h.starts[2].args).toEqual({attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'retry'})
    expect(h.observed('results')[1]).toEqual({id:'new',isError:false,text:'new',group:'replacement-pair',session_id:'probe-2',session_role:'replacement'})
    expect(h.observed('results')[2]).toEqual({id:'historical',isError:false,text:'historical'})
    expect(h.observed('sessions').filter((x:any)=>x.event==='http_headers').map((x:any)=>[x.id,x.http_status])).toEqual([['old',404],['new',200]])
    expect(h.observed('sessions').filter((x:any)=>x.event==='submission_aborted')).toEqual([])
    await h.close()
    const restarted = harness(h.files); await restarted.connect('start'); await restarted.poll()
    expect(restarted.starts).toEqual([])
    expect(restarted.roots).toEqual(['probe-3'])
  })

  test('role selection follows the opt-in arguments in either file order and preserves retry intent', async () => {
    const h = harness()
    await h.connect('start')
    h.write([pairRequest('new-first','replacement'), pairRequest('old-second','stale',{
      arguments:{attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'retry',_stub_session:'stale'},
    })])
    await h.poll()
    expect(h.starts.map(x=>[x.name,x.sid])).toEqual([['new-first','probe-2'],['old-second','probe-1']])
    expect(h.starts[1].args).toEqual({attempt_id:'retained',channel:'CEXAMPLE',delivery:'thread_hybrid',intent:'retry'})
    expect(h.observed('sessions').find((x:any)=>x.event==='http_start' && x.id==='old-second').in_flight).toEqual(['new-first','old-second'])
    expect(h.closed).toEqual(['probe-1'])
  })

  test('bad pair composition sends no calls, opens no replacement and answers each unique request once', async () => {
    for (const batch of [
      [pairRequest('one','stale')],
      [pairRequest('one','stale',{group:undefined}),pairRequest('two','replacement',{group:undefined})],
      [pairRequest('one','stale'),pairRequest('two','stale')],
      [pairRequest('one','stale'),pairRequest('two','replacement'),request('extra',{group:'replacement-pair'})],
      [pairRequest('one','stale',{lose_response:true}),pairRequest('two','replacement')],
      [pairRequest('one','stale'),{id:'two',method:'tools/list',group:'replacement-pair'}],
    ]) {
      const h=harness(); await h.connect('start'); h.write(batch); await h.poll()
      expect(h.starts).toEqual([])
      expect(h.roots).toEqual(['probe-1'])
      expect(h.observed('results').map((x:any)=>x.id)).toEqual(batch.map(x=>x.id))
      for (const result of h.observed('results')) expect(result).toMatchObject({isError:true,text:'',error:expect.stringContaining('session replacement needs')})
      await h.close()
    }
    const h = harness()
    for (const role of [null,true,{},'', 'current']) expect(h.parseRequest(JSON.stringify(request('bad',{arguments:{_stub_session:role}})))).toHaveProperty('invalid')
  })

  test('transport failure before either fetch releases no peer and records a failed barrier, never overlap', async () => {
    class RefusingTransport extends StreamableHTTPClientTransport {
      async send(message: any, options?: any) {
        if (message.method==='tools/call' && this.sessionId==='probe-1') throw new Error('probe refuses before fetch')
        return super.send(message, options)
      }
    }
    const h=harness(undefined,undefined,undefined,RefusingTransport)
    await h.connect('start'); h.write([pairRequest('old','stale'),pairRequest('new','replacement'),request('later')]); await h.poll()
    expect(h.starts.map(x=>[x.name,x.sid])).toEqual([['later','probe-2']])
    const events=h.observed('sessions')
    expect(events.filter((x:any)=>x.event==='submission_barrier' || x.event==='http_start')).toEqual([])
    expect(events.filter((x:any)=>x.event==='submission_aborted')).toHaveLength(1)
    expect(h.observed('results').slice(0,2).every((x:any)=>x.isError && x.error && x.text==='')).toBe(true)
    expect(h.closed).toEqual(['probe-1'])
  })

  test('a missing submission is bounded and late arrival cannot send after the barrier aborts', async () => {
    const hold=deferred()
    class DelayedTransport extends StreamableHTTPClientTransport {
      async send(message: any, options?: any) {
        if (message.method==='tools/call' && this.sessionId==='probe-1') await hold.promise
        return super.send(message, options)
      }
    }
    const h=harness(undefined,undefined,undefined,DelayedTransport)
    await h.connect('start'); h.write([pairRequest('old','stale'),pairRequest('new','replacement')])
    const ready=h.onRecord('submission_ready'), aborted=h.onRecord('submission_aborted'), pending=h.poll()
    await ready
    await h.clock.advance(h.bounds.barrier - 1)
    expect(h.observed('sessions').filter((x:any)=>x.event==='submission_aborted')).toEqual([])
    expect(h.starts).toEqual([])
    await h.clock.advance(1)
    expect((await aborted).error).toBe('paired SDK submission timed out')
    expect(h.starts).toEqual([])
    hold.resolve(); await pending
    expect(h.starts).toEqual([])
    expect(h.observed('sessions').filter((x:any)=>x.event==='submission_barrier')).toEqual([])
    expect(h.observed('results')).toHaveLength(2)
    for (const result of h.observed('results')) expect(result).toMatchObject({isError:true,text:'',error:expect.stringContaining('paired SDK submission timed out')})
  })

  test('replacement roots failure reports no submitted pair and keeps the gate failed', async () => {
    const rootsFailed=deferred()
    const h=harness(undefined,undefined, async sid => { if(sid==='probe-2') { rootsFailed.resolve(); throw new Error('probe roots reply refused') } })
    await h.connect('start'); h.write([pairRequest('old','stale'),pairRequest('new','replacement')])
    const pending=h.poll()
    await rootsFailed.promise
    await h.clock.advance(h.bounds.roots - 1)
    expect(h.observed('results')).toEqual([])
    expect(h.starts).toEqual([])
    await h.clock.advance(1)
    await pending
    expect(await h.ended).toBe(1)
    expect(h.starts).toEqual([])
    expect(h.observed('sessions').filter((x:any)=>x.event==='submission_barrier')).toEqual([])
    expect(h.observed('results')).toHaveLength(2)
    expect(h.closed).toContain('probe-1')
  })
})


// Only extracted declarations and the standalone data collector run here.
// No integration setup, AD, native agent, MCP or real tmux server is started.
describe('test-66 phase-12 reconnect diagnostic', () => {
  const lib = readFileSync(join(import.meta.dir, 'integration/lib/shared-channel-recovery.sh'), 'utf8')
  const entry = readFileSync(join(import.meta.dir, 'integration/test-66-shared-channel-recovery-own-post.sh'), 'utf8')
  const capture = join(import.meta.dir, 'integration/fixtures/recovery-reconnect-diagnostic.sh')
  const hook = lib.match(/^recovery_phase12_reconnect_diagnostic\(\) \{\n[\s\S]*?^\}/m)![0]
  const script = 'test-66-shared-channel-recovery-own-post.sh'
  const permissionEntry = readFileSync(join(import.meta.dir, 'integration/test-29-invited-channels.sh'), 'utf8')
  const permissionScript = 'test-29-invited-channels.sh'
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cscb-reconnect-diag-'))
    for (const dir of ['state', 'p', 'q', 'stub', 'results']) mkdirSync(join(root, dir))
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  test('passing wait is inert; only the phase-12 wait is armed before cleanup', () => {
    expect(lib).toContain('on_before_cleanup recovery_phase12_reconnect_diagnostic')
    const armed = entry.match(/    RECOVERY_PHASE12_RECONNECT_WAIT=1\n([\s\S]*?)    RECOVERY_PHASE12_RECONNECT_WAIT=0/g)
    expect(armed).toHaveLength(1)
    expect(armed![0]).toContain("'restarted worker did not reconnect'\n")
    expect(entry.indexOf(armed![0]!)).toBeLessThan(entry.indexOf('# Phase 13:'))
    writeFileSync(join(root, 'ci-image'), '')
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc', `${hook}
# A capture attempt would leave a visible marker even though failures are ignored.
timeout() { printf unexpected-capture; return 1; }
TEST_NAME=test-66-shared-channel-recovery-own-post
SCENARIO_ROOT="$FIXTURE_ROOT"
recovery_phase12_reconnect_diagnostic --test-only-fixture "$FIXTURE_ROOT"
# Execute the entrypoint's actual arm/wait/disarm span with a passing wait.
session_connected() { printf connection; }
persona_ref() { printf persona; }
wait_for_count() { :; }
declare -A NAME=([p]=fixture)
connected=0 START_WAIT_S=1
${armed![0]}
recovery_phase12_reconnect_diagnostic --test-only-fixture "$FIXTURE_ROOT"
RECOVERY_PHASE12_RECONNECT_WAIT=1 TEST_NAME=test-65-shared-channel-recovery-authority
recovery_phase12_reconnect_diagnostic --test-only-fixture "$FIXTURE_ROOT"
printf inert`], { encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: [], extras: { FIXTURE_ROOT: root } }) })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('inert')
    expect(result.stderr).toBe('')
    expect(readdirSync(join(root, 'results'))).toEqual([])
  })

  test.each([script, permissionScript])('%s standalone capture keeps optional old-stub logs, redacts secrets and caps server tail', (script) => {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'reconnect-diagnostic')
    const log = Array.from({ length: 90 }, (_, n) => `mcp-line-${n}`).join('\n') + '\n' + secret + '\n'
    writeFileSync(join(root, 'stub/stub-mcp-session.log'), log)
    writeFileSync(join(root, 'p/stub-mcp-session.log'), log)
    writeFileSync(join(root, 'q/stub-mcp-session.log'), log)
    writeFileSync(join(root, 'state/server.log'), 'discarded-server-head\n' +
      'safe-server-line\n'.repeat(140000) + `https://capture.invalid/?ticket=${secret}\n` + secret + '\nserver-tail\n')
    const run = () => spawnSync('/bin/bash', [capture, root, join(root, 'state'), join(root, 'p'), join(root, 'q'),
      join(root, 'stub'), join(root, 'results'), script, ''], {
      encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['python3'] }),
    })
    const first = run()
    expect(first.status).toBe(0)
    expect(first.stderr).toBe('')
    const path = join(root, 'results', `${script}.diag-1.txt`)
    expect(first.stdout).toBe(`reconnect diagnostic: ${path}\n`)
    const text = readFileSync(path, 'utf8')
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(Buffer.byteLength(text)).toBeGreaterThan(2 * 1024 * 1024 - 500)
    expect(text).toContain('[no live scenario tmux server record]')
    expect(text).toContain('stub-claude-exits.jsonl (optional) ---\n[absent or unreadable]')
    expect(text).toContain('no live scenario tmux server record or executable')
    expect(text).toContain('truncated from head')
    expect(text).not.toContain('discarded-server-head')
    expect(text).toContain('server-tail')
    for (const persona of ['persona p', 'persona q', 'shared stub bin: p and q']) {
      expect(text).toContain(`${persona} stub-mcp-session.log (last 80 lines)`)
    }
    expect(text).not.toContain('mcp-line-10\n')
    expect(text).toContain('mcp-line-11\n')
    expect(text).toContain('mcp-line-89\n')
    assertNoLeak({ text, stdout: first.stdout, stderr: first.stderr })
    // Full server logs fit unchanged (aside from redaction), and an absent
    // pre-journal stub needs no special route or input-control behavior.
    writeFileSync(join(root, 'state/server.log'), 'whole-server-start\nwhole-server-end\n')
    const second = run()
    expect(second.status).toBe(0)
    expect(readFileSync(path, 'utf8')).toBe(text)
    const next = readFileSync(join(root, 'results', `${script}.diag-2.txt`), 'utf8')
    expect(next).toContain('whole-server-start\nwhole-server-end\n')
    expect(next).not.toContain('[truncated from head')
    expect(next).not.toContain('[server.log truncated')
    assertNoLeak({ next, stdout: second.stdout, stderr: second.stderr })
    // A token cut by the read window must not leave its suffix behind.
    writeFileSync(join(root, 'state/server.log'), secret + 'z'.repeat(2 * 1024 * 1024) + '\nserver-tail\n')
    const third = run()
    expect(third.status).toBe(0)
    const cut = readFileSync(join(root, 'results', `${script}.diag-3.txt`), 'utf8')
    expect(cut).toContain('partial first line discarded')
    expect(cut).toContain('server-tail')
    assertNoLeak({ cut, stdout: third.stdout, stderr: third.stderr })
  })

  const discoveryProbe = String.raw`from pathlib import Path
import json, signal, subprocess, sys, time
root, capture = map(Path, sys.argv[1:3])
for name in ('state', 'p', 'q', 'stub', 'results', 'tmux'):
    (root / name).mkdir(exist_ok=True)
worker = root / 'claude'
worker.write_text('#!/usr/bin/env bash\nIFS=" " read -r pid rest < /proc/self/stat\nprintf "%s\\n" "$pid"\nIFS= read -r _\n')
worker.chmod(0o700)
server_code = '''from pathlib import Path
import json,signal,subprocess,sys
children = []
def stop(*args): raise SystemExit(0)
signal.signal(signal.SIGTERM, stop)
try:
    child = subprocess.Popen([sys.argv[1]], cwd=sys.argv[2], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    children.append(child)
    worker_pid = child.stdout.readline().strip()
    raw = Path('/proc/self/stat').read_text()
    identity = {'server':raw.split()[0], 'start':raw.rsplit(') ',1)[1].split()[19], 'worker':worker_pid}
    if sys.argv[3] == 'outer':
        nested = subprocess.Popen([sys.executable, '-u', '-c', sys.argv[4], sys.argv[1], sys.argv[2], 'inner'], cwd=sys.argv[5], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        children.append(nested)
        nested_identity = json.loads(nested.stdout.readline())
        identity.update(nested=nested_identity['server'], nested_worker=nested_identity['worker'])
    print(json.dumps(identity), flush=True)
    sys.stdin.read(1)
finally:
    for child in children: child.stdin.close()
    for child in children:
        try: child.wait(timeout=1)
        except subprocess.TimeoutExpired: child.kill(); child.wait()
'''
server = outsider = None
def stop(*args): raise SystemExit(1)
signal.signal(signal.SIGTERM, stop)
try:
    server = subprocess.Popen([sys.executable, '-u', '-c', server_code, str(worker), str(root / 'p'), 'outer', server_code, str(root / 'q')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    identity = json.loads(server.stdout.readline())
    outsider = subprocess.Popen([str(worker)], cwd=root / 'p', stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    outside_pid = outsider.stdout.readline().strip()
    comm = (Path('/proc') / identity['worker'] / 'comm').read_text().strip()
    assert comm == 'bash', comm
    tmux = root / 'fake-tmux'
    tmux.write_text('#!/bin/bash\nif [[ "$3" == list-sessions ]]; then printf "probe_session\\n"; else printf "probe_session\\t' + identity['worker'] + '\\n"; fi\nprintf "%s\\n" "$@" >> "' + str(root / 'tmux-query') + '"\n')
    tmux.chmod(0o700)
    (root / 'state/server.log').write_text('full-server-begin\nfull-server-end\n')
    (root / 'stub/stub-mcp-session.log').write_text('shared fake MCP log\n')
    record = root / 'harness-tmux'
    valid = identity['server'] + '\t' + identity['start'] + '\t' + str(root / 'tmux/default') + '\n'
    record.write_text(valid)
    def collect(number):
        start = time.monotonic()
        run = subprocess.run(['/bin/bash', str(capture), str(root), str(root / 'state'), str(root / 'p'), str(root / 'q'), str(root / 'stub'), str(root / 'results'), 'test-66-shared-channel-recovery-own-post.sh', str(tmux)], capture_output=True, text=True, timeout=1.5)
        assert run.returncode == 0 and not run.stderr, (run.returncode, run.stderr)
        text = (root / 'results' / ('test-66-shared-channel-recovery-own-post.sh.diag-' + str(number) + '.txt')).read_text()
        print(run.stdout, end='')
        print('elapsed_s=' + str(round(time.monotonic()-start,6)))
        print(text)
        return text
    print('server=' + identity['server'] + ' start_ticks=' + identity['start'] + ' worker=' + identity['worker'] + ' comm=' + comm + ' same-cwd-outsider=' + outside_pid)
    text = collect(1)
    expected_roots = 'roots=' + json.dumps(sorted([identity['worker'], identity['nested']], key=int))
    assert expected_roots in text, 'interpreter-backed worker missing from roots or descendant chosen as another root'
    assert 'pid=' + identity['nested_worker'] + ' comm=\"bash\"' in text, 'nested child omitted from topmost root subtree'
    assert 'pid=' + identity['worker'] + ' comm="bash"' in text
    assert 'pane=probe_session' in text
    assert 'pid=' + outside_pid + ' comm=' not in text
    assert (root / 'tmux-query').read_text().splitlines() == ['-S', str(root / 'tmux/default'), 'list-sessions', '-F', '#{session_name}', '-S', str(root / 'tmux/default'), 'list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}']
    # Pane metadata is observation only, never a discovery input.
    original_tmux = tmux.read_text()
    tmux.write_text(original_tmux.replace(identity['worker'], '999999999'))
    mismatch = collect(2)
    assert expected_roots in mismatch and 'pane=probe_session' not in mismatch
    assert 'probe_session\t999999999' in mismatch
    tmux.write_text(original_tmux)
    queries = (root / 'tmux-query').read_text()
    variants = [None, 'malformed\n', identity['server']+'\t'+str(int(identity['start'])+1)+'\t'+str(root/'tmux/default')+'\n', identity['server']+'\t'+identity['start']+'\t'+str(root/'outside-socket')+'\n', identity['server']+'\t'+identity['start']+'\t'+str(root/'tmux/../outside-socket')+'\n']
    for number, value in enumerate(variants, 3):
        if value is None: record.unlink()
        else: record.write_text(value)
        missing = collect(number)
        assert 'roots=[]\n[no live scenario tmux server record]' in missing
    assert (root / 'tmux-query').read_text() == queries, 'invalid records queried tmux'
    print('PASS: env-bash script discovered, same-cwd outsider excluded, pane marked; topmost roots retain descendants; pane disagreement is observation only; missing/malformed/stale/outside/traversal records fail closed.')
finally:
    if outsider is not None:
        outsider.stdin.close()
        try: outsider.wait(timeout=1)
        except subprocess.TimeoutExpired: outsider.kill(); outsider.wait()
    if server is not None:
        server.stdin.close()
        try: server.wait(timeout=2)
        except subprocess.TimeoutExpired: server.terminate(); server.wait(timeout=2)
`

  test('R14-F1 env-bash worker requires live scenario ancestry and gets its pane mark', () => {
    const probe = discoveryProbe
    const result = spawnSync('/usr/bin/python3', ['-c', probe, root, capture], {
      encoding: 'utf8', timeout: 4000, env: hostSafeChildEnv(root, { tools: ['bash', 'env'] }),
    })
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('comm=bash')
    expect(result.stdout).toContain('PASS: env-bash script discovered')
  })

  function sharedModeSetup(activeEntry = entry): string {
    const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    const setup = scenario.match(/^if \[\[ "\$\{TEST_NAME\}" == \*-fmk-\* \]\]; then\n[\s\S]*?^fi/m)![0]
    const name = activeEntry.match(/^TEST_NAME=.+$/m)![0]
    const initialMode = scenario.match(/^SCENARIO_FMK=0$/m)![0]
    return `${name}\n${initialMode}\nunset SCENARIO_REAL_TMUX SCENARIO_HOME SCENARIO_AD_START
_scenario_fmk_setup() { printf unexpected-fmk; return 1; }
fail() { printf 'setup-failed\n'; exit 1; }
${setup}
printf 'setup: fmk=%s real_tmux=%s home=%s\n' "$SCENARIO_FMK" "\${SCENARIO_REAL_TMUX-unset}" "\${SCENARIO_HOME-unset}"
`
  }

  test('R14b-F1 shared test-66 setup gates the real hook before any host capture', () => {
    const mode = sharedModeSetup(entry)
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc', `${mode}
${hook}
RECOVERY_PHASE12_RECONNECT_WAIT=1
SCENARIO_ROOT="$FIXTURE_ROOT" SLACK_STATE_DIR="$FIXTURE_ROOT/state" STUB_BIN="$FIXTURE_ROOT/stub" FIXTURES="$FIXTURE_ROOT"
declare -A WORK=([p]="$FIXTURE_ROOT/p" [q]="$FIXTURE_ROOT/q")
timeout() { printf unexpected-capture; }
recovery_phase12_reconnect_diagnostic --test-only-fixture "$FIXTURE_ROOT"`], {
      encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: [], extras: { FIXTURE_ROOT: root } }),
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('setup: fmk=0 real_tmux=unset home=unset\n')
  })

  test.each([script, permissionScript])('%s real shared-mode hook discovers bash on the CI default socket', (script) => {
    const isPermission = script === permissionScript
    const activeEntry = isPermission ? permissionEntry : entry
    const activeHook = isPermission ? permissionEntry.match(/^permission_failure_diagnostic\(\) \{\n[\s\S]*?^\}/m)![0] : hook
    const caller = join(root, 'call-hook.sh')
    writeFileSync(caller, `#!/bin/bash
set -euo pipefail
${sharedModeSetup(activeEntry)}
${activeHook}
RECOVERY_PHASE12_RECONNECT_WAIT=1 PERMISSION_PHASE_WAIT=1
SCENARIO_ROOT="$1" SLACK_STATE_DIR="$1/state" STUB_BIN="$1/stub" FIXTURES="$2"
declare -A WORK=([p]="$1/p" [q]="$1/q")
ALPHA_DIR="$1/p" BRAVO_DIR="$1/q"
${isPermission ? 'permission_failure_diagnostic' : 'recovery_phase12_reconnect_diagnostic'} --test-only-fixture "$1"
`)
    const sharedChecks = String.raw`    # The shell file embeds scenario.sh's actual mode decision and the actual
    # registered hook declaration. Only its explicit fixture argument changes
    # the image marker, tmux executable and result destination for this control.
    record.unlink()
    marker = root / 'ci-image'
    answer = root / 'server-answer'
    tmux.write_text('#!/bin/bash\n'
        'printf "%s\\n" "$@" >> "' + str(root / 'tmux-query') + '"\n'
        'if [[ "$1" == list-sessions && "$3" == "#{pid}" ]]; then\n'
        ' IFS= read -r answer < "' + str(answer) + '"\n'
        ' case "$answer" in\n'
        '  one) printf "' + identity['server'] + '\\n' + identity['server'] + '\\n" ;;\n'
        '  zero) : ;;\n'
        '  two) printf "' + identity['server'] + '\\n999999999\\n" ;;\n'
        '  fail) exit 3 ;;\n'
        ' esac\n'
        'elif [[ "$1" == list-sessions || "$3" == list-sessions ]]; then printf "probe_session\\n"\n'
        'else printf "probe_session\\t' + identity['worker'] + '\\n"; fi\n')
    def hook_collect(server_answer, gate=True, saved_record=None):
        if saved_record is None:
            if record.exists(): record.unlink()
        else:
            record.write_text(saved_record)
        if gate: marker.touch()
        elif marker.exists(): marker.unlink()
        answer.write_text(server_answer + '\n')
        before = set((root / 'results').iterdir())
        queries = (root / 'tmux-query').read_text()
        run = subprocess.run(['/bin/bash', sys.argv[3], str(root), str(capture.parent)], capture_output=True, text=True, timeout=1.5)
${isPermission ? `        if gate:
            assert run.stderr.startswith('reconnect diagnostic: ') and len(run.stderr.splitlines()) == 1, run.stderr
            run.stdout += run.stderr
            run.stderr = ''` : ''}
        assert run.returncode == 0 and not run.stderr, (run.returncode, run.stderr)
        assert run.stdout.startswith('setup: fmk=0 real_tmux=unset home=unset\n'), run.stdout
        created = set((root / 'results').iterdir()) - before
        if not gate:
            assert not created and run.stdout == 'setup: fmk=0 real_tmux=unset home=unset\n'
            assert (root / 'tmux-query').read_text() == queries
            print('PASS: absent CI marker leaves the real shared-mode hook inert')
            return ''
        assert len(created) == 1, 'shared-mode hook did not retain a capture'
        text = created.pop().read_text()
        print(run.stdout, end='')
        print(text)
        return text
    hook_collect('one', gate=False)
    shared = hook_collect('one')
    assert 'identity=ci-default-socket\n' in shared and expected_roots in shared
    assert 'pid=' + identity['worker'] + ' comm="bash"' in shared and 'pane=probe_session' in shared
    assert 'pid=' + outside_pid + ' comm=' not in shared
    # Exactly these three query shapes, on the inherited default socket; no
    # -S guess, start command, AD call or other server is queried.
    queried = (root / 'tmux-query').read_text().splitlines()
    assert queried[-10:] == ['list-sessions', '-F', '#{pid}', 'list-sessions', '-F', '#{session_name}', 'list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}']
    for bad in ('zero', 'two', 'fail'):
        refused = hook_collect(bad)
        assert 'identity=ci-default-socket\n' in refused and 'roots=[]\n' in refused
        assert ('[ci default socket needs one server PID]' if bad != 'fail' else '[ci default socket server query failed]') in refused
    saved = hook_collect('fail', saved_record=valid)
    assert 'identity=harness-record\n' in saved and expected_roots in saved
    invalid = hook_collect('one', saved_record='malformed\n')
    assert 'identity=harness-record\n' in invalid and 'roots=[]\n[no live scenario tmux server record]' in invalid
    print('PASS: actual shared-mode setup finds bash through ci-default-socket; absent gate is inert; zero/two/failed server answers refuse; valid record wins and invalid record never falls back.')
`
    const probe = discoveryProbe.replace("    print('PASS: env-bash script discovered", sharedChecks + "    print('PASS: env-bash script discovered")
    const result = spawnSync('/usr/bin/python3', ['-c', probe, root, capture, caller], {
      encoding: 'utf8', timeout: 4000, env: hostSafeChildEnv(root, { tools: ['bash', 'env', 'timeout'] }),
    })
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('identity=ci-default-socket')
    expect(result.stdout).toContain('PASS: actual shared-mode setup finds bash')
  })

  // Allow host contention above the 4 s production deadline, still below the
  // stub's 20 s sleep; reserve 2 s for death observation and 1 s for cleanup.
  const DIAGNOSTIC_ELAPSED_LIMIT_MS = 10000
  const DIAGNOSTIC_SPAWN_TIMEOUT_MS = 12000
  const DIAGNOSTIC_CONTROL_TIMEOUT_MS = 15000
  test.each([script, permissionScript])('%s triggered hook kills a stuck collector within its four-second bound and preserves failure', async (script) => {
    const isPermission = script === permissionScript
    const activeHook = isPermission ? permissionEntry.match(/^permission_failure_diagnostic\(\) \{\n[\s\S]*?^\}/m)![0] : hook
    writeFileSync(join(root, 'ci-image'), '')
    writeFileSync(join(root, 'recovery-reconnect-diagnostic.sh'), '#!/bin/bash\nprintf "collector-pid=%s\\n" "$$"\nexec /bin/sleep 20\n')
    const before = performance.now()
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc', `${activeHook}
RECOVERY_PHASE12_RECONNECT_WAIT=1 PERMISSION_PHASE_WAIT=1 TEST_NAME=${script.slice(0, -3)}
FIXTURES="$FIXTURE_ROOT" SCENARIO_ROOT="$FIXTURE_ROOT" SLACK_STATE_DIR="$FIXTURE_ROOT/state"
STUB_BIN="$FIXTURE_ROOT/stub"
declare -A WORK=([p]="$FIXTURE_ROOT/p" [q]="$FIXTURE_ROOT/q")
ALPHA_DIR="$FIXTURE_ROOT/p" BRAVO_DIR="$FIXTURE_ROOT/q"
${isPermission ? 'permission_failure_diagnostic' : 'recovery_phase12_reconnect_diagnostic'} --test-only-fixture "$FIXTURE_ROOT"
printf 'original-failure\n'
exit 37`], {
      encoding: 'utf8', timeout: DIAGNOSTIC_SPAWN_TIMEOUT_MS,
      env: hostSafeChildEnv(root, { tools: ['bash', 'timeout'], extras: { FIXTURE_ROOT: root } }),
    })
    expect(performance.now() - before).toBeLessThan(DIAGNOSTIC_ELAPSED_LIMIT_MS)
    expect(result.status).toBe(37)
    expect(result.stdout).toContain('original-failure\n')
    const pid = Number((result.stdout + result.stderr).match(/collector-pid=(\d+)/)?.[1])
    expect(pid).toBeGreaterThan(0)
    const deadline = performance.now() + 2000
    let stopped = isProcessStopped(pid)
    while (!stopped && performance.now() < deadline) {
      await Bun.sleep(Math.min(10, Math.max(0, deadline - performance.now())))
      stopped = isProcessStopped(pid)
    }
    expect(stopped).toBe(true)
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  }, DIAGNOSTIC_CONTROL_TIMEOUT_MS)

  test('test-29 actual permission phase arms failure capture and disarms success; gates stay inert', () => {
    const hook = permissionEntry.match(/^permission_failure_diagnostic\(\) \{\n[\s\S]*?^\}/m)?.[0]
    expect(hook).toBeDefined()
    expect(permissionEntry).toContain('on_before_cleanup permission_failure_diagnostic')
    expect(permissionEntry.indexOf('on_before_cleanup permission_failure_diagnostic')).toBeLessThan(permissionEntry.indexOf('on_before_cleanup exit_observe_stderr'))
    const phase = permissionEntry.match(/^permission_phase\(\) \{\n[\s\S]*?^\}/m)![0]
    for (const mode of ['success', 'complete-2', 'other-phase', 'missing-marker', 'wrong-name', 'unarmed', 'foreign-root', 'unexpected-arg']) {
      if (mode === 'missing-marker') rmSync(join(root, 'ci-image'), { force: true })
      else writeFileSync(join(root, 'ci-image'), '')
      const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-euc', `${hook}
${phase}
TEST_NAME=test-29-invited-channels SCENARIO_ROOT="$FIXTURE_ROOT"
ALPHA=alpha ALPHA_KEY=alpha A1=original DEST=dest PROMPT_POST=post PROMPT_TS=1
own_posts_phase() { :; }
permission_post() { if [[ "$MODE" == complete-2 && "$3" == 2 ]]; then exit 37; fi; }
destination_post_matrix() { if [[ "$MODE" == other-phase ]]; then exit 37; fi; }
matrix_message() { :; }
edit_input() { :; }
review_assign() { :; }
timeout() { printf 'captured:%s\\n' "$*"; return 9; }
FIXTURES="$FIXTURE_ROOT" SLACK_STATE_DIR="$FIXTURE_ROOT/state" STUB_BIN="$FIXTURE_ROOT/stub"
ALPHA_DIR="$FIXTURE_ROOT/p" BRAVO_DIR="$FIXTURE_ROOT/q"
fixture_arg="$FIXTURE_ROOT"
[[ "$MODE" != foreign-root ]] || fixture_arg="$FIXTURE_ROOT/other"
if [[ "$MODE" == unexpected-arg ]]; then
 trap 'permission_failure_diagnostic unexpected' EXIT
else
 trap 'permission_failure_diagnostic --test-only-fixture "$fixture_arg"' EXIT
fi
case "$MODE" in
 missing-marker) PERMISSION_PHASE_WAIT=1 ;;
 wrong-name) PERMISSION_PHASE_WAIT=1; TEST_NAME=test-66-shared-channel-recovery-own-post ;;
 unarmed) : ;;
 foreign-root|unexpected-arg) PERMISSION_PHASE_WAIT=1 ;;
 *) permission_phase strict alpha ;;
esac`], { encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: [], extras: { FIXTURE_ROOT: root, MODE: mode } }) })
      expect(result.status).toBe(['complete-2', 'other-phase'].includes(mode) ? 37 : 0)
      expect(result.stdout).toBe('')
      if (['complete-2', 'other-phase'].includes(mode)) {
        expect(result.stderr).toContain('captured:--signal=KILL 4s bash ')
        expect(result.stderr).toContain(`${root}/p ${root}/q ${root}/stub ${root}/results ${permissionScript}`)
      } else expect(result.stderr).toBe('')
    }
  })

  test('test-29 capture retains control/cursor, registered hook PIDs/outcomes and live descendants', () => {
    const seed = String.raw`    control = root / 'stub/stub-claude-hooks.11111111-1111-4111-8111-111111111111'
    control.write_text('permission-1\ncomplete-1\npermission-2\ncomplete-2\n')
    Path(str(control) + '.cursor').write_text('3\n')
    Path(str(control) + '.jsonl').write_text(json.dumps({'command':'permission-2','event':'PermissionRequest','pid':int(identity['nested_worker'])}) + '\n')
    Path(str(control) + '.2.out').write_text('{"decision":"allow","delivery":"delivered"}\n')
    Path(str(control) + '.2.err').write_text('https://capture.invalid/private\n')
    (root / 'stub/stub-claude-exits.jsonl').write_text('{"cause":"signal","exit_code":143}\n')
`
    const checks = String.raw`    assert 'controls=4 cursor=3' in text
    assert 'complete-2' in text and '"event": "PermissionRequest"' in text
    assert '"pid": ' + identity['nested_worker'] in text
    assert '"decision":"allow","delivery":"delivered"' in text
    assert '"cause":"signal","exit_code":143' in text
    assert 'State:' in text and all(name + ':' in text for name in ('SigBlk','SigIgn','SigCgt')) and 'wchan=' in text
    assert 'https://capture.invalid/private' not in text and '<redacted-url>' in text
    print('PASS: test-29 control cursor and hook/EXIT evidence with live descendants')
`
    const probe = discoveryProbe.replaceAll('test-66-shared-channel-recovery-own-post.sh', permissionScript)
      .replace('    record.write_text(valid)', seed + '    record.write_text(valid)')
      .replace('    # Pane metadata is observation only', checks + '    # Pane metadata is observation only')
    const result = spawnSync('/usr/bin/python3', ['-c', probe, root, capture], {
      encoding: 'utf8', timeout: 4000, env: hostSafeChildEnv(root, { tools: ['bash', 'env'] }),
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('PASS: test-29 control cursor and hook/EXIT evidence with live descendants')
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  })
})

test.each(['displayed-states', 'covered', 'report-due', 'refire'])('stub keeps timed-out key bytes in %s reads', branch => {
  const root = mkdtempSync(join(tmpdir(), 'stub-keys-'))
  try {
    const home = join(root, 'home'), work = join(root, 'work'), stub = join(root, 'claude')
    mkdirSync(home); mkdirSync(work)
    copyFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), stub)
    writeFileSync(join(root, 'stub-claude-modes'), `${branch === 'displayed-states' ? branch : 'at-once'}\t${work}\n`)
    if (branch === 'report-due') writeFileSync(join(root, 'stub-claude-report-delays'), `60\t${work}\n`)
    const hook = [{ hooks: [{ type: 'command', command: '/bin/true' }] }]
    const settings = { hooks: {
      UserPromptSubmit: hook, Stop: hook, PermissionRequest: hook,
      ...(branch === 'covered' ? { FileChanged: hook } : {}),
      ...(branch === 'refire' ? { SessionStart: hook } : {}),
    } }
    writeFileSync(join(root, 'stub-claude-audit-submissions'), '')
    // BASH_ENV affects only this isolated child. Keep the actual builtin's
    // assigned byte, but return SIGALRM's status deterministically. Also prove
    // an empty timeout still retries. No scheduling race or TUI read is used.
    const shim = join(root, 'read-shim.sh')
    writeFileSync(shim, `empty_timeout=0
read() {
    if [[ "\${1:-}" == -r && "\${2:-}" == -N && "\${3:-}" == 1 && "\${4:-}" == -t ]]; then
        local branch=covered rc
        if (( REPORT_DUE_MS > 0 )); then branch=report-due
        elif (( REFIRE_ON )); then branch=refire
        elif [[ "$MODE" == "$MODE_DISPLAYED_STATES" ]]; then branch=displayed-states; fi
        if (( ! empty_timeout )); then
            empty_timeout=1
            : > "$INPUT_CONSUMED_RECORD"
            printf 'empty:%s\\n' "$branch" >> "$STUB_DIR/injected"
            return 142
        fi
        builtin read "$@"; rc=$?
        if (( rc == 0 )); then
            printf 'byte:%s\\n' "$branch" >> "$STUB_DIR/injected"
            return 142
        fi
        return "$rc"
    fi
    builtin read "$@"
}
`)
    const session = 'fixture-key-timeout'
    const result = spawnSync('/bin/bash', [stub, '--resume', session, '--settings', JSON.stringify(settings)], {
      cwd: work, input: 'x\r', encoding: 'utf8', timeout: 10000,
      env: hostSafeChildEnv(home, { tools: ['jq', 'sed', 'mkdir', 'flock', 'rm', 'date', 'sha256sum'], extras: {
        BASH_ENV: shim, TMPDIR: root, AGENT_DIRECTOR_INSTANCE_ID: 'fixture-key-timeout',
      } }),
    })
    expect(result.error).toBeUndefined()
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    expect(readFileSync(join(root, 'injected'), 'utf8')).toBe(`empty:${branch}\nbyte:${branch}\nbyte:${branch}\n`)
    expect(readFileSync(join(root, `stub-claude-input-consumed.${result.pid}`), 'utf8')).toBe('consumed\nconsumed\n')
    // Before SessionStart, consumption is the observable contract; reported
    // modes additionally prove both the character and Enter reached handle_key.
    if (branch !== 'report-due') {
      const records = readFileSync(join(root, `stub-claude-hooks.${session}.jsonl`), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line))
      expect(records.filter(row => row.command === 'submitted').map(row => row.text_hash)).toEqual([textHash('x')])
    } else {
      expect(existsSync(join(root, `stub-claude-hooks.${session}.jsonl`))).toBe(false)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// No AD, tmux, MCP or live worker: the fixture's own hook/read-loop bytes run
// with fake hook executables and an inert refire under a fenced scratch HOME.
test.each([
  ['legacy-native-input.ts', "writeFileSync(join(root, 'legacy-native-send-attempted')", "flag: 'wx'"],
  ['covered-custody-driver.ts', "save('seed-attempt'", 'true)'],
] as const)('moved native input is one-shot after its exclusive attempt marker: %s', (file, marker, exclusive) => {
  const source = readFileSync(join(import.meta.dir, 'real-agent', file), 'utf8')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const sends: ts.CallExpression[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'sendKeys') sends.push(node)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  expect(sends).toHaveLength(1)
  const call = sends[0]!, start = source.lastIndexOf(marker, call.getStart(sf))
  expect(start).toBeGreaterThan(-1)
  expect(source.slice(start, call.getStart(sf))).toContain(exclusive)
  for (let parent = call.parent; parent; parent = parent.parent) {
    expect(ts.isForStatement(parent) || ts.isForOfStatement(parent) || ts.isForInStatement(parent)
      || ts.isWhileStatement(parent) || ts.isDoStatement(parent)).toBe(false)
  }
  expect(source).not.toMatch(/readPane\(|read-pane|guarded.*sendKeys|retry.*sendKeys/)
})

test('native current custody registers the inherited display settings before preparation', async () => {
  const { assertCustodyPrepare } = await import('./real-agent/custody-prepare-control.ts')
  const root = mkdtempSync(join(process.env.HOME!, 'custody-display-audit-'))
  try {
    assertCustodyPrepare(readFileSync(join(import.meta.dir, 'real-agent/covered-custody.sh'), 'utf8'), root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

describe('stub covered FileChanged transport', () => {
  // Normally ~0.2 s; the 1.8 s readiness cap expired on an 8 GiB-capped host.
  // Each barrier allows 10 s, but all workers (including a reconnect) share
  // one case deadline: readiness through 17.9 s, then 1.1 s signal/settle,
  // 5 s post-exit hook completion, 1 s assertions/termination, and 5 s cleanup
  // before Bun's 30 s cap. Signal-controlled workers share the lifetime guard
  // too; it cannot supply a death inside the earlier 1 s signal measurement.
  // These are hang backstops, not performance assertions.
  const COVERED_STUB_READY_TIMEOUT_MS = 10_000
  const COVERED_STUB_WORKER_TIMEOUT_MS = 25_000
  const COVERED_STUB_TEST_TIMEOUT_MS = COVERED_STUB_WORKER_TIMEOUT_MS + 5_000
  const COVERED_STUB_SIGNAL_RESERVE_MS = 1_100
  const COVERED_STUB_POST_EXIT_RESERVE_MS = 5_000
  const COVERED_STUB_ASSERT_RESERVE_MS = 1_000
  let running: { root: string; closing: boolean; body: Promise<void>; deadline: number;
    lifetimeTimer?: ReturnType<typeof setTimeout>;
    workers: Array<{ child: ReturnType<typeof spawn>; ended: Promise<number | null> }> }
  function isolated<Args extends unknown[]>(body: (root: string, ...args: Args) => void | Promise<void>) {
    return (...args: Args) => {
      const root = mkdtempSync(join(tmpdir(), 'cscb-covered-stub-'))
      const run: typeof running = { root, closing: false, body: Promise.resolve(), workers: [],
        deadline: performance.now() + COVERED_STUB_WORKER_TIMEOUT_MS }
      running = run
      // One guard for the entire case, not a fresh worker timeout on resume.
      // SIGKILL also bounds deliberately TERM-resistant/signal-control workers.
      run.lifetimeTimer = setTimeout(() => {
        for (const f of run.workers) f.child.kill('SIGKILL')
      }, Math.max(1, run.deadline - performance.now()))
      // Keep the actual body after Bun stops awaiting a timed-out test. Its
      // closures own this root, and afterEach drains it before removing files.
      run.body = Promise.resolve().then(() => body(root, ...args)).catch(error => {
        // A timeout has already failed the test; consume its late cancellation
        // rather than rejecting Bun's abandoned test promise between tests.
        if (!run.closing) throw error
      })
      return run.body
    }
  }
  afterEach(async () => {
    const run = running
    run.closing = true
    for (const marker of ['release-wake', 'release-descendant']) writeFileSync(join(run.root, marker), '')
    for (const f of run.workers) f.child.kill('SIGKILL')
    await Promise.all(run.workers.map(f => f.ended))
    cleanupBlockedWake(run.root)
    await Promise.allSettled([run.body])
    cleanupBlockedWake(run.root)
    rmSync(run.root, { recursive: true, force: true })
    clearTimeout(run.lifetimeTimer)
  }, COVERED_STUB_TEST_TIMEOUT_MS)
  async function fixture(root: string, covered = true, omit?: string, mode = 'at-once', resume?: string, fault?: string,
    signalControl?: 'idle' | 'hook', wakeGroups = 1, native?: { equal?: boolean; config?: boolean },
    wake?: { route: 'matcher' | 'legacy' | 'both'; startupTouch?: boolean; delay?: number }) {
    const run = running
    if (run.root !== root || run.closing) throw new Error('covered stub fixture is closing')
    const worker = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    const script = join(root, 'worker.sh')
    // The production status/refire path is deliberately not exercised on host.
    let source = worker.replace(/^start_refire\(\) \{\n[\s\S]*?^\}/m, 'start_refire() { :; }')
    if (fault === 'fixture-io') source = source.replace('display_record ordinary-stop Stop', 'false')
    // Exercise explicit normal and uncaught exits without a production control.
    if (fault === 'normal') source = source.replace('    key=""\n', '    STUB_EXIT_CAUSE=normal; exit 0\n    key=""\n')
    if (fault === 'exit-unattributed') source = source.replace('    key=""\n', '    set -e; false\n    key=""\n')
    writeFileSync(script, source)
    writeFileSync(join(root, 'stub-claude-modes'), `${mode}\t${root}\n`)
    writeFileSync(join(root, 'stub-claude-audit-submissions'), '')
    if (wake?.route !== undefined && wake.route !== 'legacy') writeFileSync(join(root, 'wake'), 'setup baseline')
    if (wake?.delay !== undefined) writeFileSync(join(root, 'stub-claude-watch-delay-ms'), `${wake.delay}\n`)
    const fake = join(root, 'hook.sh')
    writeFileSync(fake, `#!/bin/bash
publish_pid() {
  printf '%s\\n' "$2" > "$1.tmp" && mv "$1.tmp" "$1"
}
payload=$(cat)
printf '%s\\n' "$payload" >> "$2/$1.jsonl"
case "$1" in
SessionStart)
  ${signalControl === 'hook' ? 'publish_pid "$2/sleeping-hook" "$$"; exec /bin/sleep 20' : ''}
  ${wake?.startupTouch ? 'printf \'[agent-director: message 1 of 1]\\nstartup wake\' > "$2/body"; printf touched > "$2/wake"' : ''}
  ${wake?.route === 'matcher' ? ':' : 'printf \'{"hookSpecificOutput":{"watchPaths":["%s/wake"]}}\\n\' "$2"'} ;;
UserPromptSubmit) cat "$2"/stub-claude-hooks.*.jsonl > "$2/at-ups" 2>/dev/null || : ;;
FileChanged)
  ${fault === 'nonzero-hook' ? 'exit 3' : ''}
  trap 'printf done > "$2/wake-finished"' EXIT
  printf '%s\\n' "$3" >> "$2/wake-groups"
  # AD's boundedOutput refuses regular files before issuing any body.
  [[ -p /dev/stderr ]] || exit 0
  printf '%s\\n' "$PPID" > "$2/wake-parent"
  printf 'ignored stdout'
  if [[ -f "$2/stderr-descendant.sh" && ! -f "$2/wake-descendant" ]]; then
    publish_pid "$2/wake-blocked" "$$"
    /bin/bash "$2/stderr-descendant.sh" "$2" &
    publish_pid "$2/wake-descendant" "$!"
    exit 2
  fi
  if [[ -f "$2/block-wake" ]]; then
    publish_pid "$2/wake-blocked" "$$"
    while [[ ! -f "$2/release-wake" ]]; do /bin/sleep 0.01; done
  fi
  if [[ -f "$2/wake-zero" ]]; then
    rm "$2/wake-zero"; printf done > "$2/wake-zero-finished"; exit 0
  fi
  if [[ -f "$2/body" ]]; then cat "$2/body" >&2; rm "$2/body"; exit 2; fi ;;
esac
`)
    const hooks = Object.fromEntries(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'PermissionRequest', ...(covered ? ['FileChanged'] : [])]
      .filter(e => e !== omit).map(e => [e, Array.from({ length: e === 'FileChanged' ? wakeGroups : 1 }, (_, i) =>
        ({ hooks: [{ type: 'command', command: '/bin/bash', args: [fake, e, root, String(i + 1)] }] }))]))
    if (wake && wake.route !== 'legacy') {
      const watchOnly = { matcher: join(root, 'wake'), hooks: [] }
      hooks.FileChanged!.push(watchOnly)
    }
    const sid = '12345678-1234-4234-8234-123456789abc', debug = join(root, 'native-debug.log')
    const nativeArgs = native ? native.equal ? ['--session-id=' + sid, '--debug-file=' + debug]
      : ['--session-id', sid, '--debug-file', debug] : []
    const child = spawn('/bin/bash', [script, '--settings', JSON.stringify({ hooks }), ...(resume ? ['--resume', resume] : []), ...nativeArgs], {
      detached: !!signalControl, // Match the probes' separate session, still signal only this PID.
      cwd: root, env: hostSafeChildEnv(root, { tools: ['jq', 'cat', 'rm', 'mkdir', 'sed', 'sha256sum', 'date', 'stat', 'mv'],
        extras: native?.config ? { CLAUDE_CONFIG_DIR: join(root, 'native-config') } : {} }),
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    let error = ''
    child.stderr.on('data', chunk => { error += chunk })
    const ended = new Promise<number | null>(resolve => child.on('exit', resolve))
    const rows = (event: string) => existsSync(join(root, `${event}.jsonl`))
      ? readFileSync(join(root, `${event}.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    const submissions = () => readdirSync(root).filter(n => /^stub-claude-hooks\..*\.jsonl$/.test(n))
      .flatMap(n => readFileSync(join(root, n), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)))
      .filter(r => r.command === 'submitted')
    const wait = async (check: () => boolean, afterExit = false) => {
      // Post-exit work spends the reserved completion budget, never a fresh
      // case budget. Unlike live readiness, it must allow an exited worker.
      const caseDeadline = run.deadline - COVERED_STUB_ASSERT_RESERVE_MS - (afterExit ? 0
        : COVERED_STUB_SIGNAL_RESERVE_MS + COVERED_STUB_POST_EXIT_RESERVE_MS)
      const deadline = Math.min(performance.now() + COVERED_STUB_READY_TIMEOUT_MS, caseDeadline)
      while (!run.closing && !check() && performance.now() < deadline &&
        (afterExit || child.exitCode === null && child.signalCode === null)) await Bun.sleep(10)
      // Bun does not cancel a timed-out body. Stop it before another assertion
      // runs against the worker that afterEach has deliberately torn down.
      if (run.closing) throw new Error('covered stub test has ended')
      expect(performance.now() < caseDeadline, 'covered stub readiness exceeded shared case budget').toBe(true)
      expect({ ready: check(), error }, 'covered stub readiness condition was not met').toEqual({ ready: true, error: '' })
    }
    const send = async (texts: string[]) => {
      const body = texts.map((t, i) => `[agent-director: message ${i + 1} of ${texts.length}]\n${t}`).join('\n\n')
      writeFileSync(join(root, 'body'), body)
      writeFileSync(join(root, 'wake'), String(Date.now()))
      return body
    }
    running.workers.push({ child, ended })
    return { root, child, ended, rows, submissions, wait, send }
  }
  test.each([
    ['at-once', false, false, false], ['at-once', true, true, false], ['manual-start', false, true, false], ['manual-start', true, false, false],
    ['at-once', false, false, true], ['at-once', true, true, true], ['manual-start', false, true, true], ['manual-start', true, false, true],
  ] as const)('native args keep session, transcript and readiness: %s equal=%s config=%s resume=%s', isolated(async (root, mode, equal, config, resume) => {
    const sid = '12345678-1234-4234-8234-123456789abc', key = root.replace(/[^A-Za-z0-9-]/g, '-')
    const transcript = join(root, config ? 'native-config' : '.claude', 'projects', key, sid + '.jsonl')
    const retained = JSON.stringify({ type: 'summary', summary: 'retained native history', leafUuid: sid }) + '\n'
    if (resume) { mkdirSync(dirname(transcript), { recursive: true }); writeFileSync(transcript, retained) }
    const f = await fixture(root, false, undefined, mode, resume ? sid : undefined, undefined, undefined, 1, { equal, config })
    try {
      const debug = join(root, 'native-debug.log')
      if (mode === 'manual-start') {
        // The stub launch record precedes its original manual-start gate.
        await f.wait(() => existsSync(join(root, 'stub-claude-launches.jsonl')))
        expect(f.rows('SessionStart')).toEqual([])
        expect(existsSync(debug)).toBe(false)
        f.child.stdin.write('\r')
      }
      await f.wait(() => existsSync(debug) && readFileSync(debug, 'utf8').endsWith('\n'))
      expect(readFileSync(debug, 'utf8')).toBe('Terminal capabilities: stub composer ready\n')
      const start = f.rows('SessionStart')
      expect(start).toHaveLength(1); expect(start[0].session_id).toBe(sid)
      expect(start[0].transcript_path).toBe(transcript)
      f.child.stdin.write('native exact body\r')
      await f.wait(() => existsSync(transcript) && readFileSync(transcript, 'utf8').includes('native exact body'))
      const users = readFileSync(transcript, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => r.type === 'user')
      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ sessionId: sid, message: { role: 'user', content: 'native exact body' } })
      if (resume) expect(readFileSync(transcript, 'utf8').startsWith(retained)).toBe(true)
      expect(readFileSync(debug, 'utf8').match(/Terminal capabilities:/g)).toHaveLength(1)
      f.child.stdin.end('/exit\r')
      expect(await f.ended).toBe(0)
    } finally { if (f.child.exitCode === null) f.child.kill('SIGTERM') }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  const exitRows = (root: string) => existsSync(join(root, 'stub-claude-exits.jsonl'))
    ? readFileSync(join(root, 'stub-claude-exits.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  function readHookPid(path: string): number | undefined {
    if (!existsSync(path)) return undefined
    const content = readFileSync(path, 'utf8')
    // A numeric prefix without the writer's final newline is not published.
    if (!/^[1-9]\d*\n$/.test(content)) return undefined
    const pid = Number(content)
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
  }
  function cleanupBlockedWake(root: string) {
    for (const marker of ['wake-blocked', 'wake-descendant', 'sleeping-hook']) {
      const pid = readHookPid(join(root, marker))
      if (pid === undefined) continue
      try { process.kill(pid, 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
  }
  test('hook PID cleanup rejects unpublished or invalid files and signals a valid PID', isolated((root) => {
    const kill = spyOn(process, 'kill').mockReturnValue(true)
    const markers = ['wake-blocked', 'wake-descendant', 'sleeping-hook']
    try {
      cleanupBlockedWake(root) // Missing files are harmless too.
      for (const content of ['', ' \t\n', '0\n', '-1\n', '1.5\n', '123', '9007199254740992\n', 'not-a-pid\n']) {
        for (const marker of markers) writeFileSync(join(root, marker), content)
        cleanupBlockedWake(root)
        expect(kill).not.toHaveBeenCalled()
      }
      for (const marker of markers) {
        writeFileSync(join(root, marker), '12345\n')
        cleanupBlockedWake(root)
        expect(kill).toHaveBeenCalledTimes(1)
        expect(kill).toHaveBeenCalledWith(12345, 'SIGKILL')
        kill.mockClear()
        rmSync(join(root, marker))
      }
    } finally {
      for (const marker of markers) rmSync(join(root, marker), { force: true })
      kill.mockRestore()
    }
  }))
  async function waitForMainLoopRead(f: Awaited<ReturnType<typeof fixture>>) {
    // SessionStart is recorded by a foreground hook. Bash may ignore a
    // single-PID SIGINT while waiting for that hook to finish normally.
    const consumed = join(f.root, `stub-claude-input-consumed.${f.child.pid}`)
    writeFileSync(consumed, '')
    f.child.stdin.write('x')
    await f.wait(() => readFileSync(consumed, 'utf8') === 'consumed\n')
    await Bun.sleep(30) // Past post-key work, inside the next read.
  }
  async function expectSingleSignalExit(f: Awaited<ReturnType<typeof fixture>>, signal: NodeJS.Signals = 'SIGTERM') {
    // Fail before observation if the shared guard could enter its 1 s window;
    // even the SIGKILL case must prove death from the explicit signal below.
    expect(performance.now() + COVERED_STUB_SIGNAL_RESERVE_MS < running.deadline - COVERED_STUB_ASSERT_RESERVE_MS,
      'covered stub readiness left no signal observation budget').toBe(true)
    const started = performance.now()
    let timer: number | undefined
    // This timer only observes the deadline. The case guard is fenced out of
    // this window above; no timeout can supply the asserted death.
    const deadline = new Promise<undefined>(resolve => { timer = setTimeout(resolve, 1000) })
    try {
      process.kill(f.child.pid!, signal) // One PID, never a process group.
      const exit = await Promise.race([f.ended.then(code => ({ code, signal: f.child.signalCode,
        elapsedMs: performance.now() - started })), deadline])
      expect(exit).toBeDefined()
      expect(exit).toMatchObject({ code: null, signal })
      expect(exit!.elapsedMs).toBeLessThanOrEqual(1000)
    } finally { clearTimeout(timer) }
  }
  test.each([
    [true, 'idle'], [true, 'hook'], [false, 'idle'], [false, 'hook'],
  ] as const)('R13 single-PID SIGTERM covered=%s state=%s exits within one second', isolated(async (root, covered, state) => {
    const f = await fixture(root, covered, undefined, 'at-once', undefined, undefined, state)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      if (state === 'hook') {
        await f.wait(() => existsSync(join(root, 'sleeping-hook')))
      } else {
        await waitForMainLoopRead(f)
      }
      await expectSingleSignalExit(f)
      expect(exitRows(root)).toEqual(covered ? [{ cause: 'exit-unattributed', pid: f.child.pid,
        session_hash: createHash('sha256').update(f.rows('SessionStart')[0].session_id).digest('hex'), at: expect.any(String) }] : [])
    } finally {
      f.child.kill('SIGKILL'); await f.ended
      // SIGTERM targets only the stub; its deliberately long hook can outlive
      // it. Reap that known fixture child even when the regression is red.
      const pid = readHookPid(join(root, 'sleeping-hook'))
      if (pid !== undefined) {
        try { process.kill(pid, 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
      }
    }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each([
    ['covered', 'SIGTERM', 0, 15], ['legacy', 'SIGTERM', 0, 15],
    ['covered', 'SIGHUP', 0, 1], ['legacy', 'SIGHUP', 0, 1],
    ['covered', 'SIGTERM', 0.25, 15],
    ['covered-no-request', 'SIGTERM', 0, 15],
  ] as const)('R15 single-PID %s %s exits after the read alarm expires in EXIT (extra hold=%d s)', isolated((root, route, signal, extraHold, number) => {
    const result = spawnSync('/usr/bin/python3', [join(import.meta.dir, 'fixtures/stub-signal-exit.py'), root,
      join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), route, signal, ...(extraHold ? [String(extraHold)] : [])], {
      encoding: 'utf8', // The driver owns observation and SIGKILL cleanup; no spawn timeout.
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'cat', 'rm', 'mkdir', 'sed', 'sha256sum', 'date', 'stat', 'mv', 'stty'] }),
    })
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0, stdout: expect.stringContaining(`rc=-${number}`), stderr: '',
    })
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each([false, true])('registered normalization hooks need no native input: covered=%s', isolated(async (root, covered) => {
    const f = await fixture(root, covered, undefined, 'displayed-states')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      const sid = f.rows('SessionStart')[0].session_id
      const control = join(root, `stub-claude-hooks.${sid}`)
      appendFileSync(control, 'working\nstop\n')
      await f.wait(() => f.rows('Stop').length === 1)
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      expect(f.submissions()).toEqual([])
      expect(f.rows('UserPromptSubmit')[0].session_id).toBe(sid)
    } finally { f.child.kill('SIGKILL'); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('owned TERM-resistant fault acknowledges readiness, stays responsive after TERM, then restores normal exit', isolated(async (root) => {
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, 'idle')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      const session = f.rows('SessionStart')[0].session_id
      const control = join(root, `stub-claude-hooks.${session}`)
      const records = () => existsSync(control + '.jsonl') ? readFileSync(control + '.jsonl', 'utf8').split('\n').slice(0, -1).map(s => JSON.parse(s)) : []
      appendFileSync(control, 'term-resistant\n')
      await f.wait(() => records().some(r => r.command === 'term-resistant'))
      expect(records().find(r => r.command === 'term-resistant')).toMatchObject({ pid: f.child.pid, session_id: session })
      f.child.kill('SIGTERM')
      appendFileSync(control, 'working\n')
      await f.wait(() => records().some(r => r.command === 'working'))
      expect(f.child.exitCode).toBeNull(); expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      expect(f.submissions()).toEqual([])
      appendFileSync(control, 'term-normal\n')
      await f.wait(() => records().some(r => r.command === 'term-normal'))
      await waitForMainLoopRead(f)
      await expectSingleSignalExit(f, 'SIGTERM')
    } finally { f.child.kill('SIGKILL'); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['TERM', 'INT', 'HUP'] as const)('R12 covered fatal %s records unattributed once and preserves signal termination', isolated(async (root, signal) => {
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, 'idle')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      await waitForMainLoopRead(f)
      await expectSingleSignalExit(f, `SIG${signal}`)
      const session = f.rows('SessionStart')[0].session_id
      expect(exitRows(root)).toEqual([{ cause: 'exit-unattributed', pid: f.child.pid,
        session_hash: createHash('sha256').update(session).digest('hex'), at: expect.any(String) }])
      expect(Number(exitRows(root)[0].at)).toBeGreaterThan(0)
    } finally { f.child.kill('SIGKILL'); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('R13 covered SIGKILL leaves no EXIT record', isolated(async (root) => {
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, 'idle')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      await waitForMainLoopRead(f)
      await expectSingleSignalExit(f, 'SIGKILL')
      expect(exitRows(root)).toEqual([])
    } finally { f.child.kill('SIGKILL'); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['hook-settings', 'cursor', 'control', 'receipt-mismatch', 'duplicate-held-input', 'fixture-io',
    'malformed-wake', 'nonzero-hook', 'closed-stdin', 'sentinel', 'pause', 'linger', 'normal', 'exit-unattributed'])(
    'R12 covered exit cause %s is bounded and contains no text, paths or environment', isolated(async (root, cause) => {
      const session = '11111111-1111-4111-8111-111111111111'
      const displayed = ['cursor', 'control', 'receipt-mismatch', 'duplicate-held-input'].includes(cause)
      if (cause === 'cursor') writeFileSync(join(root, `stub-claude-hooks.${session}.cursor`), 'bad\n')
      const mode = cause === 'pause' ? 'exit-on-pause' : cause === 'linger' ? 'linger-on-exit' : displayed ? 'displayed-states' : 'at-once'
      const f = await fixture(root, true, cause === 'hook-settings' ? 'Stop' : undefined, mode, session, cause)
      try {
        if (!['hook-settings', 'cursor', 'normal', 'exit-unattributed'].includes(cause)) {
          await f.wait(() => f.rows('SessionStart').length === 1)
          if (['closed-stdin', 'linger'].includes(cause)) {
            if (cause === 'linger') f.child.stdin.write('/exit\r')
            f.child.stdin.end()
          } else if (['pause', 'sentinel'].includes(cause)) f.child.stdin.write(cause === 'pause' ? '/exit\r' : '__CSCB_TEST_EXIT__\r')
          else if (cause === 'control') writeFileSync(join(root, `stub-claude-hooks.${session}`), 'invalid-control\n')
          else if (cause === 'receipt-mismatch' || cause === 'duplicate-held-input') {
            f.child.stdin.write('private-first\r')
            await f.wait(() => f.submissions().length === 1)
            if (cause === 'duplicate-held-input') f.child.stdin.write('private-second\r')
            else writeFileSync(join(root, `stub-claude-hooks.${session}`), 'receipt:wrong\n')
          } else if (cause === 'malformed-wake') {
            writeFileSync(join(root, 'body'), 'private-malformed')
            writeFileSync(join(root, 'wake'), 'wake')
          } else await f.send(['private-message'])
        }
        expect(await f.ended).toBe(['closed-stdin', 'sentinel', 'pause', 'linger', 'normal'].includes(cause) ? 0 : 1)
        const records = exitRows(root)
        expect(records).toEqual([{ cause: ['normal', 'exit-unattributed'].includes(cause) ? cause : `self-exit:${cause}`, pid: f.child.pid,
          session_hash: createHash('sha256').update(session).digest('hex'), at: expect.any(String) }])
        expect(JSON.stringify(records)).not.toMatch(/private|\/tmp|HOME|ANTHROPIC|11111111/)
        assertNoLeak(records)
      } finally { f.child.kill(); await f.ended }
    }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['TERM', 'INT', 'HUP', 'closed-stdin', 'sentinel', 'control'])(
    'R12 legacy exit %s writes no exit record', isolated(async (root, cause) => {
      const signalled = ['TERM', 'INT', 'HUP'].includes(cause)
      const f = await fixture(root, false, undefined, cause === 'control' ? 'displayed-states' : 'at-once', undefined, undefined,
        signalled ? 'idle' : undefined)
      try {
        await f.wait(() => f.rows('SessionStart').length === 1)
        if (signalled) {
          await waitForMainLoopRead(f)
          await expectSingleSignalExit(f, `SIG${cause}` as NodeJS.Signals)
        }
        else if (cause === 'closed-stdin') f.child.stdin.end()
        else if (cause === 'sentinel') f.child.stdin.write('__CSCB_TEST_EXIT__\r')
        else writeFileSync(join(root, `stub-claude-hooks.${f.rows('SessionStart')[0].session_id}`), 'invalid\n')
        expect(await f.ended).toBe(['TERM', 'INT', 'HUP'].includes(cause) ? null : cause === 'control' ? 1 : 0)
        expect(exitRows(root)).toEqual([])
      } finally { f.child.kill('SIGKILL'); await f.ended }
    }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['full', 'directory', 'symlink'])('R12 exit journal refuses %s without changing the worker exit', isolated(async (root, kind) => {
    const path = join(root, 'stub-claude-exits.jsonl'), target = join(root, 'unchanged')
    if (kind === 'full') writeFileSync(path, 'x'.repeat(65536))
    else if (kind === 'directory') mkdirSync(path)
    else { writeFileSync(target, 'unchanged'); symlinkSync(target, path) }
    const f = await fixture(root)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      f.child.stdin.write('__CSCB_TEST_EXIT__\r')
      expect(await f.ended).toBe(0)
      if (kind === 'full') expect(readFileSync(path, 'utf8')).toBe('x'.repeat(65536))
      else if (kind === 'directory') expect(readdirSync(path)).toEqual([])
      else expect(readFileSync(target, 'utf8')).toBe('unchanged')
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('FileChanged gets a deadline-capable stderr pipe as a direct child and discards stdout', isolated(async (root) => {
    const f = await fixture(root)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      await f.send(['pipe contract'])
      await f.wait(() => f.submissions().length === 1 && f.rows('Stop').length === 1)
      expect(f.submissions()[0].text_hash).toBe(createHash('sha256').update('pipe contract').digest('hex'))
      expect(Number(readFileSync(join(root, 'wake-parent'), 'utf8').trim())).toBe(f.child.pid!)
      await f.send(['__CSCB_TEST_EXIT__'])
      expect(await f.ended).toBe(0)
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each([false, true])('passive terminal lifecycle metadata is opt-in=%s and never contains input bytes', isolated(async (root, enabled) => {
    const f = await fixture(root, true, 'at-once')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      if (enabled) writeFileSync(join(root, 'stub-claude-lifecycle-diagnostics'), '')
      const sentinel = '__CSCB_TEST_EXIT__'
      f.child.stdin.write(sentinel + '\r')
      expect(await f.ended).toBe(0)
      const path = join(root, 'stub-claude-lifecycle.jsonl')
      expect(existsSync(path)).toBe(enabled)
      if (enabled) {
        const text = readFileSync(path, 'utf8'), records = text.trim().split('\n').map(l => JSON.parse(l))
        expect(text).not.toContain(sentinel)
        expect(records.map(r => r.event)).toEqual(['input-consumed', 'session-end-dispatched', 'session-end-returned'])
        expect(records.every(r => r.pid === f.child.pid)).toBe(true)
        expect(records[0].input_sha256).toBe(createHash('sha256').update(sentinel).digest('hex'))
        expect(records[0].input_bytes).toBe(Buffer.byteLength(sentinel))
        expect(f.rows('SessionEnd')).toHaveLength(1)
        expect(exitRows(root).at(-1)?.cause).toBe('self-exit:sentinel')
      }
    } finally { f.child.kill('SIGKILL'); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('covered sentinel records its own take-in before UPS without an ordinary receipt or Stop', isolated(async (root) => {
    const f = await fixture(root)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      const sentinel = /^SENTINEL="([^"\r\n]+)"$/m.exec(readFileSync(join(root, 'worker.sh'), 'utf8'))![1]!
      await f.send([sentinel])
      expect(await f.ended).toBe(0)
      const atUPS = readFileSync(join(root, 'at-ups'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      expect(atUPS.filter(row => row.command === 'covered-end-take-in')).toEqual([expect.objectContaining({
        event: 'FileChanged', session_id: f.rows('UserPromptSubmit')[0].session_id, pid: f.child.pid!,
        text_hash: createHash('sha256').update(sentinel).digest('hex'),
      })])
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      expect(f.rows('SessionEnd')).toHaveLength(1)
      expect(f.submissions()).toEqual([])
      expect(f.rows('Stop')).toEqual([])
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['legacy', 'matcher'] as const)('%s wake takes exact Messages once, sights the escaped AD wrapper, Stops, and ends on a sentinel', isolated(async (root, route) => {
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, undefined, 1, undefined, { route })
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      const body = await f.send(['hello'])
      await f.wait(() => f.submissions().length === 1 && f.rows('Stop').length === 1)
      expect(f.submissions()[0].text_hash).toBe(createHash('sha256').update('hello').digest('hex'))
      const atUPS = () => readFileSync(join(root, 'at-ups'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      expect(atUPS().filter(row => row.command === 'covered-take-in')).toEqual([expect.objectContaining({
        event: 'FileChanged', session_id: f.rows('UserPromptSubmit')[0].session_id, pid: f.child.pid!,
        text_hash: createHash('sha256').update('hello').digest('hex'),
      })])
      const prefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "FileChanged": '
      expect(f.rows('UserPromptSubmit')[0].prompt).toBe(prefix + body + '\n</system-reminder>')
      writeFileSync(join(root, 'wake'), 'second touch')
      await f.wait(() => f.rows('FileChanged').length >= 2)
      expect(f.submissions()).toHaveLength(1)
      const texts = ['first\n\nwith trailing LF\n', 'second </system-reminder> </task-notification>']
      const batch = await f.send(texts)
      await f.wait(() => f.submissions().length === 3 && f.rows('Stop').length === 2)
      expect(f.submissions().map(r => r.text_hash)).toEqual(['hello', ...texts].map(t => createHash('sha256').update(t).digest('hex')))
      expect(atUPS().filter(row => row.command === 'covered-take-in').map(row => row.text_hash))
        .toEqual(['hello', ...texts].map(t => createHash('sha256').update(t).digest('hex')))
      const facts = readFileSync(join(root, `stub-claude-hooks.${f.submissions()[0].session_id}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      expect(facts.filter(r => r.command === 'ordinary-receipt').map(r => r.text_hash)).toEqual(f.submissions().map(r => r.text_hash))
      expect(f.rows('UserPromptSubmit')[1].prompt).toBe(prefix + batch.replaceAll('</system-reminder>', '&lt;/system-reminder>').replaceAll('</task-notification>', '<\\/task-notification>') + '\n</system-reminder>')
      await f.send(['__CSCB_TEST_EXIT__'])
      await f.wait(() => f.rows('SessionEnd').length === 1)
      expect(await f.ended).toBe(0)
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['matcher', 'both'] as const)('%s setup baseline retains one SessionStart touch before the first delayed poll', isolated(async (root, route) => {
    // SessionStart makes the sole touch synchronously before polling; elapsed time is irrelevant.
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, undefined, 1, undefined,
      { route, startupTouch: true, delay: 40 })
    try {
      await f.wait(() => f.rows('Stop').length === 1)
      expect(f.rows('SessionStart')).toHaveLength(1)
      expect(f.rows('FileChanged')).toHaveLength(1)
      expect(f.submissions().map(r => r.text_hash)).toEqual([createHash('sha256').update('startup wake').digest('hex')])
      const watch = JSON.parse(readFileSync(join(root, 'stub-claude-watches.jsonl'), 'utf8').trim())
      expect(watch).toMatchObject({ route: 'settings-matcher', path: join(root, 'wake'), delay_ms: 40, pid: f.child.pid })
      expect(watch.hook_start_ms).toBeNull()
      expect(watch.hook_exit_ms).toBeNull()
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['UserPromptSubmit', 'Stop'])('FileChanged without %s fails closed', isolated(async (root, omit) => {
    const f = await fixture(root, true, omit)
    expect(await f.ended).toBe(1)
    expect(f.submissions()).toEqual([])
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('SessionStart refires merge watch paths without resetting an observed wake', isolated((root) => {
    const worker = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    const declarations = ['fire_hooks', 'fire_session_start'].map(name => worker.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))![0]).join('\n')
    writeFileSync(join(root, 'start-hook'), 'cat "$HOME/response"\nprintf ignored >&2\n')
    const result = spawnSync('/bin/bash', ['-c', `set -u
${declarations}
ensure_transcript() { :; }
COVERED=1; HOOK_FILE="$HOME/payload"; SESSION_ID=session; REALCWD="$HOME"; TRANSCRIPT="$HOME/transcript"
WAKE_PATHS=(); declare -A WAKE_MTIMES=(); START_HOOKS=(2 /bin/bash "$HOME/start-hook")
printf '{"hookSpecificOutput":{"watchPaths":["%s/one"]}}' "$HOME" > "$HOME/response"
fire_session_start
WAKE_MTIMES["$HOME/one"]=observed
printf '{"hookSpecificOutput":{"watchPaths":["%s/one","%s/two"]}}' "$HOME" "$HOME" > "$HOME/response"
fire_session_start
[[ "\${#WAKE_PATHS[@]}" == 2 && "\${WAKE_MTIMES[$HOME/one]}" == observed && "\${WAKE_MTIMES[$HOME/two]}" == '' ]]
`], { encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: ['cat', 'jq', 'rm'] }) })
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('a non-wake file path never invokes the FileChanged executable', isolated((root) => {
    const worker = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    const declaration = worker.match(/^fire_file_changed\(\) \{\n[\s\S]*?^\}/m)?.[0]
    expect(declaration).toBeDefined()
    const result = spawnSync('/bin/bash', ['-c', `set -u\n${declaration}\nWAKE_PATHS=("$HOME/wake")\nfire_file_changed "$HOME/unrelated"`], {
      encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: [] }),
    })
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('displayed states hold the covered take-in until its exact receipt control fires Stop', isolated(async (root) => {
    const f = await fixture(root, true, undefined, 'displayed-states')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      await f.send(['held'])
      await f.wait(() => f.submissions().length === 1)
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      expect(f.rows('Stop')).toEqual([])
      const held = f.submissions()[0]
      writeFileSync(join(root, `stub-claude-hooks.${held.session_id}`), `receipt:${held.text_hash}\n`)
      await f.wait(() => f.rows('Stop').length === 1)
      await f.send(['__CSCB_TEST_EXIT__'])
      expect(await f.ended).toBe(0)
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each([0, 2])('async FileChanged exit %s keeps displayed controls moving while the hook is blocked', isolated(async (root, wakeExit) => {
    const f = await fixture(root, true, undefined, 'displayed-states')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      await f.send(['held before wake'])
      await f.wait(() => f.submissions().length === 1)
      const session = f.submissions()[0].session_id
      const control = join(root, `stub-claude-hooks.${session}`)
      const facts = () => readFileSync(`${control}.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const consumed = (ordinal: number, command: string) => existsSync(`${control}.cursor`) &&
        readFileSync(`${control}.cursor`, 'utf8') === `${ordinal}\n` && facts().some(row => row.command === command)
      // The registered permission hook returns immediately; complete-1 still
      // has to dispatch Stop from the main loop, as in test-29's complete-N.
      writeFileSync(control, 'permission-1\n')
      await f.wait(() => consumed(1, 'permission-1'))
      writeFileSync(join(root, 'block-wake'), '')
      const text = 'after blocked hook\n\n'
      if (wakeExit === 2) await f.send([text])
      else {
        writeFileSync(join(root, 'wake-zero'), '')
        writeFileSync(join(root, 'wake'), 'no wake body')
      }
      await f.wait(() => existsSync(join(root, 'wake-blocked')))
      appendFileSync(control, 'complete-1\n')
      await f.wait(() => consumed(2, 'complete-1'))
      expect(existsSync(join(root, 'release-wake'))).toBe(false)
      expect(f.submissions()).toHaveLength(1)
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      appendFileSync(control, `receipt:${f.submissions()[0].text_hash}\n`)
      await f.wait(() => consumed(3, 'receipt'))
      writeFileSync(join(root, 'release-wake'), '')
      if (wakeExit === 0) {
        // The zero-status firing adds no take-in; a later firing still works.
        await f.wait(() => existsSync(join(root, 'wake-zero-finished')))
        await f.send([text])
      }
      await f.wait(() => f.submissions().length === 2)
      const hash = createHash('sha256').update(text).digest('hex')
      expect(f.rows('UserPromptSubmit')).toHaveLength(2)
      const atUPS = readFileSync(join(root, 'at-ups'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      expect(atUPS.filter(row => row.text_hash === hash).map(row => row.command)).toEqual(['covered-take-in'])
      appendFileSync(control, `receipt:${hash}\n`)
      await f.wait(() => consumed(4, 'receipt') && facts().filter(row => row.command === 'receipt').length === 2)
      expect(facts().filter(row => row.text_hash === hash).map(row => row.command))
        .toEqual(['covered-take-in', 'submitted', 'receipt'])
      expect(facts().filter(row => row.command === 'covered-take-in')).toHaveLength(2)
      expect(f.rows('Stop')).toHaveLength(3)
      await f.send(['__CSCB_TEST_EXIT__'])
      expect(await f.ended).toBe(0)
    } finally {
      // Release/clean up a red-run hook too; no hook may outlive root removal.
      writeFileSync(join(root, 'release-wake'), '')
      f.child.kill(); await f.ended
      cleanupBlockedWake(root)
    }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('async FileChanged waits for a stderr-holding descendant after the direct hook exits', isolated(async (root) => {
    const f = await fixture(root, true, undefined, 'displayed-states')
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      const session = f.rows('SessionStart')[0].session_id
      const control = join(root, `stub-claude-hooks.${session}`)
      const facts = () => existsSync(`${control}.jsonl`)
        ? readFileSync(`${control}.jsonl`, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : []
      const consumed = (ordinal: number, command: string) => existsSync(`${control}.cursor`) &&
        readFileSync(`${control}.cursor`, 'utf8') === `${ordinal}\n` && facts().some(row => row.command === command)
      writeFileSync(join(root, 'stderr-descendant.sh'), `#!/bin/bash
printf '[agent-director: message 1 of 1]\\nfirst\\n' >&2
printf ready > "$1/descendant-ready"
while [[ ! -f "$1/release-descendant" ]]; do /bin/sleep 0.01; done
printf 'tail\\n\\n' >&2
`)
      writeFileSync(join(root, 'wake'), 'descendant wake')
      await f.wait(() => existsSync(join(root, 'descendant-ready')) && existsSync(join(root, 'wake-finished')))
      const hookPid = readHookPid(join(root, 'wake-blocked'))
      expect(hookPid).toBeDefined()
      // The direct hook must really be gone, not merely about to exit. Its
      // descendant still owns the stderr pipe and withholds the final bytes.
      await f.wait(() => {
        try { process.kill(hookPid!, 0); return false }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; return true }
      })
      const descendantPid = readHookPid(join(root, 'wake-descendant'))
      expect(descendantPid).toBeDefined()
      process.kill(descendantPid!, 0)
      appendFileSync(control, 'main-agent\n')
      await f.wait(() => consumed(1, 'main-agent'))
      // display_controls snapshots its input on entry, so this separately
      // appended second control needs another loop iteration: a reap check
      // strictly after the hook was observed gone, with the descendant still
      // holding stderr. A pid-only reaper takes in the partial body here.
      appendFileSync(control, 'main-agent\n')
      await f.wait(() => consumed(2, 'main-agent') &&
        facts().filter(row => row.command === 'main-agent').length === 2)
      expect(existsSync(join(root, 'release-descendant'))).toBe(false)
      expect(facts().filter(row => row.command === 'covered-take-in')).toEqual([])
      expect(f.submissions()).toEqual([])
      expect(f.rows('UserPromptSubmit')).toEqual([])
      writeFileSync(join(root, 'release-descendant'), '')
      await f.wait(() => f.submissions().length === 1)
      const hash = createHash('sha256').update('first\ntail\n\n').digest('hex')
      expect(f.submissions().map(row => row.text_hash)).toEqual([hash])
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      const atUPS = readFileSync(join(root, 'at-ups'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      expect(atUPS.filter(row => row.text_hash === hash).map(row => row.command)).toEqual(['covered-take-in'])
      appendFileSync(control, `receipt:${hash}\n`)
      await f.wait(() => consumed(3, 'receipt'))
      expect(facts().map(row => row.command))
        .toEqual(['main-agent', 'main-agent', 'covered-take-in', 'submitted', 'receipt'])
      expect(facts().filter(row => row.text_hash === hash).map(row => row.command))
        .toEqual(['covered-take-in', 'submitted', 'receipt'])
      await f.send(['__CSCB_TEST_EXIT__'])
      expect(await f.ended).toBe(0)
      expect(f.submissions()).toHaveLength(1)
    } finally {
      // Kill both known fixture processes even on a red run with the gate
      // still closed, before afterEach removes their scratch files.
      f.child.kill('SIGKILL'); await f.ended
      cleanupBlockedWake(root)
    }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('async FileChanged serializes groups and refires an mtime change during an in-flight hook', isolated(async (root) => {
    const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, undefined, 2)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      writeFileSync(join(root, 'block-wake'), '')
      await f.send(['one take-in'])
      await f.wait(() => existsSync(join(root, 'wake-blocked')))
      // Cross another main-loop tick after the mtime moves. No overlapping
      // firing or second group may start while the first hook is blocked.
      writeFileSync(join(root, 'wake'), 'changed while in flight')
      await waitForMainLoopRead(f)
      expect(f.rows('FileChanged')).toHaveLength(1)
      writeFileSync(join(root, 'release-wake'), '')
      await f.wait(() => f.rows('FileChanged').length === 4
        && existsSync(join(root, 'wake-groups'))
        && (readFileSync(join(root, 'wake-groups'), 'utf8').match(/\n/g)?.length ?? 0) >= 4)
      expect(readFileSync(join(root, 'wake-groups'), 'utf8')).toBe('1\n2\n1\n2\n')
      expect(f.submissions()).toHaveLength(1)
      expect(f.rows('UserPromptSubmit')).toHaveLength(1)
      expect(f.rows('Stop')).toHaveLength(1)
      expect(f.rows('UserPromptSubmit')[0].prompt).toContain('one take-in')
      await f.send(['__CSCB_TEST_EXIT__'])
      expect(await f.ended).toBe(0)
    } finally {
      writeFileSync(join(root, 'release-wake'), '')
      f.child.kill(); await f.ended
      cleanupBlockedWake(root)
    }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL', 'sentinel'] as const)(
    'async FileChanged in-flight hook does not hold up %s exit or take in after exit', isolated(async (root, signal) => {
      const f = await fixture(root, true, undefined, 'at-once', undefined, undefined, 'idle')
      try {
        await f.wait(() => f.rows('SessionStart').length === 1)
        writeFileSync(join(root, 'block-wake'), '')
        await f.send(['abandoned wake'])
        await f.wait(() => existsSync(join(root, 'wake-blocked')))
        if (signal === 'sentinel') {
          f.child.stdin.write('__CSCB_TEST_EXIT__\r')
          let timer: ReturnType<typeof setTimeout> | undefined
          const deadline = new Promise(resolve => { timer = setTimeout(resolve, 1000) })
          try { expect(await Promise.race([f.ended, deadline])).toBe(0) }
          finally { clearTimeout(timer) }
        } else {
          await waitForMainLoopRead(f)
          await expectSingleSignalExit(f, signal)
        }
        expect(existsSync(join(root, 'release-wake'))).toBe(false)
        // The hook may finish under its own budget; its output is never
        // dispatched from an EXIT trap or any other background process.
        writeFileSync(join(root, 'release-wake'), '')
        await f.wait(() => existsSync(join(root, 'wake-finished')), true)
        expect(existsSync(join(root, 'body'))).toBe(false)
        expect(f.submissions()).toEqual([])
        expect(f.rows('UserPromptSubmit')).toEqual([])
        expect(exitRows(root).map(row => row.cause)).toEqual(signal === 'SIGKILL' ? [] :
          [signal === 'sentinel' ? 'self-exit:sentinel' : 'exit-unattributed'])
      } finally {
        writeFileSync(join(root, 'release-wake'), '')
        f.child.kill('SIGKILL'); await f.ended
        cleanupBlockedWake(root)
      }
    }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['displayed-states', 'at-once'])('covered same-session reconnect into %s retains consumed controls and accepts one fresh receipt', isolated(async (root, mode) => {
    const first = await fixture(root, true, undefined, 'displayed-states', undefined, undefined, 'idle')
    let resumed: Awaited<ReturnType<typeof fixture>> | undefined
    try {
      await first.wait(() => first.rows('SessionStart').length === 1)
      await first.send(['before reconnect'])
      await first.wait(() => first.submissions().length === 1)
      const old = first.submissions()[0]
      const control = join(root, `stub-claude-hooks.${old.session_id}`)
      writeFileSync(control, `receipt:${old.text_hash}\n`)
      const receipts = () => readFileSync(join(root, `stub-claude-hooks.${old.session_id}.jsonl`), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line)).filter(r => ['receipt', 'ordinary-receipt'].includes(r.command))
      await first.wait(() => first.rows('Stop').length === 1 && receipts().length === 1)
      // AD's conditional covered pause is keyless SIGTERM, then resume of
      // the same conversation. No native AD, tmux or agent runs here.
      await waitForMainLoopRead(first)
      await expectSingleSignalExit(first)
      const predecessorExit = exitRows(root)
      expect(predecessorExit).toEqual([{ cause: 'exit-unattributed', pid: old.pid,
        session_hash: createHash('sha256').update(old.session_id).digest('hex'), at: expect.any(String) }])
      resumed = await fixture(root, true, undefined, mode, old.session_id)
      const next = resumed
      await next.wait(() => next.rows('SessionStart').length === 2)
      await next.send(['after reconnect'])
      await next.wait(() => next.submissions().length === 2)
      const current = next.submissions()[1]
      expect(current.session_id).toBe(old.session_id)
      expect(current.pid).not.toBe(old.pid)
      if (mode === 'displayed-states') {
        expect(next.rows('Stop')).toHaveLength(1)
        writeFileSync(control, readFileSync(control, 'utf8') + `receipt:${current.text_hash}\n`)
      }
      await next.wait(() => next.rows('Stop').length === 2 && receipts().length === 2)
      const records = readFileSync(join(root, `stub-claude-hooks.${old.session_id}.jsonl`), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line))
      expect(records.filter(r => ['receipt', 'ordinary-receipt'].includes(r.command)).map(r => r.text_hash)).toEqual([old.text_hash, current.text_hash])
      expect(records.filter(r => r.command === 'receipt-mismatch')).toEqual([])
      await next.send(['__CSCB_TEST_EXIT__'])
      expect(await next.ended).toBe(0)
      expect(exitRows(root)).toEqual([...predecessorExit, { cause: 'self-exit:sentinel', pid: current.pid,
        session_hash: predecessorExit[0].session_hash, at: expect.any(String) }])
    } finally {
      first.child.kill('SIGKILL'); await first.ended
      if (resumed) { resumed.child.kill(); await resumed.ended }
    }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['displayed-states', 'at-once'].flatMap(mode =>
    ['', 'bad\n', '1\n2\n', '2\n', undefined, null].map(cursor => ({ mode, cursor }))))('covered $mode resume refuses invalid or truncated control history: $cursor', isolated(async (root, { mode, cursor }) => {
    const session = '11111111-1111-4111-8111-111111111111'
    if (cursor !== null) writeFileSync(join(root, `stub-claude-hooks.${session}`), 'main-agent\n')
    if (cursor !== undefined) writeFileSync(join(root, `stub-claude-hooks.${session}.cursor`), cursor ?? '1\n')
    const f = await fixture(root, true, undefined, mode, session)
    expect(await f.ended).toBe(1)
    expect(f.submissions()).toEqual([])
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each([1, 94])('covered ordinary resume keeps %i consumed manual controls and consumes a new control once', isolated((root, count) => {
    const worker = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
    const declaration = (name: string) => worker.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))![0]
    const init = worker.slice(worker.indexOf('DISPLAY_CONTROL='), worker.indexOf('display_record() {'))
    const loop = worker.slice(worker.lastIndexOf('\nwhile :; do')).split('\n')[2]!
    expect(loop).toContain('COVERED && REPORTED')
    const control = join(root, 'stub-claude-hooks.fixture-session')
    const history = (`receipt:${'a'.repeat(64)}\n`).repeat(count)
    writeFileSync(control, history)
    writeFileSync(control + '.cursor', `${count}\n`)
    // Execute the real source's initialization, dispatch and covered-loop
    // prelude. Only hooks/polling are inert: no AD, native worker or MCP.
    const result = spawnSync('/bin/bash', ['-c', `set -euo pipefail
STUB_DIR="$HOME"; SESSION_ID=fixture-session; RESUME_SID=fixture-session
COVERED=1; REPORTED=1; MODE=at-once; MODE_DISPLAYED_STATES=displayed-states
${declaration('stub_self_exit')}
${init}
${declaration('display_controls')}
PROMPT_HOOKS=(); HOOK_FILE="$HOME/hook"
display_payload() { :; }
fire_hooks() { printf 'hook\\n' >> "$HOME/consumed"; }
display_record() { printf '%s:%s\\n' "$1" "$2" >> "$HOME/records"; }
poll_wakes() { printf 'polled:%s\\n' "$DISPLAY_NEXT"; }
${loop}
printf 'working\\n' >> "$DISPLAY_CONTROL"
${loop}
${loop}
`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['mv'] }) })
    expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(result.stdout).toBe(`polled:${count}\npolled:${count + 1}\npolled:${count + 1}\n`)
    expect(readFileSync(control + '.cursor', 'utf8')).toBe(`${count + 1}\n`)
    expect(readFileSync(control, 'utf8')).toBe(history + 'working\n')
    expect(readFileSync(join(root, 'consumed'), 'utf8')).toBe('hook\n')
    expect(readFileSync(join(root, 'records'), 'utf8')).toBe('working:UserPromptSubmit\n')
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test.each(['displayed-states', 'at-once'])('covered %s resume refuses a cursor beyond the newline-complete history', isolated(async (root, mode) => {
    const session = '11111111-1111-4111-8111-111111111111'
    const control = join(root, `stub-claude-hooks.${session}`)
    writeFileSync(control, 'main-agent')
    writeFileSync(control + '.cursor', '1\n')
    const f = await fixture(root, true, undefined, mode, session)
    expect(await f.ended).toBe(1)
    expect(f.submissions()).toEqual([])
    expect(readFileSync(control, 'utf8')).toBe('main-agent')
    expect(readFileSync(control + '.cursor', 'utf8')).toBe('1\n')
  }), COVERED_STUB_TEST_TIMEOUT_MS)
  test('without FileChanged typed CR keeps legacy hook I/O and exact take-in', isolated(async (root) => {
    const f = await fixture(root, false)
    try {
      await f.wait(() => f.rows('SessionStart').length === 1)
      f.child.stdin.write('hello\r__CSCB_TEST_EXIT__\r')
      expect(await f.ended).toBe(0)
      expect(f.submissions().map(r => r.text_hash)).toEqual([createHash('sha256').update('hello').digest('hex')])
      expect(f.rows('UserPromptSubmit')).toEqual([])
      expect(f.rows('Stop')).toEqual([])
      expect(f.rows('SessionEnd')).toHaveLength(1)
    } finally { f.child.kill(); await f.ended }
  }), COVERED_STUB_TEST_TIMEOUT_MS)
})


describe('test-66 phase-13 Post Hold dispatch wait', () => {
  test('waits for only the head on both routes after cron acceptance and before the held snapshot', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-66-shared-channel-recovery-own-post.sh'), 'utf8')
    const phase = source.slice(source.indexOf('# Phase 13:'), source.indexOf('# Phase 14:'))
    const wait = phase.match(/^live_head_dispatched\(\) \{\n[\s\S]*?^\}/m)?.[0]
    expect(wait).toBeDefined()
    const body = wait!.replace(/\\\n\s*/g, ' ')
    expect(body).toContain('snapshot p || return 1')
    expect(body).toContain('head="$(jq -ser --arg ts "${hold_ts}" \'map(select(.kind=="accepted" and .ts==$ts)) | if length==1 then .[0].seq else empty end\' "${SNAP[p]}")" || return 1')
    expect(body).toContain('bun "${SCENARIO_FIXTURES}/stub-submission-audit.ts" worker-typed "${KEY[p]}" "${head}" "${SNAP[p]}"')
    expect(body.indexOf('snapshot p')).toBeLessThan(body.indexOf('head="$(jq'))
    expect(body.indexOf('head="$(jq')).toBeLessThan(body.indexOf('bun "${SCENARIO_FIXTURES}'))
    const call = "wait_until 30 'unanswered-post head was not dispatched after its Post Hold' live_head_dispatched"
    const cron = phase.indexOf('injected p cron "${cron_sender}" "${cron_text}"')
    const callAt = phase.indexOf(call)
    const snapshot = phase.indexOf('\nsnapshot p\nlive_head_only()')
    expect(cron).toBeGreaterThanOrEqual(0)
    expect(callAt).toBeGreaterThan(cron)
    expect(snapshot).toBeGreaterThan(callAt)
    expect(phase.slice(callAt + call.length, snapshot).trim()).toBe('')
    // The shared command selects the route from AD, including legacy sent evidence.
    const audit = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'), 'utf8')
    expect(audit).toContain("if (row.busy_send !== 'covered') return queue.some(r => r.kind === 'sent' && r.seq === seq)")
    expect(audit).toContain("if (mode === 'worker-typed') process.exitCode = workerTypedPart(row, queue, hooks, seq) ? 0 : 1")
  })
})


describe('test-66 phase-13 Post Hold dispatch wait', () => {
  test('waits for only the head on both routes after cron acceptance and before the held snapshot', () => {
    const source = readFileSync(join(import.meta.dir, 'integration/test-66-shared-channel-recovery-own-post.sh'), 'utf8')
    const phase = source.slice(source.indexOf('# Phase 13:'), source.indexOf('# Phase 14:'))
    const wait = phase.match(/^live_head_dispatched\(\) \{\n[\s\S]*?^\}/m)?.[0]
    expect(wait).toBeDefined()
    const body = wait!.replace(/\\\n\s*/g, ' ')
    expect(body).toContain('snapshot p || return 1')
    expect(body).toContain('head="$(jq -ser --arg ts "${hold_ts}" \'map(select(.kind=="accepted" and .ts==$ts)) | if length==1 then .[0].seq else empty end\' "${SNAP[p]}")" || return 1')
    expect(body).toContain('bun "${SCENARIO_FIXTURES}/stub-submission-audit.ts" worker-typed "${KEY[p]}" "${head}" "${SNAP[p]}"')
    expect(body.indexOf('snapshot p')).toBeLessThan(body.indexOf('head="$(jq'))
    expect(body.indexOf('head="$(jq')).toBeLessThan(body.indexOf('bun "${SCENARIO_FIXTURES}'))
    const call = "wait_until 30 'unanswered-post head was not dispatched after its Post Hold' live_head_dispatched"
    const cron = phase.indexOf('injected p cron "${cron_sender}" "${cron_text}"')
    const callAt = phase.indexOf(call)
    const snapshot = phase.indexOf('\nsnapshot p\nlive_head_only()')
    expect(cron).toBeGreaterThanOrEqual(0)
    expect(callAt).toBeGreaterThan(cron)
    expect(snapshot).toBeGreaterThan(callAt)
    expect(phase.slice(callAt + call.length, snapshot).trim()).toBe('')
    // The shared command selects the route from AD, including legacy sent evidence.
    const audit = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-submission-audit.ts'), 'utf8')
    expect(audit).toContain("if (row.busy_send !== 'covered') return queue.some(r => r.kind === 'sent' && r.seq === seq)")
    expect(audit).toContain("if (mode === 'worker-typed') process.exitCode = workerTypedPart(row, queue, hooks, seq) ? 0 : 1")
  })
})


describe('reaction alpha_typed route evidence', () => {
  test('covered submissions need exact worker take-in; legacy still waits for sent', async () => {
    const { workerTypedPart, textHash } = await import('./integration/fixtures/stub-submission-audit.ts')
    const source = readFileSync(join(import.meta.dir, 'integration/test-50-reaction-notices.sh'), 'utf8')
    const declaration = source.match(/^alpha_typed\(\) \{\n[\s\S]*?^\}/m)![0]
    const root = mkdtempSync(join(tmpdir(), 'cscb-typed-route-'))
    try {
      for (const covered of [false, true]) for (const taken of [false, true]) {
        const row = { busy_send: covered ? 'covered' : undefined, instance_id: 'cscb_alpha', session_id: 'session' }
        const queue = [{ kind: 'fixed', seq: 1, parts: ['hello'] }, { kind: covered ? 'submitted' : 'sent', seq: 1,
          part: 1, at: 1000, instance_id: row.instance_id, session_id: row.session_id, delivery_request_id: 'request' }]
        const hooks = taken ? [{ command: 'submitted', text_hash: textHash('hello'), at: '1.1', ...row }] : []
        const typed = workerTypedPart(row, queue, hooks, 1)
        const result = spawnSync('/bin/bash', ['-c', `${declaration}
TURN_WAIT_S=1; ALPHA_TURNS=0; ALPHA_KEY=alpha; ALPHA_JOURNAL=queue; ALPHA_HOOK_RECORD=hooks; SUBMITTED_COMMAND=submitted; SCENARIO_FIXTURES=fixtures
wait_until() { shift 2; "$@" || exit 7; }
has_kind() { [[ "$2" == sent && '${covered}' == false ]]; }
bun() { if [[ \"$2\" == worker-route ]]; then printf '${covered ? 'covered' : 'legacy'}'; else [[ '${typed}' == true ]]; fi; }
hooks_at_least() { [[ '${taken}' == true ]]; }
ev() { printf '${taken ? 1 : 0}'; }
fail() { exit 8; }
alpha_typed fixture 1`], { encoding: 'utf8', timeout: 1000, env: hostSafeChildEnv(root, { tools: [] }) })
        expect({ covered, taken, status: result.status, stderr: result.stderr }).toEqual({ covered, taken, status: taken ? 0 : 7, stderr: '' })
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})


// Actual scenario declarations, synthetic journals and fake process transport.
// The covered assertion implementation runs in-process; no native AD is loaded.
describe('F1 route-aware held, FIFO and negative scenario predicates', () => {
  const declaration = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))?.[0]
  const script = (number: number) => readFileSync(join(import.meta.dir, 'integration', readdirSync(join(import.meta.dir, 'integration')).find(n => n.startsWith(`test-${number}-`))!), 'utf8')
  function fixture(covered: boolean, count: number, held = false, manual = held) {
    const row = { busy_send: covered ? 'covered' : undefined, instance_id: 'cscb_alpha', session_id: 'session' }
    const queue: any[] = [], hooks: any[] = []
    for (let seq = 1; seq <= count; seq++) {
      const text = `item-${seq}`, at = seq * 1000
      queue.push({ kind: 'accepted', seq, source: 'interject', sender: 'fixture', ts: `${seq}.001`, text, received_at: at - 100 },
        { kind: 'fixed', seq, parts: [text] })
      if (held && seq > 1) continue
      queue.push(covered ? { kind: 'submitted', seq, part: 1, attempt: seq, at, ...row, delivery_request_id: `request-${seq}` } :
        { kind: 'sent', seq, part: 1, at })
      hooks.push({ command: 'submitted', event: manual ? 'UserPromptSubmit' : 'none', text_hash: createHash('sha256').update(text).digest('hex'),
        ...row, at: String((at + 10) / 1000) })
      if (!held || covered) queue.push({ kind: 'delivered', seq, part: 1, at: at + 30,
        receipt: { path: covered ? 'agent-director:get-delivery' : 'transcript', uuid: `request-${seq}` }, ad: { session_id: row.session_id } })
      if (!held) hooks.push({ ...hooks.at(-1), command: manual ? 'receipt' : 'ordinary-receipt', event: manual ? 'Stop' : 'none', at: String((at + 50) / 1000) })
      if (!held && !manual) hooks.push({ ...hooks.at(-1), command: 'ordinary-stop', event: 'Stop', at: String((at + 60) / 1000) })
    }
    return { row, queue, hooks }
  }
  async function check(kind: string, covered: boolean, mutation: string, expectedPass = mutation === 'valid') {
    const held = ['head46', 'head66', 'negative50', 'pending67'].includes(kind)
    const f = fixture(covered, kind.endsWith('66') ? 7 : kind === 'order47' ? 3 : 2, held, held || kind === 'order66')
    const reference = f.queue.filter(r => r.kind === 'accepted').map(r => ({ ...r }))
    const mode = kind.startsWith('head') ? 'held' : kind.startsWith('order') ? 'fifo' : kind === 'negative50' ? 'held-items' : kind === 'completed65' ? 'completed' : kind === 'drained50' ? 'drained' : kind === 'pending67' ? 'pending' : 'undispatched'
    const args = kind === 'head46' ? ['1.001', '2.001', '2'] : kind === 'head66' ? ['1.001', '-', '7'] : kind === 'order47' ? ['open'] : kind === 'order66' ? ['1.001', '7'] : kind === 'negative50' ? ['1', '2'] : ['withdrawn50', 'restart50', 'fungible50'].includes(kind) ? ['2'] : kind === 'pending67' ? ['1.001'] : kind === 'completed65' ? ['1.001'] : []
    if (['withdrawn50', 'restart50', 'fungible50'].includes(kind)) { f.queue = f.queue.filter(r => r.kind === 'accepted' && r.seq === 2); f.hooks = [] }
    // AC2's distinct held-items mode observes the still-open holder as well
    // as its untaken successors. Keep that evidence in the extracted harness.
    if (kind === 'pending67') {
      f.queue = [{ kind: 'accepted', seq: 1, source: 'slack', channel: 'CROOM', key: { chat_id: 'CROOM', ts: '1.001' }, ts: '1.001', text: 'item-1', user: 'HUMAN', via: 'receive_all_shared' }]; f.hooks = []
    }
    if (mutation === 'early') {
      if (mode === 'fifo') {
        f.queue.find(r => r.seq === 2 && ['sent', 'submitted'].includes(r.kind))!.at = 1020
        if (covered) f.hooks.find(h => h.command === 'submitted' && h.text_hash === createHash('sha256').update('item-2').digest('hex'))!.at = '1.02'
      }
      else {
        f.queue.push({ kind: covered ? 'submitted' : 'sent', seq: kind === 'pending67' ? 1 : 2, part: 1, at: 1010, ...f.row, delivery_request_id: 'early' })
        // Covered intent alone is legal behind the open holder. The negative
        // must instead plant actual worker input before that turn ends.
        if (kind === 'negative50' && covered) f.hooks.push({ ...f.hooks[0], text_hash: createHash('sha256').update('item-2').digest('hex'), at: '1.02' })
      }
    }
    if (mutation === 'held-intent') f.queue.push({ kind: 'submitted', seq: 2, part: 1, at: 1010, ...f.row, delivery_request_id: 'held-successor' })
    if (mutation === 'reversed-submission') {
      f.queue.find(r => r.seq === 2 && r.kind === 'submitted')!.at = 1001
      f.hooks.find(h => h.command === 'submitted' && h.text_hash === createHash('sha256').update('item-2').digest('hex'))!.at = '1.005'
    }
    if (mutation === 'reversed-receipt') {
      f.queue.find(r => r.seq === 2 && r.kind === 'submitted')!.at = 1020
      f.hooks.find(h => h.command === 'submitted' && h.text_hash === createHash('sha256').update('item-2').digest('hex'))!.at = '1.02'
      f.hooks.find(h => ['receipt', 'ordinary-receipt'].includes(h.command) && h.text_hash === createHash('sha256').update('item-2').digest('hex'))!.at = '1.04'
    }
    if (mutation === 'foreign-request') f.queue.filter(r => r.kind === 'delivered').forEach(r => { r.receipt.uuid = 'foreign-request' })
    if (mutation === 'before-control') {
      f.queue.find(r => r.seq === 2 && r.kind === 'submitted')!.at = 1040
      f.hooks.find(h => h.command === 'submitted' && h.text_hash === createHash('sha256').update('item-2').digest('hex'))!.at = '1.04'
    }
    if (mutation === 'released-head') f.hooks.push({ ...f.hooks[0], command: 'receipt', event: 'Stop', at: '1.05' })
    if (mutation === 'missing-stop') f.hooks = f.hooks.filter(h => h.command !== 'ordinary-stop').map(h => h.command === 'receipt' ? { ...h, event: 'none' } : h)
    if (kind === 'pending67' && !covered && mutation === 'early') f.queue.at(-1).kind = 'delivered'
    if (mutation === 'missing-take') f.hooks = []
    if (mutation === 'missing-receipt') f.hooks = f.hooks.filter(h => !['ordinary-receipt', 'receipt'].includes(h.command))
    if (mutation === 'foreign-take') f.hooks = f.hooks.map(h => ({ ...h, session_id: 'foreign' }))
    const module = await import('./integration/fixtures/stub-submission-audit.ts') as any
    // Before repair the original declarations never call this transport; their
    // own jq checks still run, exposing both false negatives and false positives.
    const okay = typeof module.coveredScenarioAssertion === 'function'
      ? module.coveredScenarioAssertion(mode, f.row, f.queue, f.hooks, args, reference) : true
    const root = mkdtempSync(join(tmpdir(), 'cscb-f1-predicate-'))
    try {
      const path = join(root, 'queue.jsonl'), ref = join(root, 'reference.jsonl')
      writeFileSync(path, f.queue.map(r => JSON.stringify(r)).join('\n') + '\n')
      writeFileSync(ref, reference.map(r => JSON.stringify(r)).join('\n') + '\n')
      let body = ''
      if (kind === 'head46') body = declaration(script(46), 'head_only')! + '\nhead_only'
      if (kind === 'order47') body = declaration(script(47), 'old_queue_delivered')! + '\nold_queue_delivered alpha "$HOME/reference.jsonl"'
      if (kind === 'head66' || kind === 'order66') {
        const source = script(66), name = kind === 'head66' ? 'live_head_only' : 'live_fifo_order'
        const declared = declaration(source, name)
        const jq = [...source.matchAll(/jq -se --arg ts "\$\{hold_ts\}" '[\s\S]*? > \/dev\/null \|\| fail '[^']+'/g)]
        body = declared ? declared + `\n${name}` : jq[kind === 'head66' ? 0 : 1]![0]
      }
      if (['withdrawn50', 'restart50', 'fungible50'].includes(kind)) { f.queue = f.queue.filter(r => r.kind === 'accepted' && r.seq === 2); f.hooks = [] }
    if (kind === 'negative50') {
        const source = script(50), start = source.indexOf('# Durable and held:')
        body = (declaration(source, 'expect_undispatched') ?? '') + '\n' + source.slice(start, source.indexOf('if [[ "${ALPHA_ROUTE}" == legacy ]]; then', start))
      }
      if (['withdrawn50', 'restart50', 'fungible50'].includes(kind)) {
        const source = script(50)
        let start: number, end: number
        if (kind === 'restart50') {
          const at = source.indexOf('expect_kind "AC3: after the restart"')
          start = source.lastIndexOf('expect_undispatched "AC3: after the restart"', at)
          if (start < 0) start = source.lastIndexOf('for kind in fixed sent delivered', at)
          end = source.indexOf('\ndone', at) + 5
        } else {
          const at = source.indexOf(`expect_kind "${kind === 'withdrawn50' ? 'AC5' : 'fungible'}: withdrawn seq`)
          start = source.lastIndexOf('for seq in "${WITHDRAWN_SEQS[@]}"', at)
          end = source.indexOf('\ndone', at) + 5
        }
        body = (declaration(source, 'expect_undispatched') ?? '') + '\n' + source.slice(start, end)
      }
      if (kind === 'completed65') body = declaration(readFileSync(join(import.meta.dir, 'integration/lib/shared-channel-recovery.sh'), 'utf8'), 'delivered_original')! + '\ndelivered_original p 1.001'
      if (kind === 'drained50') {
        const source = script(50)
        body = [declaration(source, 'alpha_drained'), declaration(source, 'expect_drained')].filter(Boolean).join('\n') + '\nexpect_drained fixture'
      }
      if (kind === 'pending67') {
        writeFileSync(join(root, 'restoration-case-live.jsonl'), readFileSync(path))
        writeFileSync(join(root, 'restoration-queue-before.jsonl'), JSON.stringify(f.queue[0]) + '\n')
        writeFileSync(join(root, 'restoration-completed-before.jsonl'), '')
        body = declaration(script(67), 'restoration_pending_preserved')! + '\nrestoration_pending_preserved case'
      }
      expect(body).not.toContain('undefined')
      const result = spawnSync('/bin/bash', ['-c', `set -eu
SCENARIO_FIXTURES=fixtures; ALPHA_KEY=alpha; ALPHA_JOURNAL="$HOME/queue.jsonl"; EVIDENCE="$HOME"; LOG=unused; CASE=case; RECORD_WAIT_S=1; TURN_WAIT_S=1
declare -A SNAP=([p]="$HOME/queue.jsonl" [alpha]="$HOME/queue.jsonl") KEY=([p]=alpha) LABEL=([alpha]=alpha)
head_ts=1.001; tail_ts=2.001; hold_ts=1.001; restore_queue_ts=1.001; restore_queue_text=item-1; HUMAN=HUMAN; A=CROOM
AC2_SEQS=(2); AC2_MID_SEQ=2; H0_SEQ=1; WITHDRAWN_SEQS=(2); DUP_SEQ=2
snapshot() { :; }; drain() { :; }; retained_queue_keys() { :; }
fail() { exit 7; }; wait_until() { shift 2; "$@" || exit 7; }
bun() { [[ "$2" == worker-scenario && "$5" == '${mode}' ]] || exit 8; ${kind === 'negative50' ? '[[ "$#" == 7 && "$6" == "$H0_SEQ" && "$7" == 2 ]] || exit 8;' : ''} ${covered && !okay ? 'return 1' : `printf '${covered ? 'covered' : 'legacy'}'`}; }
ev() { if [[ "$1" == drained ]]; then return 0; fi; shift; jq -sr --argjson s "$2" --arg k "$3" '[.[]|select(.seq==$s and .kind==$k)]|length' "$1"; }
expect_kind() { local n; n=$(ev count "$ALPHA_JOURNAL" "$2" "$3"); [[ "$n" == "$4" ]] || fail; }
shared_queue_receipts() { printf '{"complete":false,"incomplete":1,"first_incomplete":[{"seq":1,"receipted_parts":0}]}'; }
${body}`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['jq', 'cat'] }) })
      expect({ kind, covered, mutation, passed: result.status === 0, stderr: result.stderr }).toEqual({ kind, covered, mutation,
        passed: expectedPass, stderr: '' })
      expect(result.status).not.toBe(8)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
  for (const kind of ['head46', 'order47', 'head66', 'order66', 'negative50', 'withdrawn50', 'restart50', 'fungible50', 'completed65', 'drained50', 'pending67']) {
    for (const covered of [false, true]) {
      test(`${kind}: ${covered ? 'covered' : 'legacy'} valid history`, () => check(kind, covered, 'valid'))
      if (!['completed65', 'drained50'].includes(kind)) {
        if (covered && kind.startsWith('order')) {
          test(`${kind}: covered rejects worker submission in reverse Pair order`, () => check(kind, true, 'reversed-submission'))
          test(`${kind}: covered accepts worker submission before predecessor receipt`, () => check(kind, true, 'early', true))
        } else test(`${kind}: ${covered ? 'covered' : 'legacy'} early/overtaking negative`, () => check(kind, covered, 'early'))
      }
    }
    if (kind.startsWith('order')) {
      test(`${kind}: covered rejects receipt in reverse Pair order`, () => check(kind, true, 'reversed-receipt'))
      test(`${kind}: covered accepts worker submission before predecessor control`, () => check(kind, true, 'before-control', true))
    }
    if (kind === 'negative50') test(`${kind}: covered accepts an intent behind its open holder`, () => check(kind, true, 'held-intent', true))
    if (kind.startsWith('head')) test(`${kind}: covered refuses a head already released by its control`, () => check(kind, true, 'released-head'))
    if (kind.startsWith('order')) test(`${kind}: covered requires its recorded Stop`, () => check(kind, true, 'missing-stop'))
    if (['head46', 'head66', 'order47', 'order66', 'completed65', 'drained50'].includes(kind)) {
      test(`${kind}: covered rejects a foreign delivery request`, () => check(kind, true, 'foreign-request'))
      test(`${kind}: covered rejects foreign take-in`, () => check(kind, true, 'foreign-take'))
      if (!kind.startsWith('head')) test(`${kind}: covered rejects missing receipt`, () => check(kind, true, 'missing-receipt'))
    }
  }
})

// ---------------------------------------------------------------------------
// The forced resume seam is an integration-only diagnostic (approved
// exception to SR-4.6's pre-resume comparison): no production source calls or
// references `_forceResumeForPersona`, its defining module included. Its
// exported definition is allowed, and so are comments and strings that name it
// (they are no reference); test files and integration drivers may call it.
// Parsed with the TypeScript parser, so text is never mistaken for code.
// ---------------------------------------------------------------------------

const FORCED_RESUME_SEAM = '_forceResumeForPersona'

/** Every production use of the forced resume seam in `text`: any identifier or string-keyed access naming it, except its own declaration's name. */
function forcedResumeUses(file: string, text: string): string[] {
  const source = parseSource(file, text)
  const uses: string[] = []
  forEachNode(source, (node) => {
    const named = ts.isIdentifier(node) ? node.text : (ts.isStringLiteralLike(node) && node.parent !== undefined && ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) ? node.text : undefined
    if (named !== FORCED_RESUME_SEAM) return
    if (ts.isFunctionDeclaration(node.parent) && node.parent.name === node) return
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    uses.push(`${file}:${line + 1}: ${node.parent.getText(source).replace(/\s+/g, ' ').slice(0, 120)}`)
  })
  return uses
}

describe('no production source calls or references the forced resume seam', () => {
  test('the real src/: the one exported definition in session-manager.ts, and no use anywhere', () => {
    const definitions = SRC_FILES.flatMap(([file, text]) => {
      const found: string[] = []
      forEachNode(parseSource(file, text), (node) => { if (ts.isFunctionDeclaration(node) && node.name?.text === FORCED_RESUME_SEAM) found.push(file) })
      return found
    })
    expect(definitions).toEqual(['session-manager.ts'])
    expect(SRC_FILES.flatMap(([file, text]) => forcedResumeUses(file, text))).toEqual([])
  })

  // The matcher's controls: forbidden uses are found, harmless text is not, so an empty matcher cannot pass.
  test.each<[string, string, string, number]>([
    ['a call from another module', 'restart.ts', `import { ${FORCED_RESUME_SEAM} } from './session-manager.ts'\nawait ${FORCED_RESUME_SEAM}(persona, config)`, 2],
    ['a local call in its defining module', 'session-manager.ts', `export function ${FORCED_RESUME_SEAM}() { return 1 }\nconst answer = ${FORCED_RESUME_SEAM}()`, 1],
    ['a reference handed on', 'server.ts', `const seams = { resume: sessionManager.${FORCED_RESUME_SEAM} }`, 1],
    ['a string-keyed access', 'server.ts', `const resume = sessionManager['${FORCED_RESUME_SEAM}']`, 1],
    ['the definition alone', 'session-manager.ts', `export function ${FORCED_RESUME_SEAM}() { return 1 }`, 0],
    ['a comment and a string naming it', 'session-manager.ts', `// see ${FORCED_RESUME_SEAM}\nconst note = '${FORCED_RESUME_SEAM} is integration-only'`, 0],
  ])('%s: the findings its row expects', (_label, file, text, count) => {
    expect(forcedResumeUses(file, text)).toHaveLength(count)
  })
})

// Execute Test 72's own jq programs and complete peer observer; no scenario,
// worker, image marker or native client is started by these inert controls.
describe('Test 72 Agent Delivery predicates on verified host jq', () => {
  const source = readFileSync(join(import.meta.dir, 'integration/test-72-fmk-agent-delivery.sh'), 'utf8')
  const helper = (name: string) => {
    const matches = [...source.matchAll(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'gm'))]
    expect(matches).toHaveLength(1)
    return matches[0]![0]
  }
  const program = (name: string, prefix: RegExp) => {
    const matches = [...helper(name).matchAll(prefix)]
    expect(matches).toHaveLength(1)
    return matches[0]![1]!
  }
  const ready = program('t72_ready', /jq -e --arg id[^']*'([^']+)'/g)
  const resume = program('t72_check', /jq -e --arg sid[^']*'([^']+)'/g)
  const peer = program('t72_peer_unchanged', /jq -e --arg id[^']*'([^']+)'/g)
  const row = { instance_id: 'peer-id', labels: { persona: 'peer-key', service: 'cscb' }, agent: 'claude', cwd: '/inert/peer',
    state: 'waiting', session_id: 'native-peer', jsonl_path: '/inert/peer/native.jsonl', busy_send: 'not_covered' }
  let home: string
  beforeEach(() => { home = mkdtempSync(join(process.env.HOME!, 't70-jq-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  const run = (filter: string, value: unknown) => spawnSync('jq', ['-e', '--arg', 'id', row.instance_id,
    '--arg', 'key', row.labels.persona, '--arg', 'coverage', row.busy_send, '--arg', 'cwd', row.cwd,
    '--arg', 'sid', row.session_id, filter], { input: JSON.stringify(value), encoding: 'utf8', timeout: 2000,
    env: hostSafeChildEnv(home, { tools: ['jq'] }) })
  test('jq executable is verified jq 1.6 or jq 1.7.x', () => {
    expect(hostJqVersion, `jq prerequisite: require verified jq 1.6 or jq 1.7.x; found ${hostJqVersion}`)
      .toMatch(/^jq-1\.(?:6|7(?:\.\d+)?)$/)
  })
  test.each([
    ['valid row', ready, row, true],
    ['wrong identity', ready, { ...row, instance_id: 'foreign' }, false],
    ['wrong persona', ready, { ...row, labels: { ...row.labels, persona: 'foreign' } }, false],
    ['wrong coverage', ready, { ...row, busy_send: 'covered' }, false],
    ['empty session', ready, { ...row, session_id: '' }, false],
    ['empty path', ready, { ...row, jsonl_path: '' }, false],
    ['null path', ready, { ...row, jsonl_path: null }, false],
    ['valid separate resume', resume, { argv: ['--resume', row.session_id] }, true],
    ['valid equals resume', resume, { argv: ['--resume=' + row.session_id] }, true],
    ['missing resume', resume, { argv: ['--model', 'fixture'] }, false],
    ['missing resume value', resume, { argv: ['--resume'] }, false],
    ['wrong resume', resume, { argv: ['--resume', 'foreign'] }, false],
    ['duplicate resume', resume, { argv: ['--resume', row.session_id, '--resume=' + row.session_id] }, false],
    ['unchanged peer', peer, row, true],
    ['changed peer instance', peer, { ...row, instance_id: 'foreign' }, false],
    ['changed peer session', peer, { ...row, session_id: 'foreign' }, false],
    ['changed peer coverage', peer, { ...row, busy_send: 'covered' }, false],
    ['changed peer state', peer, { ...row, state: 'working' }, false],
  ] as const)('%s', (_label, filter, value, passes) => {
    const result = run(filter, value)
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull(); expect(result.stderr).toBe('')
    expect(result.status).toBe(passes ? 0 : 1); expect(result.stdout.trim()).toBe(String(passes))
  })

  const launchObserver = helper('t72_check')
  const decodeWords = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    .match(/^_scenario_eval_words\(\) \{[\s\S]*?^\}/m)![0]
  const launchStart = launchObserver.indexOf('    while IFS=')
  const launchEnd = launchObserver.indexOf('    record=', launchStart)
  expect(launchStart).toBeGreaterThan(0); expect(launchEnd).toBeGreaterThan(launchStart)
  const launchBody = launchObserver.slice(launchStart, launchEnd)
  const launchCall = (verb: string, extra = '') => `${verb}\t--instance-id peer-id --delivery typed ${verb === 'spawn' ? '--template fixture-template ' : ''}${extra}`
  const spawnCall = launchCall('spawn'), resumeCall = launchCall('resume')
  test.each([
    ['fresh spawn', 'fresh', [spawnCall], 0, 1, true],
    ['direct resume', 'resume', [resumeCall], 0, 1, true],
    ['refused probe then resume', 'resume', [spawnCall, resumeCall], 1, 1, true],
    ['fresh fallback alone', 'resume', [spawnCall], 1, 1, false],
    ['fresh fallback then resume', 'resume', [spawnCall, resumeCall], 0, 2, false],
    ['unproven probe', 'resume', [spawnCall, resumeCall], 0, 1, false],
    ['reuse spawn', 'resume', [launchCall('spawn', '--reuse-finished'), resumeCall], 1, 1, false],
    ['equals reuse spawn', 'resume', [launchCall('spawn', '--reuse-finished=true'), resumeCall], 1, 1, false],
    ['equals false reuse spawn', 'resume', [launchCall('spawn', '--reuse-finished=false'), resumeCall], 1, 1, false],
    ['equals empty reuse spawn', 'resume', [launchCall('spawn', '--reuse-finished='), resumeCall], 1, 1, false],
    ['quoted equals reuse spawn', 'resume', [launchCall('spawn', '"--reuse-finished=true"'), resumeCall], 1, 1, false],
    ['duplicate probes', 'resume', [spawnCall, spawnCall, resumeCall], 2, 1, false],
    ['probe after resume', 'resume', [resumeCall, spawnCall], 1, 1, false],
    ['wrong probe delivery', 'resume', [spawnCall.replace('delivery typed', 'delivery busy_send'), resumeCall], 1, 1, false],
    ['wrong probe template', 'resume', [spawnCall.replace('fixture-template', 'foreign'), resumeCall], 1, 1, false],
    ['extra actual worker', 'resume', [spawnCall, resumeCall], 1, 2, false],
    ['duplicate resume', 'resume', [resumeCall, resumeCall], 0, 2, false],
  ] as const)('actual Launch observer: %s', (_label, kind, raw, diagnostics, workers, passes) => {
    const calls = raw.map((line, i) => `${i+1}\t${i+1}\t123\t${line.split('\t')[0]}\tpeer-id\t${line.split('\t')[1]}`).join('\n')
    const code = `set -euo pipefail
choice=typed; leg=control; kind="$KIND"; calls="$CALLS"; launches=0; probes=0
words=()
${decodeWords}
declare -A ID=([typed]=peer-id) TEMPLATE=([typed]=fixture-template) COLLISIONS=([typed]=0) COUNT=([typed]=0)
fail() { printf '%s\\n' "$*" >&2; exit 1; }
t72_collision_count() { printf '%s' "$DIAGNOSTICS"; }
t72_count() { printf '%s' "$WORKERS"; }
${launchBody}
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: ['bash'], extras: { KIND: kind, CALLS: calls, DIAGNOSTICS: String(diagnostics), WORKERS: String(workers) } }) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    expect(result.status).toBe(passes ? 0 : 1)
    if (passes) expect(result.stderr).toBe('')
  })

  const peerRetry = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
    .match(/^ad_capture_retry\(\) \{[\s\S]*?^\}/m)![0]
  const peerHelpers = helper('t72_peer_mcp') + '\n' + helper('t72_peer_unchanged')
  test.each(['unchanged', 'peer-send-keys', 'peer-new-connection', 'peer-reconnect'])('complete peer observer: %s', mode => {
    writeFileSync(join(home, 'row.json'), JSON.stringify(row))
    const original = { event: 'connected', session_id: 'mcp-original', pid: 321 }
    const replacement = { ...original, session_id: 'mcp-new' }
    writeFileSync(join(home, 'sessions.jsonl'), JSON.stringify(original) + '\n')
    // Same AD row and launch count throughout. Reconnect mode adds the exact
    // otherwise invisible peer command and a new MCP connection identity.
    const code = `set -euo pipefail
declare -A ID=([typed]=peer-id) SID=([typed]=native-peer) COVERAGE=([typed]=not_covered) WORK=([typed]="$FIXTURE_ROOT")
MARK=100
AD_OUT="$FIXTURE_ROOT/row.json"; AD_RC=0
fail() { printf '%s\\n' "$*" >&2; exit 1; }
require_ci_image() { :; }; require_scenario_home() { :; }
${peerRetry}
ad_capture() { [[ "$*" == 'get --instance-id peer-id' ]]; }
t72_count() { printf '3\\n'; }
stub_session_sessions() { cat "$FIXTURE_ROOT/sessions.jsonl"; }
cscb_ad_count_between() {
  if [[ "$3" == send-keys && ( "$MODE" == peer-send-keys || "$MODE" == peer-reconnect ) ]]; then
    [[ "$4" == peer-id ]] || exit 2
    printf '1\\n' # recorded peer: send-keys --text /mcp reconnect slack-channel-router
  else printf '0\\n'; fi
}
${peerHelpers}
before="$(t72_peer_mcp typed)"
if [[ "$MODE" == peer-new-connection || "$MODE" == peer-reconnect ]]; then printf '%s\\n' "$REPLACEMENT" >> "$FIXTURE_ROOT/sessions.jsonl"; fi
t72_peer_unchanged typed 3 "$before"
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'cat'], extras: { FIXTURE_ROOT: home, MODE: mode, REPLACEMENT: JSON.stringify(replacement) } }) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    expect(result.status).toBe(mode === 'unchanged' ? 0 : 1)
    expect(result.stderr).toBe(mode === 'unchanged' ? '' : mode === 'peer-new-connection'
      ? 'named restart changed its peer MCP connection\n' : 'named restart touched its peer\n')
  })

  // The CLI region observer and its rule helpers, extracted as they ship, over
  // synthetic shim rows and `.errors` native answers: an ordinary run, then a handoff.
  const scenarioSource = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const inWindow = scenarioSource.match(/^_scenario_in_window\(\) \{[\s\S]*?^\}/m)![0]
  const SPACING = AD_CALL_TRY_SPACING_MS
  test('Test 72 takes the retry policy from the production exports and sets nothing aside by timing', () => {
    expect(source).toContain('T72_CALL_TRIES="$(bun "${PRINTER}" AD_CALL_TRIES)"')
    expect(source).toContain('T72_RETRY_SPACING_MS="$(bun "${PRINTER}" AD_CALL_TRY_SPACING_MS)"')
    expect(source).not.toMatch(/T72_POLL_FOLLOW_US|T72_SWEEP_US|T72_RETRY_MIN_US|T72_RETRY_MAX_US|T72_CALL_TRIES=[0-9]/)
    // The opt-in record exists before the first server starts.
    expect(source.indexOf('( umask 077; : > "${SCENARIO_AD_SHIM_LOG}.errors" )')).toBeGreaterThan(-1)
    expect(source.indexOf('( umask 077; : > "${SCENARIO_AD_SHIM_LOG}.errors" )')).toBeLessThan(source.indexOf('start_server --live'))
  })
  const regionHelpers = ['t72_call_ends', 't72_call_errors', 't72_carries_id', 't72_retry', 't72_cli_regions', 't72_move_check'].map(helper).join('\n')
  const regionPrelude = [
    'set -euo pipefail',
    `T72_CALL_TRIES=${AD_CALL_TRIES} T72_RETRY_SPACING_US=${AD_CALL_TRY_SPACING_MS * 1000}`,
    'declare -A T72_END=() T72_ERR=() T72_ANSWERED=() ID=([typed]=cscb_target) ORDINARY_SERVER_READS=()',
    'SERVER_PID=500',
    'SCENARIO_AD_SHIM_LOG="$FIXTURE_ROOT/shim.log"',
    "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
    inWindow,
    '_scenario_cscb_ad_rows() {',
    '    local line pos',
    '    [[ "$1" == t72_cli_regions && -z "$2" && -z "$3" && "$6" == with-pid ]] || exit 3',
    '    while IFS= read -r line; do',
    "        pos=\"${line%%$'\\t'*}\"",
    "        if _scenario_in_window \"$pos\" \"$4\" \"$5\"; then printf '%s\\n' \"$line\"; fi",
    '    done < "$FIXTURE_ROOT/rows"',
    '    return 0',
    '}',
    regionHelpers,
  ].join('\n')
  // `err` is a get's recorded native answer: an AD error name, '-' for none,
  // 'duplicate' for two records of one call, 'untimed' for a busy record
  // without an answer time, 'untimed-first' for that record followed by a
  // timed busy record of the same call, or absent for no record.
  type RegionCall = { who: 'server' | 'cli'; verb: string; id?: string; args?: string; at: number; ms?: number; err?: string }
  const TARGET = 'cscb_target', SOURCE = 'source_agent', PEER = 'cscb_peer', BASE_US = 1797838600_000000
  const BUSY = 'ErrStoreBusy', OK = '-', OTHER = 'ErrSpawnNotFound', NONE = undefined
  const usText = (us: number) => `${Math.floor(us / 1e6)}.${String(us % 1e6).padStart(6, '0')}`
  const tick = (at: number, ms = 7): RegionCall => ({ who: 'server', verb: 'list', args: '--store-path \\~/state.db list --label service=cscb', at, ms })
  const srv = (verb: string, at: number, ms = 5, id = TARGET, extra = '', err?: string): RegionCall =>
    ({ who: 'server', verb, id, at, ms, err, args: `--store-path \\~/state.db ${verb} --instance-id ${id}${extra}` })
  const get = (at: number, err: string | undefined = OK) => srv('get', at, 5, TARGET, '', err)
  const cli = (verb: string, at: number, id = TARGET, ms = 5, err?: string): RegionCall => ({ who: 'cli', verb, id, at, ms, err })
  const version = (at: number): RegionCall => ({ who: 'cli', verb: 'version', args: 'version --json', at })
  // A tick that reads the Target: the poller's get starts 2 ms after the list returns.
  const polled = (at: number) => [tick(at), get(at + 9)]
  // One logical read made of physical gets with the given native answers and
  // durations (5 ms by default). Each next get starts `gap` ms after the
  // previous answer ended: the production spacing plus 5 ms by default.
  type Tries = { gap?: number; ms?: number[] }
  const tries = (at: number, answers: Array<string | undefined>, { gap = SPACING + 5, ms = [] }: Tries = {},
    make = (t: number, a: string | undefined, d: number) => srv('get', t, d, TARGET, '', a)) => {
    let t = at
    return answers.map((answer, k) => { const d = ms[k] ?? 5, call = make(t, answer, d); t += d + gap; return call })
  }
  const relaunch = (at: number, extra = '', answers: Array<string | undefined> = [OK], spacing?: Tries) => {
    const reads = tries(at + 20, answers, spacing)
    const resumeAt = reads[reads.length - 1]!.at + 10
    return [srv('status', at), srv('spawn', at + 10), ...reads, srv('resume', resumeAt, 50, TARGET, extra), get(resumeAt + 270)]
  }
  const cliOrdinary = (teardown: Array<string | undefined> = [OK], spacing?: Tries) => {
    const reads = tries(130, teardown, spacing, (t, a, d) => cli('get', t, TARGET, d, a))
    const after = reads[reads.length - 1]!.at - 130
    return [version(100), cli('get', 110, TARGET, 5, OK), cli('read-pane', 120), ...reads, cli('pause', 140 + after, TARGET, 200),
      cli('status', 500 + after), cli('status', 900 + after), cli('status', 1700 + after)]
  }
  const cliHandoff = () => [version(100), cli('get', 110, TARGET, 5, OK), cli('read-pane', 120), cli('get', 125, SOURCE, 5, OK),
    cli('get', 130, TARGET, 5, OK), cli('pause', 140, TARGET, 200), cli('status', 500), cli('status', 900), cli('get', 1800, TARGET, 5, OK)]
  // Both runs poll the Target once before the relaunch and tick read-free
  // after it, at different times: every poll read stays in the sequence.
  const ordinaryRun = (extra: RegionCall[] = [], answers?: Array<string | undefined>, spacing?: Tries) =>
    [...cliOrdinary(), ...polled(50), ...relaunch(400, '', answers, spacing), tick(9050), ...extra]
  const handoffRun = (extra: RegionCall[] = [], answers?: Array<string | undefined>, spacing?: Tries) =>
    [...cliHandoff(), ...polled(300), tick(350), ...relaunch(400, ' --resume-from source_agent', answers, spacing), tick(9950), ...extra]
  const regionFixture = (runs: RegionCall[][]) => {
    let pos = 0, pid = 1000
    const rows: string[] = [], ends: string[] = [], errors: string[] = [], marks = [0]
    runs.forEach((calls, r) => {
      const base = BASE_US + r * 100_000000
      for (const call of [...calls].sort((a, b) => a.at - b.at)) {
        pos += 1; pid += 1
        const parent = call.who === 'server' ? 500 : 600 + r
        const start = base + Math.round(call.at * 1000), end = start + Math.round((call.ms ?? 5) * 1000)
        const args = call.args ?? `--store-path \\~/state.db ${call.verb} --instance-id ${call.id}`
        rows.push([pos, usText(start), parent, call.verb, call.id ?? '-', args, pid].join('\t'))
        ends.push(['end-v1', usText(end), 0, pid, parent, usText(start)].join('\t'))
        // The shim's answer time: here the call's end.
        const record = (name: string, answered = usText(end)) => errors.push(['err-v1', name, answered, pid, parent, usText(start)].join('\t'))
        if (call.err === 'duplicate') { record(BUSY); record(BUSY) } else if (call.err === 'untimed') record(BUSY, '-')
        else if (call.err === 'untimed-first') { record(BUSY, '-'); record(BUSY) }
        else if (call.err !== undefined) record(call.err)
      }
      marks.push(pos)
    })
    writeFileSync(join(home, 'rows'), rows.join('\n') + '\n')
    writeFileSync(join(home, 'shim.log.ends'), ends.join('\n') + '\n')
    writeFileSync(join(home, 'shim.log.errors'), errors.map(line => line + '\n').join(''))
    return marks
  }
  const regions = (ordinary: RegionCall[], handoff: RegionCall[]) => {
    const [, first, second] = regionFixture([ordinary, handoff])
    const code = `${regionPrelude}
t72_cli_regions typed 0 "$FIRST" ordinary
t72_cli_regions typed "$FIRST" "$SECOND" handoff ${SOURCE} adopted
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 4000,
      env: hostSafeChildEnv(home, { tools: ['bash'], extras: { FIXTURE_ROOT: home, FIRST: String(first), SECOND: String(second) } }) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    return result
  }
  const busyThen = (n: number) => [...Array<string>(n).fill(BUSY), OK]
  test.each([
    ['different poll and read-free tick timing in each run', [], [], undefined, undefined, 'get,status,get,get', 0, 0],
    ['a native ErrStoreBusy retry in the ordinary run only', [], [], busyThen(1), undefined, 'get,status,get,get', 1, 0],
    ['native ErrStoreBusy retries up to the production try count in the handoff only', [], [], undefined, busyThen(AD_CALL_TRIES - 1),
      'get,status,get,get', 0, AD_CALL_TRIES - 1],
    ['the same native ErrStoreBusy retry in both runs', [], [], busyThen(1), busyThen(1), 'get,status,get,get', 1, 1],
    ['a retry exactly the production spacing after the busy answer ended', [], [], undefined, busyThen(1), 'get,status,get,get', 0, 1, { gap: SPACING }],
    ['a long-running busy get retried the production spacing after its answer', [], [], undefined, busyThen(1), 'get,status,get,get', 0, 1,
      { ms: [SPACING - 100] }],
    ['one more visible poll read in each run', polled(9500), polled(9700), undefined, undefined, 'get,status,get,get,get', 0, 0],
    ['a read-free tick-only window tail', [tick(10050), tick(11050)], [tick(10400), tick(11400), tick(12400)], undefined, undefined, 'get,status,get,get', 0, 0],
  ] as Array<[string, RegionCall[], RegionCall[], string[] | undefined, string[] | undefined, string, number, number, Tries?]>)(
    'CLI region observer accepts %s', (_label, ordinaryExtra, handoffExtra, ordinaryAnswers, handoffAnswers, sequence, ordinaryRetries, handoffRetries, spacing: Tries | undefined = undefined) => {
      // A default keeps the arity at the 8-value rows', so Bun sees no done callback.
      const result = regions(ordinaryRun(ordinaryExtra, ordinaryAnswers), handoffRun(handoffExtra, handoffAnswers, spacing))
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
      const lines = result.stdout.trim().split('\n')
      expect(lines).toHaveLength(3)
      expect(lines[0]).toMatch(new RegExp(`^recorded: Handoff call regions kind=ordinary original_gets=2 source_gets=0 .* relaunch=${sequence} server_retries=${ordinaryRetries} `))
      expect(lines[1]).toMatch(new RegExp(`^recorded: Handoff call regions kind=handoff original_gets=3 source_gets=1 .* relaunch=${sequence} server_retries=${handoffRetries} `))
      expect(lines[2]).toBe(`recorded: Handoff relaunch comparison leg=adopted persona=typed match=yes ordinary=${sequence} handoff=${sequence}`)
    })
  test('CLI region observer folds a native ErrStoreBusy teardown retry and keeps the healthy counts', () => {
    const result = regions([...cliOrdinary([BUSY, OK]), ...polled(50), ...relaunch(2400), tick(9050)], handoffRun())
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    expect(result.stdout).toContain('kind=ordinary original_gets=2 source_gets=0 precheck_probes=1 pauses=1 final_gets=0 cli_retries=1 ')
  })
  // Same-spacing controls: each pair differs from an accepted busy retry only
  // in the first get's native answer (success, another error, no record or a
  // duplicate record), on the ordinary side, the handoff side and the CLI teardown.
  const notBusy: Array<[string, string | undefined]> = [['success', OK], ['another AD error', OTHER], ['no error record', NONE], ['a duplicate record', 'duplicate'],
    ['a busy record without an answer time', 'untimed'], ['an untimed busy record then a timed one', 'untimed-first']]
  // The relaunch comparison is recorded diagnostic evidence: a mismatch prints
  // both sequences and fails nothing.
  const BASE_SEQ = 'get,status,get,get', EXTRA_GET_SEQ = 'get,status,get,get,get'
  const comparison = (result: ReturnType<typeof regions>, ordinarySeq: string, handoffSeq: string) => {
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    const lines = result.stdout.trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[2]).toBe(`recorded: Handoff relaunch comparison leg=adopted persona=typed match=no ordinary=${ordinarySeq} handoff=${handoffSeq}`)
  }
  test.each(notBusy)('CLI region observer counts a same-spacing server get after %s on either side', (_label, answer) => {
    comparison(regions(ordinaryRun([], busyThen(1)), handoffRun([], [answer, OK])), BASE_SEQ, EXTRA_GET_SEQ)
    comparison(regions(ordinaryRun([], [answer, OK]), handoffRun([], busyThen(1))), EXTRA_GET_SEQ, BASE_SEQ)
  })
  test.each(notBusy)('CLI region observer counts a same-spacing teardown get after %s', (_label, answer) => {
    const result = regions([...cliOrdinary([answer, OK]), ...polled(50), ...relaunch(2400), tick(9050)], handoffRun())
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: 'extra/out-of-order CLI get\n' })
  })
  test.each([
    ['an extra server Target pane probe', handoffRun([srv('read-pane', 600)]), 'get,status,get,read-pane,get'],
    ['an extra server Target get', handoffRun([get(1200)]), EXTRA_GET_SEQ],
    ['an extra get just after a read-free tick', handoffRun([tick(5000), get(5009)]), EXTRA_GET_SEQ],
    ['an extra get interleaved between relaunch calls', handoffRun([tick(403, 2), get(407)]), EXTRA_GET_SEQ],
    ['an extra get after a tick with a delayed end bound', handoffRun([tick(5000, 900), get(5910)]), EXTRA_GET_SEQ],
    ['an extra get after a dispatch gap', handoffRun([tick(5000), get(5600)]), EXTRA_GET_SEQ],
    ['an extra Target status adjacent to a peer status', handoffRun([srv('status', 5000), srv('status', 5040, 5, PEER)]), 'get,status,get,get,status'],
    ['a lone extra Target status', handoffRun([srv('status', 5000)]), 'get,status,get,get,status'],
    ['a busy get retried 1 ms before the production spacing after its answer', handoffRun([], busyThen(1), { gap: SPACING - 1 }), EXTRA_GET_SEQ],
    // Start-to-start spacing is met here, but the pause after the busy answer is 105 ms.
    ['a long-running busy get retried too soon after its answer', handoffRun([], busyThen(1), { ms: [SPACING - 100], gap: 105 }), EXTRA_GET_SEQ],
    ['one physical get past the production try count', handoffRun([], busyThen(AD_CALL_TRIES)), EXTRA_GET_SEQ],
    ['an extra id-less server call', handoffRun([{ who: 'server', verb: 'version', args: 'version --json', at: 600 }]), 'get,status,get,id-less-version,get'],
  ] as Array<[string, RegionCall[], string]>)('CLI region observer records, without failing, a relaunch mismatch from %s', (_label, handoff, handoffSeq) => {
    comparison(regions(ordinaryRun(), handoff), BASE_SEQ, handoffSeq)
  })
  test('CLI region observer still fails a handoff with no ordinary relaunch baseline', () => {
    const [, only] = regionFixture([handoffRun()])
    const code = `${regionPrelude}
t72_cli_regions typed 0 "$ONLY" handoff ${SOURCE} adopted
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 4000,
      env: hostSafeChildEnv(home, { tools: ['bash'], extras: { FIXTURE_ROOT: home, ONLY: String(only) } }) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: 'handoff has no ordinary relaunch baseline\n' })
  })
  test.each([
    ['a server Source get', ordinaryRun(), handoffRun([srv('get', 600, 5, SOURCE)]), 'server looked up the Source'],
    ['a second CLI version check', ordinaryRun([version(105)]), handoffRun(), 'CLI made an id-less call other than its one startup version check'],
    ['an id-less CLI list', ordinaryRun([{ who: 'cli', verb: 'list', args: '--store-path \\~/state.db list --label service=cscb', at: 1000 }]), handoffRun(),
      'CLI made an id-less call other than its one startup version check'],
    ['a busy teardown get retried 1 ms before the production spacing after its answer', [...cliOrdinary([BUSY, OK], { gap: SPACING - 1 }), ...polled(50), ...relaunch(2400)],
      handoffRun(), 'extra/out-of-order CLI get'],
    ['a long-running busy teardown get retried too soon after its answer', [...cliOrdinary([BUSY, OK], { ms: [SPACING - 100], gap: 105 }), ...polled(50), ...relaunch(2400)],
      handoffRun(), 'extra/out-of-order CLI get'],
    ['a CLI Source reread after the teardown', ordinaryRun(), handoffRun([cli('get', 1000, SOURCE)]), 'Source was reread or changed by CSCB'],
  ] as Array<[string, RegionCall[], RegionCall[], string]>)('CLI region observer rejects %s', (_label, ordinary, handoff, message) => {
    const result = regions(ordinary, handoff)
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: `${message}\n` })
  })

  // The shim's opt-in native-answer record, run from a scratch copy over a
  // fake AD that answers with the given stderr and exit status. Readiness and
  // absence need no wait: spawnSync returns only after the child's stdout and
  // stderr close, and the shim's forwarder holds that stderr until it has
  // appended its record; without the opt-in, or for another verb, the shim
  // starts no forwarder before its exec. A run takes about 15 ms on this host;
  // the child limit ends a stuck run well inside Bun's default 5 s test timeout.
  const SHIM_CHILD_TIMEOUT_MS = 2000
  const shimText = readFileSync(join(import.meta.dir, 'integration/fixtures/agent-director-shim.sh'), 'utf8')
  const runShim = (stderr: string, status: number, verb: string, optIn: boolean) => {
    const bin = join(home, 'bin'), shim = join(bin, 'agent-director'), log = join(bin, 'agent-director-shim.log')
    mkdirSync(bin, { recursive: true })
    writeFileSync(shim, shimText, { mode: 0o700 })
    writeFileSync(join(bin, 'stderr.txt'), stderr)
    writeFileSync(`${shim}.real`, `#!/bin/bash\nprintf '{"ok":1}\\n'\ncat "$(dirname "$0")/stderr.txt" >&2\nexit ${status}\n`, { mode: 0o700 })
    if (optIn) writeFileSync(`${log}.errors`, '', { mode: 0o600 })
    const result = spawnSync('bash', ['-p', shim, '--store-path', '~/state.db', verb, '--instance-id', 'cscb_own'], { encoding: 'utf8',
      timeout: SHIM_CHILD_TIMEOUT_MS, env: hostSafeChildEnv(home, { tools: ['bash', 'cat', 'dirname'] }) })
    // Date.now() drops the return time's fraction of a millisecond, so the
    // return happened before the end of that millisecond.
    const returnedBefore = (Date.now() + 1) * 1000
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    return { result, log, returnedBefore }
  }
  const microseconds = (text: string) => Number(text.split('.')[0]) * 1e6 + Number(text.split('.')[1])
  test.each([
    ['a native ErrStoreBusy answer', '{"err_name":"ErrStoreBusy","err_description":"store locked by secret-ish-holder"}\n', 1, BUSY],
    ['another native error', '{"err_name":"ErrSpawnNotFound","err_description":"secret-ish detail"}\n', 1, OTHER],
    ['a successful answer', '', 0, OK],
    ['a non-AD failure', 'plain failure text\n', 2, OK],
  ] as Array<[string, string, number, string]>)('AD shim records only the native error name and answer time of an opted-in get: %s', (_label, stderr, status, name) => {
    const { result, log, returnedBefore } = runShim(stderr, status, 'get', true)
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status, stdout: '{"ok":1}\n', stderr })
    const call = readFileSync(log, 'utf8').split('\n').find(line => line.startsWith('call\t'))!.split('\t')
    const text = readFileSync(`${log}.errors`, 'utf8')
    expect(text).not.toContain('secret-ish')
    expect(text.endsWith('\n') && text.split('\n')).toHaveLength(2)
    const [kind, recorded, answered, pid, ppid, start] = text.trimEnd().split('\t')
    expect([kind, recorded, pid, ppid, start]).toEqual(['err-v1', name, call[2], call[3], call[1]])
    // The answer ended after the call started and before the caller saw it.
    expect(answered).toMatch(/^\d{1,12}\.\d{6}$/)
    expect(microseconds(answered!)).toBeGreaterThanOrEqual(microseconds(call[1]!))
    expect(microseconds(answered!)).toBeLessThan(returnedBefore)
  })
  test.each([
    ['a get without the opt-in record', 'get', false],
    ['an opted-in status', 'status', true],
  ] as Array<[string, string, boolean]>)('AD shim records no native answer for %s', (_label, verb, optIn) => {
    const stderr = '{"err_name":"ErrStoreBusy","err_description":"x"}\n'
    const { result, log } = runShim(stderr, 1, verb, optIn)
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr })
    expect(existsSync(`${log}.errors`) ? readFileSync(`${log}.errors`, 'utf8') : null).toBe(optIn ? '' : null)
  })

  // The AD move check over a synthetic trail window and one successful resume.
  const resumeStart = BASE_US + 430_000, resumeEnd = resumeStart + 50_000, SESSION = 'reported-in-session'
  const iso = (us: number) => new Date(Math.floor(us / 1000)).toISOString()
  const moveEvent = (at: number, fields: Record<string, unknown> = {}) =>
    ({ event: 'ad.resume.moved_to_pending', instance_id: TARGET, session_id: SESSION, source: 'ad_resume', ts: iso(at), ...fields })
  test.each([
    ['one move inside the resume', [moveEvent(resumeStart + 20_000)], ''],
    ['a move stamped in the resume start millisecond', [moveEvent(resumeStart + 500)], ''],
    ['an extra Target move to a different session', [moveEvent(resumeStart + 20_000), moveEvent(resumeStart + 30_000, { session_id: 'other' })],
      'missing unique AD move to the reported-in session'],
    ['a move on the Source', [moveEvent(resumeStart + 20_000), moveEvent(resumeStart + 30_000, { instance_id: SOURCE })],
      'missing unique AD move to the reported-in session'],
    ['a Target restore', [moveEvent(resumeStart + 20_000), { event: 'ad.resume.restored', instance_id: TARGET, ts: iso(resumeStart) }],
      'missing unique AD move to the reported-in session'],
    ['no move', [], 'missing unique AD move to the reported-in session'],
    ['the one move to another session', [moveEvent(resumeStart + 20_000, { session_id: 'other' })], 'AD move names another session or origin'],
    ['the one move from another origin', [moveEvent(resumeStart + 20_000, { source: 'ad_recovery' })], 'AD move names another session or origin'],
    ['a move before the ordinary fallback', [moveEvent(resumeStart - 2_000)], 'AD move precedes the successful resume'],
    ['a move after the resume ended', [moveEvent(resumeEnd + 2_000)], 'AD move follows the successful resume'],
  ] as Array<[string, unknown[], string]>)('AD move check: %s', (_label, events, message) => {
    writeFileSync(join(home, 'trail.jsonl'), events.map(event => JSON.stringify(event) + '\n').join(''))
    const code = `${regionPrelude}
t72_move_check ${TARGET} ${SOURCE} ${SESSION} "$FIXTURE_ROOT/trail.jsonl" ${usText(resumeStart)} ${resumeEnd}
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 4000,
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'date'], extras: { FIXTURE_ROOT: home } }) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    expect({ status: result.status, stderr: result.stderr }).toEqual(message ? { status: 1, stderr: `${message}\n` } : { status: 0, stderr: '' })
  })
})


describe('covered snapshots and Test 24 passive capture', () => {
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const t24 = readFileSync(join(import.meta.dir, 'integration/test-24-fmk-stuck-launch.sh'), 'utf8')
  const declaration = (text: string, name: string) => {
    const matches = [...text.matchAll(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'gm'))]
    expect(matches).toHaveLength(1); return matches[0]![0]
  }
  const snapshot = declaration(scenario, 'covered_lifecycle_snapshot')
  const capture = declaration(t24, 'end_worker_evidence')
  let home: string
  beforeEach(() => { home = mkdtempSync(join(process.env.HOME!, 'covered-evidence-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  test.each(['covered', 'wrong-id', 'typed', 'working'])('exact snapshot helper admission: %s', mode => {
    writeFileSync(join(home, 'row.json'), JSON.stringify({ instance_id: mode === 'wrong-id' ? 'foreign' : 'own',
      state: mode === 'working' ? 'working' : 'waiting', busy_send: mode === 'typed' ? 'not_covered' : 'covered' }))
    writeFileSync(join(home, 'stub-claude-launches.jsonl'), '{"instance_id":"own"}\n{"instance_id":"foreign"}\n')
    const code = `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }
SCENARIO_BIN="$HOME"; AD_OUT="$HOME/row.json"; AD_RC=0
covered_lifecycle_row_snapshot() { [[ "$1" == own ]]; cp "$HOME/row.json" "$2"; }
flock() { shift 2; "$@"; }
${snapshot}
covered_lifecycle_snapshot own "$HOME/snapshot.json" 42`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'cp'] }) })
    expect(result.error).toBeUndefined(); expect(result.stderr).toBe('')
    expect(result.status).toBe(mode === 'covered' ? 0 : 4)
    if (mode === 'covered') expect(JSON.parse(readFileSync(join(home, 'snapshot.json'), 'utf8'))).toMatchObject({
      fixture_worker_launch_count: 1, fixture_server_pid: '42', busy_send: 'covered', instance_id: 'own' })
  })
  test.each(['none', 'count', 'trail'])('real cleanup captures the failed row before teardown; diagnostic reader failure=%s', readerFault => {
    writeFileSync(join(home, 'stub-claude-input-consumed.123'), 'consumed\nconsumed\n')
    writeFileSync(join(home, 'stub-claude-lifecycle.jsonl'), '{"pid":123,"event":"input-consumed","input_sha256":"fixed-hash"}\n')
    writeFileSync(join(home, 'stub-claude-exits.jsonl'), '{"pid":123,"cause":"self-exit:sentinel"}\n')
    writeFileSync(join(home, 'row.json'), JSON.stringify({ instance_id: 'cscb_t24_v', session_id: '01234567-0123-0123-0123-0123456789ab',
      state: 'waiting', busy_send: 'covered', pid: 123, liveness_note: 'private-unwanted-value', private_field: 'private-unwanted-value' }))
    const code = `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }
SCENARIO_BIN="$HOME"; END_WORKER_EVIDENCE_ID=cscb_t24_v; END_WORKER_EVIDENCE_PID=123; END_WORKER_HOOK_MARK=1; END_WORKER_INPUT_READY=1
AD_OUT="$HOME/row.json"; AD_RC=0
ad_capture() { [[ "$*" == 'get --instance-id cscb_t24_v' ]]; AD_RC=0; }
ad_trail_events() { ${readerFault === 'trail' ? 'exit 74;' : ''} printf '%s\\n' '{"event_name":"SessionEnd","upsert_outcome":"updated","ts":"old"}' '{"event_name":"SessionEnd","upsert_outcome":"ignored","ts":"current"}'; }
${readerFault === 'count' ? 'wc() { return 73; }' : ''}
${capture}
${['on_exit', 'on_before_cleanup', '_scenario_cleanup'].map(name => declaration(scenario, name)).join('\n')}
declare -a _SCENARIO_BEFORE_CLEANUP_HOOKS=() _SCENARIO_EXIT_HOOKS=() _SCENARIO_FAILURE_HOOKS=()
declare -a _SCENARIO_STATE_DIRS=() _SCENARIO_SERVER_PIDS=() _SCENARIO_TRACKED_PIDS=()
SCENARIO_ROOT=""; SCENARIO_FMK=1
_scenario_tmux_shim_reset() { :; }; _scenario_cscb_after() { :; }
_scenario_stop_recorded_servers() { :; }; _scenario_closing_check() { return 0; }
_scenario_stop_tmux() { printf '{"state":"ended"}\\n' > "$AD_OUT"; printf 'inert-teardown\\n'; }
${t24.match(/^on_(?:before_cleanup|exit) end_worker_evidence$/m)![0]}
trap _scenario_cleanup EXIT
exit 7`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'wc', 'sed'] }) })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(7); expect(result.stderr).toBe('')
    expect(result.stdout).toContain('handled-keys=' + (readerFault === 'count' ? 'unavailable' : '2'))
    expect(result.stdout).not.toContain('handled-keys=0')
    expect(result.stdout).toContain('self-exit:sentinel')
    expect(result.stdout).toContain(readerFault === 'trail' ? 'SessionEnd application unavailable' : '"upsert_outcome":"ignored"')
    expect(result.stdout).not.toContain('"ts":"old"')
    expect(result.stdout).toContain('final authoritative get')
    expect(result.stdout).toContain('"state":"waiting"')
    expect(result.stdout).not.toContain('"state":"ended"')
    expect(result.stdout.indexOf('final authoritative get')).toBeLessThan(result.stdout.indexOf('inert-teardown'))
    expect(JSON.parse(readFileSync(join(home, 'row.json'), 'utf8'))).toEqual({ state: 'ended' })
    expect(result.stdout).not.toContain('private-unwanted-value')
    expect(result.stdout).not.toContain('private_field')
  })

  for (const fault of ['trail-reader', 'unwritable-targets'] as const) {
    test.each(['pass', 'row-wait', 'gone-wait'])('diagnostic ' + fault + ' preserves the original sentinel/barriers: %s', failedBarrier => {
      if (fault === 'unwritable-targets') {
        // Directories reject truncation even for a privileged test runner.
        mkdirSync(join(home, 'stub-claude-input-consumed.123'))
        mkdirSync(join(home, 'stub-claude-lifecycle-diagnostics'))
      }
      writeFileSync(join(home, 'row.json'), JSON.stringify({ instance_id: 'cscb_control', state: 'waiting', pid: 123 }))
      writeFileSync(join(home, 'inert-tmux'), `#!/bin/bash
printf 'sentinel:%s\\n' "$*" >> "\${0%/*}/events"
`, { mode: 0o755 })
      const code = `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }
SCENARIO_ROOT="$HOME"; SCENARIO_BIN="$HOME"; SCENARIO_REAL_TMUX="$HOME/inert-tmux"
SENTINEL=fixture-sentinel; ENDED_WAIT_S=20; GONE_WAIT_S=10
END_WORKER_EVIDENCE_ID=""; END_WORKER_HOOK_MARK=unavailable; END_WORKER_INPUT_READY=unavailable
AD_OUT="$HOME/row.json"; AD_RC=0
ad_capture() { AD_RC=0; }
ad_trail_events() { ${fault === 'trail-reader' ? 'exit 74' : ':'}; }
fail() { exit 7; }
poll_row_of() { ROW_SESSION=fixture-session; ROW_SOCKET=""; }
worker_tmux_query() { [[ "$1" != display-message ]] || printf '$7 123\\n'; }
pid_alive() { [[ "$1" == 123 ]]; }
row_of_reads() { [[ '${failedBarrier}' != row-wait ]]; }
ended_worker_gone() { [[ '${failedBarrier}' != gone-wait ]]; }
wait_until() { shift 2; printf 'wait:%s\\n' "$1" >> "$HOME/events"; "$@" || exit 7; }
${declaration(t24, 'end_worker_prepare_evidence')}
${capture}
${declaration(t24, 'end_worker')}
final_evidence() { local original=$?; ( end_worker_evidence ) || :; printf 'cursor=%s\\n' "$END_WORKER_HOOK_MARK"; exit "$original"; }
trap final_evidence EXIT
end_worker cscb_control fixture-step
exit 0`
      const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'wc', 'sed', 'timeout'] }) })
      expect(result.error).toBeUndefined(); expect(result.signal).toBeNull(); expect(result.stderr).toBe('')
      expect(result.status).toBe(failedBarrier === 'pass' ? 0 : 7)
      const events = readFileSync(join(home, 'events'), 'utf8').trim().split('\n')
      expect(events).toEqual([
        'sentinel:send-keys -t =fixture-session: fixture-sentinel Enter',
        'wait:row_of_reads',
        ...(failedBarrier === 'row-wait' ? [] : ['wait:ended_worker_gone']),
      ])
      if (fault === 'trail-reader') {
        expect(result.stdout).toContain('hook cursor unavailable')
        expect(result.stdout).toContain('cursor=unavailable')
        expect(result.stdout).toContain('SessionEnd application unavailable')
      } else {
        expect(result.stdout).toContain('input-consumption preparation unavailable')
        expect(result.stdout).toContain('lifecycle diagnostics unavailable')
        expect(result.stdout).toContain('handled-keys=unavailable')
        expect(result.stdout).not.toContain('handled-keys=0')
      }
    })
  }
})


function newClientCapabilityReads(source: string): string[] {
  const forbidden = new Set(['if_row_version', 'outstanding_prompts', 'family_outstanding_prompts', 'prompt_marker'])
  const file = ts.createSourceFile('capabilities.ts', source, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  function visit(node: ts.Node): void {
    let name: string | undefined
    if (ts.isPropertyAccessExpression(node)) name = node.name.text
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) name = node.argumentExpression.text
    else if (ts.isBindingElement(node)) name = (node.propertyName ?? node.name).getText(file).replace(/^['"]|['"]$/g, '')
    else if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) name = node.name.getText(file).replace(/^['"]|['"]$/g, '')
    if (name && forbidden.has(name)) found.push(name)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}
describe('client upgrade adopts no prompt summaries or conditional writes', () => {
  test('production sources keep the existing client capabilities', () => {
    expect(SRC_FILES.flatMap(([file, source]) => newClientCapabilityReads(source).map(field => `${file}: ${field}`))).toEqual([])
  })
  test.each(['if_row_version', 'outstanding_prompts', 'family_outstanding_prompts', 'prompt_marker'])(
    'non-vacuous property, element, destructuring and call-argument controls for %s', field => {
      for (const code of [`row.${field}`, `row['${field}']`, `const { ${field}: value } = row`, `client.sendKeys({ ${field}: 1 })`]) {
        expect(newClientCapabilityReads(code)).toEqual([field])
      }
      expect(newClientCapabilityReads(`// row.${field}\nconst note = '${field}'; type T = Pick<Row, '${field}'>; row.state`)).toEqual([])
    })
})

describe('feature-floor integration printers', () => {
  test.each(['buildBelowAgentDeliveryFloorMessage', 'buildBelowCodexBotsFloorMessage'] as const)('%s uses the installed builder for both forms and rejects unknown finders', async entry => {
    const source = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
    const declaration = source.slice(source.indexOf('function belowFeatureFloorMessage('), source.indexOf('const agentDeliveryTemplate'))
    const entriesStart = source.indexOf('\n  buildBelowAgentDeliveryFloorMessage:')
    const entriesEnd = source.indexOf('\n  CODEX_BOTS_FLOOR_VERSION:', entriesStart)
    expect(entriesStart).toBeGreaterThan(0); expect(entriesEnd).toBeGreaterThan(entriesStart)
    const entries = source.slice(entriesStart, entriesEnd)
    const compiled = ts.transpileModule(`${declaration}\nconst printers = {${entries}};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const calls: string[] = []
    const builders = { buildBelowAgentDeliveryFloorMessage, buildBelowCodexBotsFloorMessage }
    const finders = { FOUND_BY_STARTUP_CHECK, FOUND_BY_RUNTIME_RECHECK }
    const printers = new Function('belowPhase1FloorMessage', 'packageFunction', 'packageString', 'expectArguments', 'usageFail', 'builtString', `${compiled}\nreturn printers;`)(
      { synopsis: '<found-version> <binary-path> <startup|runtime>' },
      async (_context: unknown, file: string, name: keyof typeof builders) => { expect(file).toBe('ad-version-gate.ts'); calls.push(name); return builders[name] },
      async (_context: unknown, file: string, name: keyof typeof finders) => { expect(file).toBe('ad-version-gate.ts'); calls.push(name); return finders[name] },
      (_entry: string, args: string[], expected: string[]) => { if (args.length !== expected.length) throw new Error('wrong arity') },
      () => { throw new Error('bad finder') }, (_entry: string, value: unknown) => value,
    ) as Record<keyof typeof builders, { print: (args: string[], context: object) => Promise<string> }>
    const printer = printers[entry]
    for (const finder of ['startup', 'runtime'] as const) {
      const parts = { foundVersion: AGENT_DELIVERY_FLOOR_VERSION, binaryPath: '/fixture/bin/agent-director' }
      expect(await printer.print([parts.foundVersion, parts.binaryPath, finder], {})).toBe(builders[entry](parts, finder === 'startup' ? FOUND_BY_STARTUP_CHECK : FOUND_BY_RUNTIME_RECHECK))
    }
    const expectedCalls = ['FOUND_BY_STARTUP_CHECK', entry, 'FOUND_BY_RUNTIME_RECHECK', entry]
    expect(calls).toEqual(expectedCalls)
    await expectRejectionToThrow(printer.print([AGENT_DELIVERY_FLOOR_VERSION, '/fixture/bin/agent-director', 'runtime-extra'], {}), 'bad finder')
    expect(calls).toEqual(expectedCalls)
  })
})

/** SR-10. Follow the live listener and the functions that own the diagnostic.
 * Allow ordinary local values, but no second destination, delayed work or AD
 * query. A new dispatch path or persistent field needs an explicit review. */
describe('handoff outcomes stay local to the two log writes', () => {
  const source = (file: string) => SRC_FILES.find(([name]) => name === file)![1]

  function dispatch(text: string): string[] {
    const paths: string[] = []
    forEachNode(parseSource('server.ts', text), node => {
      if (!ts.isCallExpression(node) || node.expression.getText() !== 'Bun.serve') return
      const options = node.arguments[0]!
      if (!ts.isObjectLiteralExpression(options)) return paths.push('indirect options')
      for (const property of options.properties) {
        paths.push(property.name?.getText() ?? 'spread')
        if (property.name?.getText() !== 'fetch') continue
        forEachNode(property, part => {
          if (!ts.isPropertyAccessExpression(part) && !ts.isElementAccessExpression(part)) return
          const field = ts.isPropertyAccessExpression(part) ? part.name.text : part.argumentExpression.getText()
          if (/url|pathname/i.test(field)) {
            const parent = part.parent
            paths.push(ts.isTemplateSpan(parent) ? 'log' : parent.getText().replace(/\s+/g, ' '))
          }
        })
      }
    })
    return paths
  }

  test('one listener, the existing request paths and no outcome lookup', () => {
    const server = source('server.ts')
    const routes = dispatch(server)
    expect(routes).toEqual([
      'hostname', 'port', 'idleTimeout', 'fetch', 'new URL(req.url)',
      'url.pathname === TEST_MCP_DROP_ROUTE', 'log', "url.pathname === '/interject'",
      'url.pathname === CLEAR_LATCH_ROUTE', 'url.pathname === NAMED_RESTART_ROUTE', 'url.pathname === NAMED_RELAUNCH_ROUTE',
      'url.pathname === ABANDON_MESSAGE_ROUTE', 'url.pathname === MEMBERSHIP_READINESS_ROUTE',
      "url.pathname !== '/mcp'",
    ])
    expect(dispatch(server.replace('const url = new URL(req.url)',
      "const url = new URL(req.url); if (url.pathname === '/handoff-outcome') return lookup()"))).not.toEqual(routes)
    expect(dispatch(server.replace('Bun.serve({', "Bun.serve({ routes: { '/handoff-outcome': lookup },"))).not.toEqual(routes)
  })

  function owner(file: ts.SourceFile, name: string): ts.FunctionDeclaration {
    const matches = file.statements.filter(ts.isFunctionDeclaration).filter(fn => fn.name?.text === name)
    expect(matches).toHaveLength(1)
    expect(matches[0]!.body).toBeDefined()
    return matches[0]!
  }

  const calls = {
    manager: new Set([
      'isHandoffBindingInWindow', 'handoffAcceptedLine', 'handoffFailedLine', 'handoffUnknownLine',
      'reportResumeOutcome', 'launchOutcomeSink', 'reportHandoffDiscards', 'retiredKeyStore?.handoffBinding',
      'store.handoffBinding', 'store.removeHandoffBinding', '_now', 'console.error', 'takeLaunchHandoff',
      'launch', 'currentLaunchPersona', 'agentProfileFor', 'profile.deliveryLaunchParams',
      'personaInstanceId', 'callWithSelectedTiming', 'client.resume', 'resumeFrom', 'invoke',
      'invoke(false).catch', 'handledRefusal', 'classifyResumeFromError', 'onRefusal',
      'isAdErrorInstance', 'describeReportedAdFailure',
    ]),
    sink: new Set(['join', 'append', 'deps.now', 'deps.log']),
    discard: new Set(['sink', 'handoffNotAppliedLine']),
    render: new Set(['JSON.stringify', 'renderLogMessageText', 'retiredKeyRef', 'outcomeFields', 'outcomeLead', 'isHandoffBindingInWindow']),
    pattern: new Set(['outcomeFields']),
    parser: new Set([
      'line.startsWith', 'line.slice', 'OUTCOME_PREFIXES.find', 'OUTCOME_FIELDS.exec', 'Date.parse',
      'Number.isFinite', 'new Date(time).toISOString', 'JSON.parse', 'key.startsWith', 'PERSONA_KEY_RE.test',
      'completeDetail', 'detail.endsWith', 'detail.startsWith', 'detail.slice', 'Object.values',
      'Object.values(DISCARD_DETAILS).includes',
    ]),
  }

  function effects(root: ts.Node, scope: keyof typeof calls): string[] {
    const problems: string[] = []
    forEachNode(root, node => {
      if (ts.isCallExpression(node) && !calls[scope].has(node.expression.getText())) {
        const callee = node.expression
        if (scope !== 'parser' || !ts.isPropertyAccessExpression(callee) ||
            !ts.isRegularExpressionLiteral(callee.expression) || !['test', 'exec'].includes(callee.name.text)) {
          problems.push(callee.getText())
        }
      }
      if (ts.isNewExpression(node) && !(scope === 'parser' && node.getText() === 'new Date(time)')) problems.push(node.getText())
      if (ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node) ||
          (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator))) {
        problems.push(node.getText())
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        if (scope === 'manager' && /^(result|refusal|continuation\.ordinaryResumePending)$/.test(node.left.getText())) return
        if (scope === 'parser' && node.left.getText() === 'line' && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) return
        problems.push(node.getText())
      }
    })
    return problems
  }

  function serverEffects(text: string): string[] {
    const file = parseSource('handoff-outcome.ts', text)
    const problems = effects(owner(file, 'createHandoffOutcomeSink'), 'sink')
    problems.push(...effects(owner(file, 'reportHandoffDiscards'), 'discard'))
    for (const name of ['outcomeFields', 'outcomeLead', 'handoffAcceptedLine', 'handoffFailedLine',
      'handoffUnknownLine', 'handoffNotAppliedLine']) {
      problems.push(...effects(owner(file, name), 'render'))
    }
    return problems
  }

  // Even a bare read (e.g. process.env or a module cache) needs no call.
  // Permit local bindings and the fixed grammar, including in nested callbacks.
  function outsideReads(root: ts.Node, allowed: string[]): string[] {
    const names = new Set(allowed)
    const problems: string[] = []
    forEachNode(root, node => {
      if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) &&
          ts.isIdentifier(node.name)) names.add(node.name.text)
      if (!ts.isIdentifier(node) || names.has(node.text)) return
      const parent = node.parent
      if (ts.isTypeReferenceNode(parent) || (ts.isFunctionDeclaration(parent) && parent.name === node) ||
          (ts.isPropertyAccessExpression(parent) && parent.name === node)) return
      problems.push(node.text)
    })
    return problems
  }

  function parserEffects(text: string): string[] {
    const file = parseSource('handoff-outcome.ts', text)
    const parser = owner(file, 'parseHandoffOutcomeLine')
    expect(parser.parameters.map(p => [p.name.getText(), p.type?.getText()])).toEqual([['line', 'string'], ['requestId', 'string']])
    expect(parser.body!.statements.some(s => ts.isReturnStatement(s) && s.expression && ts.isObjectLiteralExpression(s.expression))).toBe(true)
    // The parser pattern is constructed at import using the server's field formatter.
    const problems = outsideReads(owner(file, 'outcomeFields'), [])
    for (const fn of [parser, owner(file, 'completeDetail')]) {
      expect(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async).toBe(0)
      problems.push(...effects(fn, 'parser'), ...outsideReads(fn, [
        'Date', 'Number', 'JSON', 'Object', 'PERSONA_KEY_RE', 'OUTCOME_PREFIXES', 'OUTCOME_FIELDS', 'completeDetail',
        'ACCEPTED_DETAIL', 'ORDINARY_CONTINUATION', 'RESUME_ERROR_CONTINUATION', 'DISCARD_DETAILS', 'ACTION_LEAD', 'WINDOW_LEAD',
      ]))
    }
    return problems
  }

  test('only constant text, discard descriptions and the fixed parser grammar are initialized on import', () => {
    const file = parseSource('handoff-outcome.ts', source('handoff-outcome.ts'))
    for (const statement of file.statements) {
      if (ts.isFunctionDeclaration(statement) || ts.isImportDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue
      if (!ts.isVariableStatement(statement)) throw new Error(statement.getText())
      expect(statement.declarationList.flags & ts.NodeFlags.Const).toBe(ts.NodeFlags.Const)
      for (const declaration of statement.declarationList.declarations) {
        const value = declaration.initializer!
        switch (declaration.name.getText()) {
          case 'DISCARD_DETAILS': {
            // The Agent refusal is the same literal in admission and at relaunch.
            const reason = 'HANDOFF_RESTART_AGENT_REASON'
            expect(source('handoff-binding.ts')).toMatch(/^export const HANDOFF_RESTART_AGENT_REASON = '[^'\n]+'$/m)
            expect(file.statements.some(s => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) &&
              s.moduleSpecifier.text === './handoff-binding.ts' && s.importClause?.namedBindings &&
              ts.isNamedImports(s.importClause.namedBindings) &&
              s.importClause.namedBindings.elements.some(e => !e.propertyName && e.name.text === reason))).toBe(true)
            expect(ts.isObjectLiteralExpression(value) && value.properties.every(p => ts.isPropertyAssignment(p) &&
              !ts.isComputedPropertyName(p.name) && (ts.isStringLiteral(p.initializer) ||
                (ts.isStringLiteral(p.name) && p.name.text === 'unsupported-agent' &&
                  ts.isIdentifier(p.initializer) && p.initializer.text === reason)))).toBe(true)
            break
          }
          case 'OUTCOME_PREFIXES':
            expect(ts.isAsExpression(value) && ts.isArrayLiteralExpression(value.expression) &&
              value.expression.elements.every(row => ts.isArrayLiteralExpression(row) && row.elements.every(item =>
                ts.isStringLiteral(item) || (ts.isIdentifier(item) && /^HANDOFF_\w+_PREFIX$/.test(item.text))))).toBe(true)
            break
          case 'QUOTED':
            expect(ts.isTaggedTemplateExpression(value) && value.tag.getText() === 'String.raw' &&
              ts.isNoSubstitutionTemplateLiteral(value.template)).toBe(true)
            break
          case 'OUTCOME_FIELDS':
            if (!ts.isNewExpression(value) || value.expression.getText() !== 'RegExp') throw new Error(value.getText())
            expect(value.arguments).toHaveLength(1) // No stateful g/y flags.
            expect(effects(value.arguments![0]!, 'pattern')).toEqual([])
            expect(outsideReads(value.arguments![0]!, ['outcomeFields', 'QUOTED'])).toEqual([])
            break
          default:
            expect(ts.isStringLiteral(value)).toBe(true)
        }
      }
    }
  })

  test('the parser and detail check use only text inputs, local values and the fixed grammar', () => {
    expect(parserEffects(source('handoff-outcome.ts'))).toEqual([])
  })

  test.each([
    'readFileSync(line)', 'setTimeout(retry)', 'client.get(requestId)', 'client.readPane(requestId)',
    'process.on("exit", retry)', 'void process.env', 'void cachedOutcome', 'last = line',
    'DISCARD_DETAILS.cleared = line', 'OUTCOME_FIELDS.lastIndex++',
  ])('parser rejects an outside effect or read: %s', extra => {
    const text = source('handoff-outcome.ts')
    const at = owner(parseSource('handoff-outcome.ts', text), 'parseHandoffOutcomeLine').body!.getStart() + 1
    expect(parserEffects(text.slice(0, at) + extra + ';' + text.slice(at)).length).toBeGreaterThan(0)
  })

  test('the sink, renderers, attempt and resume path retain no outcome and do no polling or pane inspection', () => {
    expect(serverEffects(source('handoff-outcome.ts'))).toEqual([])
    const manager = parseSource('session-manager.ts', source('session-manager.ts'))
    for (const name of ['handoffAtStart', 'takeLaunchHandoff', 'finishLaunch', 'resumeWithHandoff', 'resumeFrom', 'reportResumeOutcome']) {
      expect(effects(owner(manager, name), 'manager')).toEqual([])
    }
    const fields = (file: ts.SourceFile, name: string) => file.statements.filter(ts.isInterfaceDeclaration)
      .filter(s => s.name.text === name).flatMap(s => s.members.map(m => m.name?.getText()))
    expect(fields(manager, 'LaunchHandoff')).toEqual(['requestId'])
    const lifecycle = parseSource('delivery-lifecycle.ts', source('delivery-lifecycle.ts'))
    expect(fields(lifecycle, 'CoveredReconnectRun')).toEqual(['session', 'request', 'retryDelayMs', 'onRetired',
      'exhausted', 'resumePending', 'ordinaryResumePending', 'resumeRefused', 'priorConnection', 'resumeAttempt', 'replacementLaunch'])
    expect(source('covered-delivery.ts')).toContain('input.resume(row, continuation, ready)')
  })

  test('stack-local diagnostics are legal, retaining a payload or scheduling work after logging is not', () => {
    const plant = (extra: string) => serverEffects(source('handoff-outcome.ts').replace('deps.log(line)', 'deps.log(line); ' + extra))
    expect(plant('const copy = line /* cache.push(line) */')).toEqual([])
    for (const extra of ['last = line', 'state.event = line', 'cache.set(key, line)', 'setTimeout(retry)', 'client.get(key)', 'client.readPane(key)']) {
      expect(plant(extra).length).toBeGreaterThan(0)
    }
    for (const extra of ['state.event = binding', 'setTimeout(retry)']) {
      expect(serverEffects(source('handoff-outcome.ts').replace('return outcomeLead(', extra + '; return outcomeLead('))).toHaveLength(1)
    }
  })
})
