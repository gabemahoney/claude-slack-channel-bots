import { requireClaudePersona, makePersonaConfig, refusePersona } from './test-helpers/persona-config.ts'


import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_REPLY_CHUNK_LIMIT,
  DEFAULT_REPLY_CHUNK_MODE,
  MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  replySettingsOf,
  isSupportedPersona,
  type Persona,
  type PersonaConfig,
  type ReplySettings,
} from '../src/config.ts'
import type { PersonaLifecycleDeps } from '../src/persona-lifecycle.ts'
import type * as PersonaNotifierModule from '../src/persona-notifier.ts'
import type { PersonaNotifier, PersonaNotifierDeps } from '../src/persona-notifier.ts'
import { MODE_SWITCH_SETTING } from '../src/reload-plan.ts'
import { configInEffect } from '../src/reload.ts'
import type * as SessionManagerModule from '../src/session-manager.ts'
import {
  atMainTopLevel,
  balancedAfter,
  callArguments,
  callsOf,
  importSource,
  indicesOf,
  insideMain,
  loadedConfigName,
  objectProperties,
  onlyCallArguments,
  shutdownBody,
  splitTopLevel,
  srcModules,
  startResolution,
  stripComments,
} from './test-helpers/source-audit.ts'

/** server.ts with every comment removed (see stripComments). */
const SERVER_CODE = stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf-8'))

/** Every call of `method`, on any receiver or none (`x.m(`, `x?.m(`, `x!.m(`, `m(`). */
function anyCallOf(method: string): number[] {
  return indicesOf(new RegExp(`(?<![\\w$])${method}\\s*\\(`, 'g'), SERVER_CODE)
}

/** The one call of `method` in the code, with its receiver; throws unless there is exactly one call of it. */
function onlyMethodCall(method: string): { at: number; receiver: string } {
  const all = anyCallOf(method)
  if (all.length !== 1) throw new Error(`expected exactly one call of ${method}, found ${all.length}`)
  const m = [...SERVER_CODE.matchAll(new RegExp(`\\b(\\w+)\\s*[?!]?\\.\\s*(${method})\\s*\\(`, 'g'))]
  if (m.length !== 1) throw new Error(`expected ${method} to be called as <receiver>.${method}()`)
  return { at: m[0]!.index! + m[0]![0].lastIndexOf(method), receiver: m[0]![1]! }
}

/** The top-level properties of the `createReloadController({ … })` argument. */
function controllerProps(): Map<string, string> {
  return objectProperties(onlyCallArguments(SERVER_CODE, 'createReloadController'))
}

describe('handoff diagnostics at reload and recovery boundaries', () => {
  const reload = stripComments(readFileSync(new URL('../src/reload.ts', import.meta.url), 'utf8'))
  const recovery = stripComments(readFileSync(new URL('../src/reload-recovery.ts', import.meta.url), 'utf8'))

  test('each startup recovery call receives the controller’s same store and outcome sink', () => {
    expect(importSource(reload, 'runStartupRecovery')).toBe('./reload-recovery.ts')
    const consumers = [...srcModules()].filter(([file, code]) =>
      file !== 'reload-recovery.ts' && /\b(?:runStartupRecovery|ReloadRecoveryDeps)\b/.test(code))
    expect(consumers.map(([file]) => file)).toEqual(['reload.ts'])
    const calls = callsOf(reload, 'runStartupRecovery')
    expect(calls.length).toBeGreaterThan(0)
    for (const at of calls) {
      const props = objectProperties(callArguments(reload, at))
      expect(props.get('retiredKeys')).toBe('deps.retiredKeys')
      expect(props.get('handoffOutcomeSink')).toBe('deps.handoffOutcomeSink')
    }
  })

  // A synchronous failed apply cannot acquire a conflicting new binding between its
  // record and restore. Protect both failure closures here and drive real conflicts
  // on the interrupted paths, where another server life can supply the binding.
  test.each([
    ['ordinary', reload, ['restored', 'restore', 'recorded']],
    ['reviewed replacement', recovery, ['restored', 'restored', 'recorded']],
  ] as const)('%s reports each record and restore result before a failure can return', (_label, code, results) => {
    expect(importSource(code, 'reportHandoffDiscards')).toBe('./handoff-outcome.ts')
    const reports = callsOf(code, 'reportHandoffDiscards')
    expect(reports.map(at => splitTopLevel(callArguments(code, at)))).toEqual(
      results.map(name => ['deps.handoffOutcomeSink', name + '.removedHandoffs']),
    )
    const restores = callsOf(code, 'restoreReviewedRetirement')
    expect(restores).toHaveLength(2)
    for (const at of restores) {
      const [, end] = balancedAfter(code, at, '(', ')')
      expect(code.slice(end + 1)).toMatch(/^\s*(?::\s*undefined\s*)?(?:if\s*\(restore\)\s*)?reportHandoffDiscards\(/)
    }
  })
})

/** Offsets of every plain assignment `<name> = <value>` (not `==`, not a declaration's type). */
function assignmentsOf(name: string, value: string): number[] {
  return indicesOf(new RegExp(`(?<![\\w.$])${name}\\s*=(?![=>])\\s*${value}\\b`, 'g'), SERVER_CODE)
}

/**
 * The receiver of the controller option `prop`, which must be exactly
 * `(key) => <receiver>?.<method>(key)` (the same parameter passed through,
 * nothing else in the body); fails the test otherwise.
 */
function bringUpLookup(props: Map<string, string>, prop: string, method: string): string {
  const arrow = (props.get(prop) ?? '').match(
    new RegExp(`^\\(?\\s*(\\w+)\\s*\\)?\\s*=>\\s*(\\w+)\\s*[?!]?\\.\\s*${method}\\s*\\(\\s*(\\w+)\\s*\\)$`),
  )
  expect(arrow).not.toBeNull()
  expect(arrow![3]).toBe(arrow![1])
  return arrow![2]!
}

/**
 * `receiver` is the one bring-up controller main() builds, or the
 * module-scope handle main() sets to it once, before detection is armed.
 */
function expectBringUpControllerHandle(receiver: string): void {
  const bringUpDecl = [...SERVER_CODE.matchAll(/\bconst\s+(\w+)\s*=\s*createPersonaBringUpController\s*\(/g)]
  expect(bringUpDecl).toHaveLength(1)
  const bringUpController = bringUpDecl[0]![1]!
  if (receiver === bringUpController) return
  const handoffs = assignmentsOf(receiver, bringUpController).filter((a) => insideMain(SERVER_CODE, a))
  expect(handoffs).toHaveLength(1)
  expect(handoffs[0]!).toBeLessThan(onlyMethodCall('startDetection').at)
}

/**
 * Where the statement holding the start bring-up call ends: past the whole
 * `try { … } catch … { … } finally { … }` when the call sits in a try block,
 * else the call itself.
 */
function endOfBringUpStatement(bringUpAt: number): number {
  // The innermost try block around the call, if any.
  for (const at of indicesOf(/\btry\s*\{/g, SERVER_CODE).filter((t) => t < bringUpAt).reverse()) {
    let [, end] = balancedAfter(SERVER_CODE, at, '{', '}')
    if (end < bringUpAt) continue
    for (;;) {
      const clause = SERVER_CODE.slice(end + 1).match(/^\s*(?:catch|finally)\b/)
      if (!clause) return end
      ;[, end] = balancedAfter(SERVER_CODE, end + 1 + clause[0].length, '{', '}')
    }
  }
  return bringUpAt
}

/**
 * The start-time applied config the controller's `onApplied` keeps the
 * server-wide values of. Its body must be exactly a guard that throws while
 * that config is still unset, then the swap
 * `<loaded> = configInEffect(<start-time>, <applied>)` (start-time first:
 * `configInEffect` keeps its first argument's server-wide values and takes
 * only the second's personas), then the shared-state reporter's
 * successful-apply callback, and nothing else: preparation work started
 * here would run under lives the apply's teardowns then end (it belongs in
 * `onApplySettled`); fails the test otherwise.
 */
function startTimeConfig(): string {
  const { loaded } = startResolution(SERVER_CODE)
  const onApplied = (controllerProps().get('onApplied') ?? '').replace(/\s+/g, ' ')
  const swap = onApplied.match(
    new RegExp(
      `^\\(?\\s*(\\w+)\\s*\\)?\\s*=>\\s*\\{\\s*` +
        `if\\s*\\(\\s*(\\w+)\\s*===\\s*undefined\\s*\\)\\s*throw\\s+new\\s+Error\\s*\\(\\s*'[^']*'\\s*\\)\\s*;?\\s*` +
        `${loaded}\\s*=\\s*configInEffect\\s*\\(\\s*\\2\\s*,\\s*\\1\\s*\\)\\s*;?\\s*sharedStateReporting\\?\\.reloadApplied\\(\\)\\s*;?\\s*\\}$`,
    ),
  )
  expect(swap).not.toBeNull()
  return swap![2]!
}

describe('server.ts wires the reload detection tick', () => {
  test('starts detection from exactly one call site: the start controller\'s startDetection(), inside main()', () => {
    const { controller } = startResolution(SERVER_CODE)
    const { at, receiver } = onlyMethodCall('startDetection')
    expect(receiver).toBe(controller)
    expect(insideMain(SERVER_CODE, at)).toBe(true)
  })

  test('arms detection only after the start bring-up call returns, and after the refused-start exit', () => {
    // A refused start exits before `<loaded> = <outcome>.config` (pinned in
    // tests/server-startup-wiring.test.ts), so a call after that assignment is
    // never reached on a refused start.
    const { assignAt, bringUpAt } = startResolution(SERVER_CODE)
    const { at } = onlyMethodCall('startDetection')
    expect(at).toBeGreaterThan(assignAt)
    expect(at).toBeGreaterThan(bringUpAt)
    // Outside the try/catch around the bring-up: a pass that throws is logged
    // and the start continues, so detection is still armed.
    expect(at).toBeGreaterThan(endOfBringUpStatement(bringUpAt))
  })

  test('arms detection after the health check starts, like it', () => {
    const { at } = onlyMethodCall('startDetection')
    const healthStarts = callsOf(SERVER_CODE, 'startHealthCheck').filter((h) => insideMain(SERVER_CODE, h))
    expect(healthStarts.length).toBeGreaterThan(0)
    for (const h of healthStarts) expect(at).toBeGreaterThan(h)
  })

  test('shutdown() stops detection, on the handle main() sets to the controller it arms', () => {
    const [start, end] = shutdownBody(SERVER_CODE)
    const { at, receiver } = onlyMethodCall('stopDetection')
    expect(at).toBeGreaterThan(start)
    expect(at).toBeLessThan(end)
    // The receiver shutdown() reads is the module-scope handle main() sets to
    // the start's controller before arming detection, so a shutdown after the
    // timer starts always reaches it.
    const { controller } = startResolution(SERVER_CODE)
    const handoffs = assignmentsOf(receiver, controller).filter((a) => insideMain(SERVER_CODE, a))
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0]!).toBeLessThan(onlyMethodCall('startDetection').at)
  })

  test('the controller gets the production tick driver, dryRun: isDryRun() and the bring-up controller\'s held credentials digests', () => {
    const props = controllerProps()
    // The whole value is one createReloadTickDriver({ … }) call.
    const driver = props.get('tickDriver') ?? ''
    expect(driver).toMatch(/^createReloadTickDriver\s*\(/)
    expect(balancedAfter(driver, 0, '(', ')')[1]).toBe(driver.length - 1)
    expect(props.get('dryRun')).toBe('isDryRun()')
    expectBringUpControllerHandle(bringUpLookup(props, 'heldCredentialsDigest', 'credentialsDigest'))
  })

  // step 5: the preview tells a persona broken by its credentials
  // (brought up at apply) from one that is reconnected. Without this binding
  // every credentials change would preview as a reconnect.
  test('the controller gets the bring-up controller\'s states, on the same handle as its held digests', () => {
    const props = controllerProps()
    const receiver = bringUpLookup(props, 'bringUpState', 'state')
    expectBringUpControllerHandle(receiver)
    expect(receiver).toBe(bringUpLookup(props, 'heldCredentialsDigest', 'credentialsDigest'))
  })

  // step 1: once the record holds a confirmed change, the server runs
  // its persona set, with the server-wide values it started with (they apply
  // at the next start). `onApplied` is optional in the controller's deps, so
  // only this audit makes sure production binds it; every consumer of the
  // applied set (the bring-up controller's appliedPersonas, routing, the
  // reply guard, the health work list) reads the holder it reassigns.
  test('the controller\'s onApplied swaps the applied config holder to the confirmed persona set over the start-time server-wide values', () => {
    const { loaded, assignAt, createAt } = startResolution(SERVER_CODE)
    // The spread is the start-time config: declared once, inside main(),
    // before the controller whose onApplied closes over it (no temporal dead
    // zone), and assigned from the holder after the start resolution set it,
    // before detection is armed (the only point after which onApplied can run).
    const startTime = startTimeConfig()
    const decls = [...SERVER_CODE.matchAll(new RegExp(`\\b(?:let|const|var)\\s+${startTime}\\b[^\\n]*`, 'g'))]
    expect(decls.map((d) => d[0].trim())).toEqual([`let ${startTime}!: PersonaConfig`])
    expect(insideMain(SERVER_CODE, decls[0]!.index!)).toBe(true)
    expect(decls[0]!.index!).toBeLessThan(createAt)
    const assignments = [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$])${startTime}\\s*=(?![=>])\\s*([^\\n;]*)`, 'g'))]
    expect(assignments.map((a) => a[1]!.trim())).toEqual([loaded])
    const at = assignments[0]!.index!
    expect(insideMain(SERVER_CODE, at)).toBe(true)
    expect(at).toBeGreaterThan(assignAt)
    for (const { index } of assignments) expect(index!).toBeLessThan(onlyMethodCall('startDetection').at)
    // The swap is reload.ts's configInEffect (tested as a pure function
    // below), not a local stand-in of the same name.
    expect(importSource(SERVER_CODE, 'configInEffect')).toBe('./reload.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+configInEffect\b/g, SERVER_CODE)).toEqual([])
  })

  // Once a confirmed apply's steps have settled, its service keys' claimed
  // work is prepared again under their lives now: a destructive modify's
  // teardown ended the life that held it (tests/reload-apply.test.ts drives
  // that through the harness). `onApplySettled` is optional in the
  // controller's deps and the harness binds its own, so only this audit makes
  // sure production binds it, on the one preparation whose life the teardown's
  // routing forget ends and whose ownership gates the engines' `prepare`, and
  // that nothing prepares at step 1 instead (`onApplied` is pinned to the swap
  // alone by startTimeConfig).
  test('the controller\'s onApplySettled reclaims each supplied service key\'s claimed work through the one preparation the teardown forgets and the engines\' prepare is gated on, and only the start recovers every journal', () => {
    const settled = (controllerProps().get('onApplySettled') ?? '').replace(/\s+/g, ' ')
    const reclaim = settled.match(/^\(\w+, (\w+)\) => deliveryPreparation\?\.reclaim\(\1\)$/)
    expect(reclaim).not.toBeNull()
    expect(startTimeConfig()).toMatch(/^\w+$/)
    // The one preparation: declared once at module scope and built once, in main().
    expect([...SERVER_CODE.matchAll(/\b(?:let|const|var)\s+deliveryPreparation\b[^\n]*/g)].map((d) => d[0].trim())).toEqual([
      'let deliveryPreparation: DeliveryPreparation | undefined',
    ])
    const builds = assignmentsOf('deliveryPreparation', 'createDeliveryPreparation')
    expect(builds).toHaveLength(1)
    expect(insideMain(SERVER_CODE, builds[0]!)).toBe(true)
    expect(builds[0]!).toBeLessThan(onlyMethodCall('startDetection').at)
    // Its life ends at a teardown's routing forget (the whole binding is pinned below), and the
    // engines prepare only what it owns, so nothing else can fix an item a forget left unfixed.
    // The branch composes the forget through forgetPersonaState, one step per owner.
    expect(onlyCallProps('createPersonaLifecycle').get('routing')).toContain('k => deliveryPreparation?.forget(k)')
    expect(onlyCallProps('createDeliveryEngines').get('prepare')).toBe(
      '(key, item) => deliveryPreparation!.owns(key, item.accepted.seq) ? deliveryPreparation!.prepare(key, item) : Promise.resolve()',
    )
    // reclaim is called only there; the unrestricted recover only once, for every journal, after detection is armed.
    expect(anyCallOf('reclaim')).toHaveLength(1)
    const recover = [...SERVER_CODE.matchAll(/^\s*await deliveryPreparation\?\.recover\(\)\s*$/gm)]
    expect(recover).toHaveLength(1)
    expect(anyCallOf('recover')).toHaveLength(1)
    expect(atMainTopLevel(SERVER_CODE, recover[0]!.index! + recover[0]![0].indexOf('await'))).toBe(true)
    expect(recover[0]!.index!).toBeGreaterThan(onlyMethodCall('startDetection').at)
  })

  // no file watcher. Only the controller's own options are audited, so
  // unrelated server code is free to use fs.watch; that the driver chains
  // timeouts rather than an interval is tested in tests/reload-timer.test.ts.
  test('the controller is passed no file watcher, and its tickDriver is the one production driver built', () => {
    const props = controllerProps()
    expect([...props.keys()].filter((key) => /watch/i.test(key))).toEqual([])
    for (const value of props.values()) expect(value).not.toMatch(/\b(?:watch|watchFile)\s*\(|\bFSWatcher\b|['"]chokidar['"]/)
    // The one driver built is inside the controller's options, where the
    // tickDriver test above pins it as the tickDriver value.
    expect(props.get('tickDriver')).toMatch(/^createReloadTickDriver\s*\(/)
    const drivers = anyCallOf('createReloadTickDriver')
    expect(drivers).toHaveLength(1)
    const [optionsStart, optionsEnd] = balancedAfter(SERVER_CODE, callsOf(SERVER_CODE, 'createReloadController')[0]!, '(', ')')
    expect(drivers[0]!).toBeGreaterThan(optionsStart)
    expect(drivers[0]!).toBeLessThan(optionsEnd)
  })

  test('reload output goes to the server log: the controller\'s and the tick driver\'s log is console.error, never Slack', () => {
    const toServerLog = /^\(?\s*(\w+)\s*\)?\s*=>\s*console\s*\.\s*error\s*\(\s*\1\s*\)$/
    expect(controllerProps().get('log')).toMatch(toServerLog)
    const driverProps = objectProperties(onlyCallArguments(SERVER_CODE, 'createReloadTickDriver'))
    expect(driverProps.get('log')).toMatch(toServerLog)
  })
})

// ---------------------------------------------------------------------------
// The confirmed apply's teardown and bring-up
// ---------------------------------------------------------------------------

/** The top-level properties of the argument of the only call of the plain function `name`. */
function onlyCallProps(name: string): Map<string, string> {
  return objectProperties(onlyCallArguments(SERVER_CODE, name))
}

/** The latch re-check's one builder, which takes the persona serializer's run; renaming it fails the typecheck. */
const LATCH_RECHECK_BUILDER: keyof typeof SessionManagerModule = 'buildLatchRecheck'

/** The name the one `const <name> = <factory>(…)` binds; fails unless there is exactly one. */
function constOf(factory: string): string {
  const decls = [...SERVER_CODE.matchAll(new RegExp(`\\bconst\\s+(\\w+)\\s*=\\s*${factory}\\s*\\(`, 'g'))]
  expect(decls).toHaveLength(1)
  return decls[0]![1]!
}

/**
 * The controller's lifecycle member `member`, which must be exactly
 * `(<p1>, …, <pn>) => <holder>.<member>(<p1>, …, <pn>)` with `arity`
 * parameters, each passed through unchanged and in order (none dropped,
 * reordered or replaced); fails the test otherwise. Returns the holder.
 */
function forwardingHolder(lifecycle: Map<string, string>, member: string, arity: number): string {
  const params = Array.from({ length: arity }, () => '\\s*(\\w+)\\s*').join(',')
  const paramList = arity === 1 ? `\\(?${params}\\)?` : `\\(${params}\\)`
  const arrow = (lifecycle.get(member) ?? '').match(
    new RegExp(`^${paramList}\\s*=>\\s*(\\w+)\\s*\\.\\s*${member}\\s*\\(${params}\\)$`),
  )
  expect([member, arrow]).not.toEqual([member, null])
  expect([member, arrow!.slice(arity + 2)]).toEqual([member, arrow!.slice(1, arity + 1)])
  return arrow![arity + 1]!
}

/**
 * The lifecycle holder the controller's `teardown`, `updateInPlace`,
 * `reconnectCredentials` and `bringUp` members forward to (see the first
 * test below).
 */
function lifecycleHolder(): string {
  const lifecycle = objectProperties(controllerProps().get('lifecycle') ?? '')
  const holder = forwardingHolder(lifecycle, 'updateInPlace', 1)
  // Teardown still forwards the same persona to this holder and waits for
  // it, even on failure, before removing only an unapplied key's Thread Memory.
  // Both hold resolvers, Post and Memory, are forgotten through the isolation
  // helper, so neither forget throwing skips the other; resolver cleanup cannot
  // prevent retry cancellation before removal or skip the remaining cleanup.
  // Pin the whole wrapper: an arbitrary async body must not pass the audit.
  const teardown = lifecycle.get('teardown') ?? ''
  const parameter = teardown.match(/^async \((\w+)\) => /)
  expect(parameter).not.toBeNull()
  const persona = parameter![1]!
  expect(teardown).toBe(`async (${persona}) => { try { await ${holder}.teardown(${persona}) } finally { if (!${loadedConfigName(SERVER_CODE)}?.personas.some(applied => applied.key === ${persona}.key)) { try { await forgetPersonaState(${persona}.key, [key => ownPostLookups?.forget(key), key => ownPostJoins?.forget(key)]) } finally { try { await forgetPersonaState(${persona}.key, [key => postHolds?.forget(key), key => memoryHolds?.forget(key)]) } finally { try { threadMemoryRetries?.forget(${persona}.key, 'removal') } finally { await threadMemory?.remove(${persona}.key) } } } } } }`)
  // All four on the same holder. bringUp forwards its third parameter, the
  // options carrying `recovery` (step 5): a binding that drops
  // it typechecks, but would bring a credentials-broken persona up as new.
  expect(forwardingHolder(lifecycle, 'reconnectCredentials', 2)).toBe(holder)
  expect(forwardingHolder(lifecycle, 'bringUp', 3)).toBe(holder)
  return holder
}

describe('server.ts binds the confirmed apply\'s teardown, in-place update, credentials change and bring-up (steps 2 to 5)', () => {
  // ReloadLifecycleOps.teardown, .updateInPlace, .reconnectCredentials and
  // .bringUp are required, so the typecheck catches a missing member; it
  // cannot catch one bound to something that does nothing, to another
  // member, or one that drops an optional argument. Without these bindings a
  // confirmed removal would leave the persona's connection, session and
  // instance running, a confirmed addition would never come up, a confirmed
  // routing change would be recorded as applied while the persona's cached
  // DM conversation stayed and no line was logged, a rotated token would
  // never reach the persona's connection, and a credentials-broken persona
  // would never recover.
  test('the controller\'s lifecycle members teardown, updateInPlace, reconnectCredentials and bringUp (with its options) forward their arguments to one lifecycle holder, beside the start bring-up', () => {
    const lifecycle = objectProperties(controllerProps().get('lifecycle') ?? '')
    expect([...lifecycle.keys()].sort()).toEqual(['bringUp', 'reconnectCredentials', 'startBringUp', 'teardown', 'updateInPlace'])
    expect(lifecycleHolder()).toMatch(/^\w+$/)
  })

  test('the holder is declared once, typed PersonaLifecycle, before the controller that closes over it', () => {
    const holder = lifecycleHolder()
    const decls = [...SERVER_CODE.matchAll(new RegExp(`\\b(?:let|const|var)\\s+${holder}\\b[^\\n]*`, 'g'))]
    expect(decls).toHaveLength(1)
    // `let`: it is assigned once the bring-up controller exists (next test).
    expect(decls[0]![0]).toMatch(new RegExp(`^let\\s+${holder}\\s*!?\\s*:\\s*PersonaLifecycle\\b`))
    expect(decls[0]!.index!).toBeLessThan(startResolution(SERVER_CODE).createAt)
  })

  test('the holder is assigned once, unconditionally, from the one createPersonaLifecycle({ … }), after `bringUps = <bring-up controller>` and before detection is armed', () => {
    const holder = lifecycleHolder()
    const assigns = [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$])${holder}\\s*=(?![=>])\\s*(\\w+)\\s*\\(`, 'g'))]
    expect(assigns.map((a) => a[1])).toEqual(['createPersonaLifecycle'])
    // Nothing else writes the holder (a compound or bare assignment of another shape).
    expect(indicesOf(new RegExp(`(?<![\\w.$])${holder}\\s*(?:[-+*/|&?]{1,2})?=(?![=>])`, 'g'), SERVER_CODE)).toEqual([assigns[0]!.index!])
    const at = assigns[0]!.index!
    // The one construction is this assignment's value.
    const creates = callsOf(SERVER_CODE, 'createPersonaLifecycle')
    expect(creates).toHaveLength(1)
    expect(creates[0]!).toBe(at + assigns[0]![0].lastIndexOf('createPersonaLifecycle'))
    // On every start, dry run included: in main()'s own statement list.
    expect(atMainTopLevel(SERVER_CODE, at)).toBe(true)
    // Its bring-up controller exists (the handle the manager's status listener reads is set)…
    const handoffs = assignmentsOf('bringUps', constOf('createPersonaBringUpController')).filter((a) => insideMain(SERVER_CODE, a))
    expect(handoffs).toHaveLength(1)
    expect(at).toBeGreaterThan(handoffs[0]!)
    // …and it is set before the first point an apply can run.
    expect(at).toBeLessThan(onlyMethodCall('startDetection').at)
  })

  test('no applySteps override: the controller runs its default fan-out over the lifecycle members', () => {
    // applySteps replaces the whole step 2–5 fan-out (tests only); passed in
    // production it would bypass the teardown and bring-up bound above.
    expect(controllerProps().has('applySteps')).toBe(false)
    expect(indicesOf(/\bapplySteps\b/g, SERVER_CODE)).toEqual([])
  })

  // The connection manager's serialize is optional in its deps and
  // defaults to running the close at once, so only this audit makes sure
  // production passes it: without it, the deferred close of a socket whose
  // Web API call was refused for its token would not wait behind a lifecycle
  // operation holding the persona. The pending-row rule's install

  // stop is queued in P's turn. So does the latch re-check's
  // builder (`buildLatchRecheck`): each round waits for P's
  // turn and runs the restart path's decision inside it, so it never overlaps
  // a teardown, a bring-up or a restart for P.
  test('one per-persona serializer, built once at module scope: its run is the serialize of initRestart, the connection manager, the bring-up controller, the lifecycle, the pending-row rule\'s install and the latch re-check\'s builder, and is used nowhere else', () => {
    const serializer = constOf('createPersonaSerializer')
    expect(callsOf(SERVER_CODE, 'createPersonaSerializer')).toHaveLength(1)
    const decl = SERVER_CODE.search(new RegExp(`^const\\s+${serializer}\\s*=\\s*createPersonaSerializer\\s*\\(\\s*\\)\\s*$`, 'm'))
    expect(decl).toBeGreaterThanOrEqual(0)
    expect(insideMain(SERVER_CODE, decl)).toBe(false)
    const factories = ['initRestart', 'createPersonaConnectionManager', 'createPersonaBringUpController', 'createPersonaLifecycle', 'setPendingRowRule', LATCH_RECHECK_BUILDER]
    for (const factory of factories) {
      expect([factory, onlyCallProps(factory).get('serialize')]).toEqual([factory, `${serializer}.run`])
    }
    // Beyond its declaration, the serializer is named only in those values.
    expect(indicesOf(new RegExp(`(?<![\\w.$])${serializer}\\b`, 'g'), SERVER_CODE)).toHaveLength(1 + factories.length)
  })

  // Every dependency is required, so the typecheck catches a missing one; it
  // cannot catch one bound to a stub (`() => undefined`, `async () => {}`) or
  // two same-typed ones swapped (forgetFailures/forgetDisconnectedStreak).
  // Each value is pinned to the production function or object it must be.
  // there is no delete, so no `deleteInstance` is passed (the
  // exact key list below) and nothing deleting a row is imported.
  test('createPersonaLifecycle gets every production dependency: nothing stubbed, nothing swapped, nothing extra', () => {
    const props = onlyCallProps('createPersonaLifecycle')
    const loaded = loadedConfigName(SERVER_CODE)
    const notifier = constOf('createPersonaNotifier')

    // The same per-persona queue as restarts and bring-up retries (test above).
    const expected = new Map<string, string>([
      ['serialize', `${constOf('createPersonaSerializer')}.run`],
      ['incarnationFor', 'key => channelDeliveryStore?.authority.incarnation(key)'],
      ['suspendService', 'key => { deliveryLifecycle?.clearDeferred(key) deliveryReporting?.suspend(key) cancelRestartTimer(key) retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_NOT_UP) }'],
      // The server's own instances, whose states, held tokens and live
      // connections the credentials change and the recovery act on
      // (`state`, `changeCredentials`; `reconnectCredentials`,
      // `replaceRetryTokens`): a separate instance would type-check but
      // change nothing the server serves.
      ['bringUps', constOf('createPersonaBringUpController')],
      ['connections', constOf('createPersonaConnectionManager')],
      ['suspendService', 'key => { deliveryLifecycle?.clearDeferred(key) deliveryReporting?.suspend(key) cancelRestartTimer(key) retryTimers.stop(key, UNAVAILABLE_RETRY_STOP_NOT_UP) }'],
      // Cancel retries and both hold resolvers (Memory, then Post) through the
      // isolation helper at teardown submission; the later routing cleanup
      // still includes them all.
      ['cancelThreadMemory', 'key => forgetPersonaState(key, [ k => threadMemoryRetries?.forget(k), k => ownPostLookups?.forget(k), k => memoryHolds?.forget(k), k => postHolds?.forget(k), ])'],
      ['routing', `{ ...${constOf('createPersonaRouting')}, forget: key => forgetPersonaState(key, [ k => ${constOf('createPersonaRouting')}.forget(k), k => deliveryReporting?.forget(k), k => sharedStateReporting?.forget(k), k => deliveryPreparation?.forget(k), k => deliveryEngines?.forget(k), k => deliveryLifecycle?.forget(k), k => memoryHolds?.forget(k), k => postHolds?.forget(k), k => threadMemoryRetries?.forget(k), k => ownPostLookups?.forget(k), k => ownPostJoins?.forget(k), k => threadMemory?.forget(k), ]) }`],
      // A later bring-up awaits this key's Thread Memory load, then recovers
      // queued joins, releases its untracked Post Holds and, once that
      // settles, starts detached Memory Hold resolution before connecting,
      // only while running with both holders.
      ['loadThreadMemory', "async key => { if (!threadMemoryWorkAllowed(key)) return await threadMemory?.loadKey(key) if (threadMemoryWorkAllowed(key) && deliveryQueue && threadMemory) { recoverQueuedJoins(key, deliveryQueue, threadMemory) void postHolds?.releaseUntracked(key).then(() => { if (threadMemoryWorkAllowed(key)) return memoryHolds?.resolve(key, 'recovered') }).catch(() => {}) ownPostLookups?.kick(key) } }"],
      ['destinations', constOf('createPersonaDestinations')],
      ['destinationHold', constOf('createPersonaDestinationHold')],
      ['notifier', notifier],
      // The live applied set, read at call time.
      ['appliedPersonas', `() => ${loaded}?.personas ?? []`],
      // Dry run: the teardown makes no agent-director call.
      ['dryRun', 'isDryRun()'],
      ['isShuttingDown', '() => shuttingDown'],
      ['whenLaunchSettled', 'whenLaunchSettled'],
      // optional in the deps, so only this pin makes sure a production
      // teardown cancels a launch's wait for a working row instead of waiting
      // it out (up to 10 minutes).
      ['cancelLaunchWait', 'cancelWorkingRowWait'],
      ['cancelRestartTimer', 'cancelRestartTimer'],
      ['forgetFailures', 'forgetFailures'],
      // Teardown forgets both the health streak and receipt memory for this same key.
      ['forgetDisconnectedStreak', '(key) => { forgetDisconnectedStreak(key); forgetMcpDeliveryState(key) }'],
      // optional in the deps, so only this pin makes sure production
      // ends a torn-down key's not-connected episode (notice latch, pane evidence).
      ['forgetNotConnectedEpisode', 'forgetNotConnectedEpisode'],
      // The silent per-key reset (never the boot reset of every persona).
      ['resetOutageState', 'resetAllToHealthy'],
      ['forgetPersonaPrompts', 'forgetPersonaPrompts'],
      // The silent per-key ack-tracker forget, so a key added again starts clean.
      ['forgetAcks', 'forgetPersonaAcks'],
      // The silent per-key Reactions In Force forget, so a key added again
      // starts from its applied Effective reactions.
      ['forgetReactionsInForce', 'forgetReactionsInForce'],
      ['dropSession', 'dropPersonaSessionAndKeepAlive'],
      // optional in the deps, so only this pin makes
      // sure production reads the key's raised outage classes after its kill:
      // without it an ENVIRONMENT or CONFIG outcome counts as covered by an
      // onset while the key is applied, raised or not.
      ['outageFlags', 'getOutageFlags'],
      // optional in the deps, so only this pin makes
      // sure a production teardown forgets the key from every old-life
      // hold's waiting record (no hold's end retries a persona that is gone)
      // and stops a wait no persona left in the applied configuration waits
      // on: the session manager's own entry, not a stub.
      ['forgetOldLifeWaits', 'forgetOldLifeWaits'],
    ])
    // Functions and objects with a parameter name of the source's choosing.
    const shaped = [
      'log', 'forgetReplyReminders', 'storageCheck', 'launch', 'stopDelivery', 'stopLiveRowSequence', 'stopRetryTimer',
      'forgetConflictLatch', 'forgetInvalidFlagsHold', 'forgetNoticeEpisodes', 'killInstance', 'raiseKillFailureAlert',
    ]
    expect([...props.keys()].sort()).toEqual([...expected.keys(), ...shaped].sort())
    for (const [dep, value] of expected) expect([dep, props.get(dep)]).toEqual([dep, value])
    const bringUpProps = onlyCallProps('createPersonaBringUpController')
    expect(bringUpProps.get('incarnationFor')).toBe(props.get('incarnationFor'))
    expect(bringUpProps.get('isShuttingDown')).toBe(props.get('isShuttingDown'))
    expect(importSource(SERVER_CODE, 'UNAVAILABLE_RETRY_STOP_NOT_UP')).toBe('./unavailable-retry.ts')

    // The imported production functions, each from its own module and not
    // shadowed by a local declaration of the same name.
    const imports: Record<string, string> = {
      forgetPersonaState: './persona-lifecycle.ts',
      whenLaunchSettled: './session-manager.ts',
      cancelWorkingRowWait: './session-manager.ts',
      killPersonaInstanceForTeardown: './session-manager.ts',
      KILL_RETRY_SYSTEM_CLOCK: './kill-retry.ts',
      createKillFailureAlerts: './persona-episodes.ts',
      KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN: './kill-failure-alert.ts',

      stopLiveRowSequence: './session-manager.ts',
      LIVE_ROW_STOP_TEARDOWN: './live-row-sequence.ts',
      forgetOldLifeWaits: './session-manager.ts',
      cancelRestartTimer: './restart.ts',
      forgetFailures: './backoff.ts',
      forgetDisconnectedStreak: './health-check.ts',
      forgetMcpDeliveryState: './mcp-delivery-state.ts',
      forgetNotConnectedEpisode: './session-manager.ts',
      resetAllToHealthy: './outage-state.ts',
      getOutageFlags: './outage-state.ts',
      forgetPersonaPrompts: './permission-poller.ts',
      forgetPersonaAcks: './ack-tracker.ts',
      forgetReactionsInForce: './persona-reactions.ts',
      runPersonaStorageCheck: './jsonl-persistence-check.ts',
      createUnavailableRetryController: './unavailable-retry.ts',
      UNAVAILABLE_RETRY_STOP_TORN_DOWN: './unavailable-retry.ts',
      UNAVAILABLE_RETRY_STOP_NOT_UP: './unavailable-retry.ts',
      createPersonaEpisodes: './persona-episodes.ts',
      createTmuxUnresponsiveCondition: './persona-episodes.ts',
      createConflictLatch: './conflict-latch.ts',
    }
    for (const [name, module] of Object.entries(imports)) {
      expect([name, importSource(SERVER_CODE, name)]).toEqual([name, module])
      expect([name, indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${name}\\b`, 'g'), SERVER_CODE)]).toEqual([name, []])
    }

    // The flag shutdown() sets, the one initRestart reads too.
    expect(props.get('isShuttingDown')).toBe(onlyCallProps('initRestart').get('isShuttingDown'))
    const [shutdownStart, shutdownEnd] = shutdownBody(SERVER_CODE)
    const raises = assignmentsOf('shuttingDown', 'true')
    expect(raises).toHaveLength(1)
    expect(raises[0]!).toBeGreaterThan(shutdownStart)
    expect(raises[0]!).toBeLessThan(shutdownEnd)

    // The session drop is the one the not-up dropper uses: a server.ts
    // function that drops the registry entry before the transport closes and
    // the keep-alive stops, so the closing stream schedules no restart.
    expect(onlyCallProps('createNotUpSessionDropper').get('drop')).toBe('dropPersonaSessionAndKeepAlive')
    expect(indicesOf(/\bfunction\s+dropPersonaSessionAndKeepAlive\s*\(/g, SERVER_CODE)).toHaveLength(1)

    // The log is the server log.
    expect(props.get('log')).toMatch(/^\(?\s*(\w+)\s*\)?\s*=>\s*console\s*\.\s*error\s*\(\s*\1\s*\)$/)

    expect(props.get('forgetReplyReminders')).toMatch(/^\(?key\)? => replyReminders\?\.forget\(key\) \?\? Promise\.resolve\(\)$/)

    // Teardown cancels the key's react hand-off work first, then stops
    // membership discovery and forgets readiness before the existing
    // delivery, lifecycle and reminder cleanup for this same key.
    const stopBody = props.get('stopDelivery') ?? ''
    const stopDelivery = stopBody.match(/^async \(?(\w+)\)? => \{ reactHandoff\?\.forget\(\1\); membershipScanner\?\.stop\(\1\); membershipReadiness\?\.forget\(\1\); const (\w+) = /)
    expect(stopDelivery).not.toBeNull()
    const [, stopKey, stoppingDelivery] = stopDelivery!
    expect(stopBody).toBe(`async (${stopKey}) => { reactHandoff?.forget(${stopKey}); membershipScanner?.stop(${stopKey}); membershipReadiness?.forget(${stopKey}); const ${stoppingDelivery} = deliveryEngines?.forget(${stopKey}); deliveryReporting?.forget(${stopKey}); deliveryLifecycle?.forget(${stopKey}); const remindersStopping = replyReminders?.forget(${stopKey}); await Promise.all([${stoppingDelivery}, remindersStopping]) }`)

    // optional in the deps, so only this pin makes
    // sure a production teardown stops the key's live-row sequence (right
    // after delivery, waiting for its call in flight): the session
    // manager's stop entry over the installed registry for that key with the
    // teardown reason, not a stub, not another key's stop or every persona's
    // (`stopAll`, the registry's `close`), not a latch or shutdown reason
    // (imported above, not shadowed).
    const stopSequence = (props.get('stopLiveRowSequence') ?? '').match(
      /^\(?(\w+)\)? => stopLiveRowSequence\((\w+), LIVE_ROW_STOP_TEARDOWN\)$/,
    )
    expect(stopSequence).not.toBeNull()
    expect(stopSequence![2]).toBe(stopSequence![1])

    // the teardown's kill is the session
    // manager's teardown kill entry for that key (the checked kill inside the
    // bounded retry, arming nothing and latching nothing) on the production
    // kill-retry clock: not a stub, not the one-try checked kill, not another
    // key's kill, not a test or hand-built clock, and nothing else in its
    // options (imported above, not shadowed).
    const killInstance = (props.get('killInstance') ?? '').match(
      /^\(?(\w+)\)? => killPersonaInstanceForTeardown\((\w+), \{\s*clock:\s*KILL_RETRY_SYSTEM_CLOCK\s*\}\)$/,
    )
    expect(killInstance).not.toBeNull()
    expect(killInstance![2]).toBe(killInstance![1])

    // required, so the typecheck catches it missing;
    // it cannot catch it bound to a stub, to a second alerts instance (one
    // over episodes a teardown never forgets and shutdown never closes), to
    // another context's route (one that posts to Slack), or with the key, the
    // decision or the latched flag swapped. It raises the decision it is
    // given, for the key it is given, unlatched (the teardown latches
    // nothing), with the context 'persona teardown', on the server's one
    // kill-failure alerts instance, built over the one notice episodes
    // instance (imported above, not shadowed).
    const alerts = constOf('createKillFailureAlerts')
    expect(onlyCallProps('createKillFailureAlerts').get('episodes')).toBe(constOf('createPersonaEpisodes'))
    const raiser = (props.get('raiseKillFailureAlert') ?? '').match(new RegExp(`^\\((\\w+), (\\w+)\\) => ${alerts}\\.raise\\((\\{[\\s\\S]*\\})\\)$`))
    expect(raiser).not.toBeNull()
    const raised = objectProperties(raiser![3]!)
    expect(Object.fromEntries(raised)).toEqual({
      key: raiser![1]!,
      decision: raiser![2]!,
      latched: 'false',
      context: 'KILL_FAILURE_CONTEXT_PERSONA_TEARDOWN',
    })

    // the teardown stops the key's UNAVAILABLE retry timer on
    // the server's one retry controller (the one installed as the outage
    // state's trigger sink; pinned in tests/server-startup-wiring.test.ts),
    // with the torn-down reason: not a stub, not the restart timer's cancel,
    // not another controller, and never every persona's timer.
    // with the timer stopped, "CSCB keeps retrying" no longer holds,
    // so the same binding cancels the key's tmux-unresponsive alert check on
    // the server's one condition (not a local shadow, not another key's).
    const retryTimers = constOf('createUnavailableRetryController')
    const condition = constOf('createTmuxUnresponsiveCondition')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${condition}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    const stopRetry = (props.get('stopRetryTimer') ?? '').match(
      new RegExp(
        `^\\(?(\\w+)\\)? => \\{ ${retryTimers}\\.stop\\((\\w+), UNAVAILABLE_RETRY_STOP_TORN_DOWN\\);? ` +
          `${condition}\\.cancelAlert\\((\\w+), UNAVAILABLE_RETRY_STOP_TORN_DOWN\\);? \\}$`,
      ),
    )
    expect(stopRetry).not.toBeNull()
    expect([stopRetry![2], stopRetry![3]]).toEqual([stopRetry![1], stopRetry![1]])

    // the teardown silently forgets the key's notice
    // episodes on the server's one episodes instance (its shutdown wiring is
    // pinned in tests/server-startup-wiring.test.ts): not a stub, not another
    // instance or module's forget, not a local shadow of the instance, and
    // never every persona's episodes.
    const noticeEpisodes = constOf('createPersonaEpisodes')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${noticeEpisodes}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    const forgetEpisodes = (props.get('forgetNoticeEpisodes') ?? '').match(
      new RegExp(`^\\(?(\\w+)\\)? => ${noticeEpisodes}\\.forget\\((\\w+)\\)$`),
    )
    expect(forgetEpisodes).not.toBeNull()
    expect(forgetEpisodes![2]).toBe(forgetEpisodes![1])

    // the teardown silently forgets the key's latch on the
    // server's one latch (its build and binding count are pinned in the test
    // after the boot install's): not a stub, not another instance's
    // forget, not a local shadow of the instance, and never every persona's.
    const latch = constOf('createConflictLatch')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${latch}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    const forgetLatch = (props.get('forgetConflictLatch') ?? '').match(
      new RegExp(`^\\(?(\\w+)\\)? => ${latch}\\.forget\\((\\w+)\\)$`),
    )
    expect(forgetLatch).not.toBeNull()
    expect(forgetLatch![2]).toBe(forgetLatch![1])

    // the teardown silently forgets the key's
    // ErrInvalidFlags hold on the server's one hold (its build and bindings
    // are pinned in tests/server-startup-wiring.test.ts): not a stub, not
    // another instance's forget, not a local shadow, never every persona's.
    const hold = constOf('createInvalidFlagsHold')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${hold}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)
    const forgetHold = (props.get('forgetInvalidFlagsHold') ?? '').match(
      new RegExp(`^\\(?(\\w+)\\)? => ${hold}\\.forget\\((\\w+)\\)$`),
    )
    expect(forgetHold).not.toBeNull()
    expect(forgetHold![2]).toBe(forgetHold![1])

    // The storage check at apply posts through the persona notifier.
    const storage = (props.get('storageCheck') ?? '').match(new RegExp(`^\\(?(\\w+)\\)? => runPersonaStorageCheck\\((\\w+), ${notifier}\\.notify\\)$`))
    expect(storage).not.toBeNull()
    expect(storage![2]).toBe(storage![1])

    // The launch at apply is the retry launch: the applied config read at
    // call time, the start-time one (the config onApplied spreads) as
    // fallback, not at startup.
    const launch = props.get('launch') ?? ''
    const m = launch.match(new RegExp(`^\\((\\w+)\\) => spawnForPersona\\(\\1, ${loaded} \\?\\? (\\w+), false\\)$`))
    expect(m).not.toBeNull()
    expect(m![2]).toBe(startTimeConfig())
    expect(launch).toBe(onlyCallProps('createPersonaBringUpController').get('launch') ?? '')
  })

  // The template holds the reply rule only and a confirmed apply never
  // rewrites it, so the boot install's result has no consumer. The
  // typecheck cannot catch a second install (an apply-time rewrite), its
  // result bound and handed to a lifecycle dependency, the install itself
  // passed on as a reference, or an install moved behind a branch or before
  // the start set the applied config.
  test('the boot install is one bare `await installSlackChannelBotTemplate()` in main()\'s own statement list, after the start resolution and before detection is armed: no argument, no binding, no other reference, and no template rebuilt or refreshed in server.ts', () => {
    const calls = callsOf(SERVER_CODE, 'installSlackChannelBotTemplate')
    expect(calls).toHaveLength(1)
    const installAt = calls[0]!
    expect(onlyCallArguments(SERVER_CODE, 'installSlackChannelBotTemplate').trim()).toBe('')
    // The whole statement is the awaited call: nothing binds, assigns,
    // chains or passes on its result.
    const statement = SERVER_CODE.slice(SERVER_CODE.lastIndexOf('\n', installAt) + 1, SERVER_CODE.indexOf('\n', installAt))
    expect(statement).toMatch(/^\s*await\s+installSlackChannelBotTemplate\s*\(\s*\)\s*;?\s*$/)
    const awaitAt = SERVER_CODE.lastIndexOf('await', installAt)
    expect(atMainTopLevel(SERVER_CODE, awaitAt)).toBe(true)
    expect(installAt).toBeGreaterThan(startResolution(SERVER_CODE).assignAt)
    expect(installAt).toBeLessThan(onlyMethodCall('startDetection').at)
    // Named only by its import and that call (no reference handed to a dependency).
    const imported = SERVER_CODE.match(/\bimport\s*\{[^}]*?(?<![\w$])installSlackChannelBotTemplate\b/)
    expect(imported).not.toBeNull()
    const importAt = imported!.index! + imported![0].lastIndexOf('installSlackChannelBotTemplate')
    expect(indicesOf(/(?<![\w$.])installSlackChannelBotTemplate\b/g, SERVER_CODE)).toEqual([importAt, installAt])

    // The production function, not a local stand-in; server.ts never
    // builds or rewrites the template itself.
    expect(importSource(SERVER_CODE, 'installSlackChannelBotTemplate')).toBe('./agent-director-template.ts')
    expect(indicesOf(/\b(?:let|const|var|function)\s+installSlackChannelBotTemplate\b/g, SERVER_CODE)).toEqual([])
    expect(anyCallOf('buildTemplateParams')).toEqual([])
    expect(anyCallOf('makeTemplate')).toEqual([])
    expect(indicesOf(/(?<![\w$])\w*[Rr]efresh\w*Template\w*\s*\(/g, SERVER_CODE)).toEqual([])
  })

  // `forgetConflictLatch` is required, so the typecheck
  // catches it missing; it cannot catch it bound to a stub or to a second
  // latch (the removed persona would stay latched on the one the launches
  // ask), nor a second forget of the server's latch elsewhere (a forget-all
  // at shutdown, which rules out: a restart drops every latch with
  // the process). Its form is pinned in the test above.
  test('the teardown\'s latch forget is bound exactly once, to the server\'s one latch: the instance\'s only forget in server.ts is that binding', () => {
    const latch = constOf('createConflictLatch')
    expect(callsOf(SERVER_CODE, 'createConflictLatch')).toHaveLength(1)
    expect(insideMain(SERVER_CODE, SERVER_CODE.search(new RegExp(`\\bconst\\s+${latch}\\s*=`)))).toBe(true)

    // The step is named once in server.ts: as a property of the one
    // createPersonaLifecycle({ … }), whose literal has no duplicate key
    // (objectProperties throws on one).
    const [open, close] = balancedAfter(SERVER_CODE, callsOf(SERVER_CODE, 'createPersonaLifecycle')[0]!, '(', ')')
    const steps = indicesOf(/(?<![\w$])forgetConflictLatch\b/g, SERVER_CODE)
    expect(steps).toHaveLength(1)
    expect(steps[0]!).toBeGreaterThan(open)
    expect(steps[0]!).toBeLessThan(close)
    expect(onlyCallProps('createPersonaLifecycle').get('forgetConflictLatch')).toMatch(new RegExp(`=> ${latch}\\.forget\\(`))

    // The latch's forget is read nowhere else: not called (with any key, or
    // in a loop over every persona), not passed on as a reference.
    const forgets = indicesOf(new RegExp(`(?<![\\w$.])${latch}\\s*[?!]?\\.\\s*forget\\b`, 'g'), SERVER_CODE)
    expect(forgets).toHaveLength(1)
    expect(forgets[0]!).toBeGreaterThan(steps[0]!)
    expect(forgets[0]!).toBeLessThan(close)
    expect(indicesOf(new RegExp(`(?<![\\w$.])${latch}\\s*(?:\\?\\.|!)?\\s*\\[`, 'g'), SERVER_CODE)).toEqual([])
  })

  // `forgetInvalidFlagsHold` is required, so the
  // typecheck catches it missing; it cannot catch it bound to a stub or to a
  // second hold (the removed persona would stay held on the one the launch
  // entries ask, and a later version change would retry a persona that is
  // gone), nor a second per-key forget of the server's hold elsewhere. The
  // shutdown's forget-all goes through the module-scope holder, not the
  // instance (pinned in tests/server-startup-wiring.test.ts). Its form is
  // pinned in the test above.
  test('the teardown\'s ErrInvalidFlags hold forget is bound exactly once, to the server\'s one hold: the instance\'s only per-key forget in server.ts is that binding', () => {
    const hold = constOf('createInvalidFlagsHold')
    expect(callsOf(SERVER_CODE, 'createInvalidFlagsHold')).toHaveLength(1)
    expect(insideMain(SERVER_CODE, SERVER_CODE.search(new RegExp(`\\bconst\\s+${hold}\\s*=`)))).toBe(true)

    // The step is named once in server.ts: as a property of the one
    // createPersonaLifecycle({ … }).
    const [open, close] = balancedAfter(SERVER_CODE, callsOf(SERVER_CODE, 'createPersonaLifecycle')[0]!, '(', ')')
    const steps = indicesOf(/(?<![\w$])forgetInvalidFlagsHold\b/g, SERVER_CODE)
    expect(steps).toHaveLength(1)
    expect(steps[0]!).toBeGreaterThan(open)
    expect(steps[0]!).toBeLessThan(close)
    expect(onlyCallProps('createPersonaLifecycle').get('forgetInvalidFlagsHold')).toMatch(new RegExp(`=> ${hold}\\.forget\\(`))

    // The hold's per-key forget is read nowhere else: not called (with any
    // key, or in a loop over every persona), not passed on as a reference.
    const forgets = indicesOf(new RegExp(`(?<![\\w$.])${hold}\\s*[?!]?\\.\\s*forget\\b`, 'g'), SERVER_CODE)
    expect(forgets).toHaveLength(1)
    expect(forgets[0]!).toBeGreaterThan(steps[0]!)
    expect(forgets[0]!).toBeLessThan(close)
    expect(indicesOf(new RegExp(`(?<![\\w$.])${hold}\\s*(?:\\?\\.|!)?\\s*\\[`, 'g'), SERVER_CODE)).toEqual([])
  })
})

// ---------------------------------------------------------------------------

//)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The persona notifier's startup-errors recorder and the teardown's window
//
// ---------------------------------------------------------------------------

describe('server.ts builds the one persona notifier with the production startup-errors recorder, and the teardown\'s window is that notifier\'s', () => {
  // Tied to src by type: renaming any of these fails the typecheck.
  const NOTIFIER_FACTORY: keyof typeof PersonaNotifierModule = 'createPersonaNotifier'
  const RECORDER: keyof PersonaNotifierDeps = 'recordStartupError'
  const LIFECYCLE_NOTIFIER: keyof PersonaLifecycleDeps = 'notifier'
  const WINDOW_ENTRIES: ReadonlyArray<keyof PersonaNotifier> = ['submitTeardown', 'settleTeardown', 'openTeardownWindow', 'closeTeardownWindow']

  // The recorder is optional (absent, a window notice's line says no entry was
  // written) and any function type-checks, so a production notifier with no
  // recorder, a stand-in, or `recordStartupError` given a test `logDir` would
  // pass every behaviour suite while no persona-teardown-notice entry reached
  // the operator's startup-errors.log. What the window writes is tested in
  // tests/persona-notifier.test.ts.
  test('the one createPersonaNotifier call, at module scope, gets startup-errors.ts\'s recordStartupError with its default log directory: the class and the message passed through, nothing else', () => {
    expect(callsOf(SERVER_CODE, NOTIFIER_FACTORY)).toHaveLength(1)
    const notifier = constOf(NOTIFIER_FACTORY)
    expect(insideMain(SERVER_CODE, callsOf(SERVER_CODE, NOTIFIER_FACTORY)[0]!)).toBe(false)
    expect(importSource(SERVER_CODE, NOTIFIER_FACTORY)).toBe('./persona-notifier.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${NOTIFIER_FACTORY}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${notifier}\\b`, 'g'), SERVER_CODE)).toHaveLength(1)

    // `(classLabel, message) => recordStartupError(classLabel, message)` (the
    // parameters' names free, two arguments: no cause and no options, so no
    // `logDir`), or the function itself.
    const recorder = onlyCallProps(NOTIFIER_FACTORY).get(RECORDER)
    expect(recorder).toMatch(new RegExp(`^(?:${RECORDER}|\\((\\w+), (\\w+)\\) => ${RECORDER}\\(\\1, \\2\\))$`))
    expect(importSource(SERVER_CODE, RECORDER)).toBe('./startup-errors.ts')
    expect(indicesOf(new RegExp(`\\b(?:let|const|var|function)\\s+${RECORDER}\\b`, 'g'), SERVER_CODE)).toEqual([])
    expect(onlyCallArguments(SERVER_CODE, NOTIFIER_FACTORY)).not.toMatch(/\blogDir\b/)
  })

  // The window entries are optional on the lifecycle's notifier dependency,
  // so a lifecycle bound to another notifier, or a window driven from
  // server.ts beside the lifecycle's, would type-check while the window the
  // teardown opens was not the one the notices go through.
  test('the lifecycle\'s notifier, which carries the window entries, is that same notifier, and server.ts drives none of the window entries itself', () => {
    const notifier = constOf(NOTIFIER_FACTORY)

    expect(onlyCallProps('createPersonaLifecycle').get(LIFECYCLE_NOTIFIER)).toBe(notifier)
    for (const entry of WINDOW_ENTRIES) expect([entry, anyCallOf(entry)]).toEqual([entry, []])
  })
})

// ---------------------------------------------------------------------------
// In-place changes reach their consumers through the live applied config
// ---------------------------------------------------------------------------

/** The top-level properties of the module-scope `const <name>: <Type> = { … }` object literal. */
function constObjectProps(name: string): Map<string, string> {
  const decls = indicesOf(new RegExp(`\\bconst\\s+${name}\\s*(?::\\s*\\w+\\s*)?=\\s*\\{`, 'g'), SERVER_CODE)
  expect(decls).toHaveLength(1)
  expect(insideMain(SERVER_CODE, decls[0]!)).toBe(false)
  return objectProperties(SERVER_CODE.slice(SERVER_CODE.indexOf('=', decls[0]!)))
}

describe('in-place consumers read the applied config onApplied swaps, at call time (step 3)', () => {
  // A confirmed channels, delivery, destination, DM contact or DMs-switch
  // change is applied by step 1's swap of the holder (pinned above); step 3
  // only clears per-persona caches. A consumer bound to a copy taken at start
  // would keep the old values until the next restart.
  test('the applied config holder is one module-scope `let`, the one onApplied reassigns', () => {
    const loaded = loadedConfigName(SERVER_CODE)
    const decls = [...SERVER_CODE.matchAll(new RegExp(`\\b(?:let|const|var)\\s+${loaded}\\b[^\\n]*`, 'g'))]
    expect(decls.map((d) => d[0].trim())).toEqual([`let ${loaded}: PersonaConfig | null = null`])
    expect(insideMain(SERVER_CODE, decls[0]!.index!)).toBe(false)
    // onApplied's swap target is this holder (startTimeConfig fails otherwise).
    startTimeConfig()
  })

  test('the persona routing (posting scope, delivery) reads the holder at call time', () => {
    expect(onlyCallProps('createPersonaRouting').get('getPersonaConfig')).toBe(`() => ${loadedConfigName(SERVER_CODE)}`)
  })

  test('getAppliedPersona, declared once at module scope, returns only a supported key from the current holder', () => {
    const decls = indicesOf(/\bfunction\s+getAppliedPersona\s*\(/g, SERVER_CODE)
    expect(decls).toHaveLength(1)
    expect(insideMain(SERVER_CODE, decls[0]!)).toBe(false)
    expect(indicesOf(/\b(?:let|const|var)\s+getAppliedPersona\b/g, SERVER_CODE)).toEqual([])
    const [params, paramsEnd] = balancedAfter(SERVER_CODE, decls[0]!, '(', ')')
    const key = SERVER_CODE.slice(params, paramsEnd).match(/^\s*(\w+)\s*:\s*string\s*$/)
    expect(key).not.toBeNull()
    const [, bodyEnd] = balancedAfter(SERVER_CODE, paramsEnd, '{', '}')
    // Execute the production lookup over the mutable holder without flattening its body.
    const lookupCode = new Bun.Transpiler({ loader: 'ts' }).transformSync(
      `let ${loadedConfigName(SERVER_CODE)}: PersonaConfig | null = null\n` +
      SERVER_CODE.slice(decls[0]!, bodyEnd + 1) +
      `\nreturn { get: getAppliedPersona, set: value => { ${loadedConfigName(SERVER_CODE)} = value } }`,
    )
    const lookup = new Function('isSupportedPersona', lookupCode)(isSupportedPersona) as {
      get(key: string): Persona | undefined
      set(value: PersonaConfig | null): void
    }
    const config = makePersonaConfig()
    const supported = config.personas[0]!
    expect(lookup.get(supported.key)).toBeUndefined()
    lookup.set(config)
    expect(lookup.get(supported.key)).toBe(supported)
    expect(lookup.get('absent')).toBeUndefined()
    lookup.set({ ...config, personas: [refusePersona(supported)] })
    expect(lookup.get(supported.key)).toBeUndefined()
    lookup.set(config)
    expect(lookup.get(supported.key)).toBe(supported)
  })

  // The event router's, the permission poller's and the destination hold's
  // getPersona are pinned in tests/permission-relay-wiring.test.ts.
  test.each([
    ['the persona notifier (destination, DM contact and switch for notices)', () => onlyCallProps('createPersonaNotifier')],
    ['the MCP session tools (reply scope)', () => constObjectProps('sessionToolDeps')],
  ])('%s get getPersona: getAppliedPersona', (_consumer, props) => {
    expect(props().get('getPersona')).toBe('getAppliedPersona')
  })
})

// ---------------------------------------------------------------------------
// Server-wide settings keep their start-time values until the next start
// ---------------------------------------------------------------------------

describe('server-wide settings keep their start-time values after a confirmed apply (the server-wide row)', () => {
  // Every consumer of a server-wide setting reads the applied config holder
  // (at call time, as the consumers above, or once at start, as the
  // listener's bind and port). After an apply that holder is exactly what
  // configInEffect makes of the start-time config and the confirmed one, so
  // no consumer can see a confirmed server-wide value before the next start,
  // except the allow_invited_channels switch, the one server-wide setting
  // applied in place.
  // The reply chunk settings reach their one consumer (the reply tool)
  // through the one accessor getReplySettings, which reads the same holder at
  // call time (pinned by the last tests of this block). The acknowledgement
  // reactions are each persona's Reactions In Force, not a server-wide
  // setting (tests/server-startup-wiring.test.ts pins their wiring).
  test('configInEffect takes the confirmed persona set and allow_invited_channels switch and keeps every other server-wide setting of the start-time config', () => {
    const startTime = makePersonaConfig({ claude_config_dir: '/start/claude', box_admin_channel: 'C0START01' }, '/start-base')
    const persona = startTime.personas[0]!
    // Every server-wide setting changed (the switch turned on among them), one
    // added (append_system_prompt_file) and one dropped (claude_config_dir), and the
    // persona set replaced.
    const applied = makePersonaConfig(
      {
        box_admin_channel: 'C0APPLIED01',
        personas: [{ ...requireClaudePersona(persona), key: 'other', name: 'Other', claude_config_dir: '/applied/claude' }],
        bind: '0.0.0.0',
        port: 4200,
        session_restart_delay: 5,
        health_check_interval: 30,
        messages_waiting_grace_period: 45,
        exit_timeout: 7,
        stop_timeout: 9,
        cozempic_prescription: 'aggressive',
        system_prompt_mode: 'replace',
        resume_enabled: false,
        stop_hook_bootstrap: false,
        fresh_system_prompt: false, // the start's true is kept
        agent_director_poll_interval_ms: 12_345,
        agent_director_call_timeout_ms: MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
        append_system_prompt_file: '/applied/prompt.md',
        queued_ack_reaction: 'hourglass',
        ack_reaction: 'eyes',
        reply_chunk_limit: 1000,
        reply_chunk_mode: 'length',
        [MODE_SWITCH_SETTING]: 'open',
      },
      '/applied-base',
    )
    const serverWide = Object.keys(startTime).filter((key) => key !== 'personas').sort()
    // The fixture changes every server-wide setting the start has.
    for (const key of serverWide) {
      expect([key, applied[key as keyof typeof applied]]).not.toEqual([key, startTime[key as keyof typeof startTime]])
    }
    const before = structuredClone({ startTime, applied })

    const inEffect = configInEffect(startTime, applied)
    expect(Object.keys(inEffect).sort()).toEqual([...serverWide, 'personas'].sort())
    // The switch from the confirmed config; every other setting from start time.
    expect(serverWide).toContain(MODE_SWITCH_SETTING)
    for (const key of serverWide) {
      const from = key === MODE_SWITCH_SETTING ? applied : startTime
      expect([key, inEffect[key as keyof typeof inEffect]]).toEqual([key, from[key as keyof typeof from]])
    }
    // A setting the start did not have stays absent until the next start.
    expect('append_system_prompt_file' in inEffect).toBe(false)
    // The confirmed persona set itself, each persona's resolved (inherited)
    // values included.
    expect(inEffect.personas).toBe(applied.personas)
    // Pure: neither input is changed, and the result is a new object.
    expect({ startTime, applied }).toEqual(before)
    expect(inEffect).not.toBe(startTime)
    expect(inEffect).not.toBe(applied)
  })

  test('the applied config holder is written only by the start and by onApplied\'s configInEffect, and only the launch preparer\'s appliedConfig reads the reload controller\'s own applied config, which nothing writes into', () => {
    const { controller, loaded, outcome, assignAt } = startResolution(SERVER_CODE)
    const writes = [...SERVER_CODE.matchAll(new RegExp(`(?<![\\w.$])${loaded}\\s*(?:[-+*/|&?]{1,2})?=(?![=>])\\s*([^\\n;]*)`, 'g'))]
    const startTime = startTimeConfig()
    const param = (controllerProps().get('onApplied') ?? '').match(/^\(?\s*(\w+)/)![1]!
    expect(writes.map((w) => w[1]!.trim()).sort()).toEqual([`${outcome}.config`, `configInEffect(${startTime}, ${param})`].sort())
    expect(writes.find((w) => w[1]!.trim() === `${outcome}.config`)!.index).toBe(assignAt)
    // The controller's applied() carries a confirmed change's server-wide
    // values; a consumer bound to it would apply them at once. The one
    // exception is SR-4.5's Shared Prompt File: the launch preparer's
    // appliedConfig, read at each Launch Call, and no other reference.
    const preparerAt = callsOf(SERVER_CODE, 'createLaunchPromptPreparer')
    expect(preparerAt).toHaveLength(1)
    expect(onlyCallProps('createLaunchPromptPreparer').get('appliedConfig')).toBe(`() => ${controller}.applied()?.config`)
    const [preparerOpen, preparerClose] = balancedAfter(SERVER_CODE, preparerAt[0]!, '(', ')')
    const appliedRefs = indicesOf(/\.\s*applied\b/g, SERVER_CODE)
    expect(appliedRefs).toHaveLength(1)
    expect(appliedRefs[0]! > preparerOpen && appliedRefs[0]! < preparerClose).toBe(true)
    // The start's config is the controller's own object until a whole-value
    // write replaces the holder, so a member write through it would change the
    // config detection compares config.json with, and that alone would be a
    // pending change.
    const members = '(?:\\s*!?\\.\\s*[\\w$]+|\\s*\\[[^\\]]*\\])+'
    for (const config of [loaded, startTime, `${outcome}\\s*\\.\\s*config`]) {
      const memberWrite = `(?<![\\w.$])${config}${members}\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])`
      const mutation = `\\bObject\\s*\\.\\s*(?:assign|defineProperty|defineProperties)\\s*\\(\\s*${config}\\s*[,)]|\\bdelete\\s+${config}\\b`
      expect([config, indicesOf(new RegExp(`${memberWrite}|${mutation}`, 'g'), SERVER_CODE)]).toEqual([config, []])
    }
  })

  // carry: the reply chunking must not follow a confirmed server-wide change
  // before the next start. Its consumer gets the accessor itself (not a value
  // taken once, not a stand-in), so each use reads it again.
  test.each([
    ['the MCP session tools (the reply tool\'s chunking)', () => constObjectProps('sessionToolDeps')],
  ])('%s get getReplySettings: getReplySettings, the one accessor', (_consumer, props) => {
    expect(props().get('getReplySettings')).toBe('getReplySettings')
    // Nothing in server.ts calls the accessor: the session tools receive the
    // accessor itself, and the stage callbacks read Reactions In Force.
    const reads = anyCallOf('getReplySettings')
    const declaration = indicesOf(/(?<=\bfunction\s+)getReplySettings\s*\(/g, SERVER_CODE)
    expect(declaration).toHaveLength(1)
    expect(reads).toEqual(declaration)
    const reporting = callsOf(SERVER_CODE, 'createDeliveryReporting')[0]!
    const [open, close] = balancedAfter(SERVER_CODE, reporting, '(', ')')
    expect(indicesOf(/\bgetReplySettings\b/g, SERVER_CODE).filter(at => at > open && at < close)).toEqual([])
  })

  test('getReplySettings, declared once at module scope, is exactly `return replySettingsOf(<applied config holder>)`, with config.ts\'s replySettingsOf', () => {
    const decls = indicesOf(/\bfunction\s+getReplySettings\s*\(/g, SERVER_CODE)
    expect(decls).toHaveLength(1)
    expect(insideMain(SERVER_CODE, decls[0]!)).toBe(false)
    expect(indicesOf(/\b(?:let|const|var)\s+getReplySettings\b/g, SERVER_CODE)).toEqual([])
    const [paramsStart, paramsEnd] = balancedAfter(SERVER_CODE, decls[0]!, '(', ')')
    expect(SERVER_CODE.slice(paramsStart, paramsEnd).trim()).toBe('')
    const [bodyStart, bodyEnd] = balancedAfter(SERVER_CODE, paramsEnd, '{', '}')
    expect(SERVER_CODE.slice(paramsEnd + 1, bodyStart - 1).replace(/\s+/g, ' ').trim()).toBe(': ReplySettings')
    // The whole body: the holder onApplied swaps (read at call time), never
    // the reload controller's applied config, a copy taken at start or a
    // hand-written merge of the two keys.
    const holder = loadedConfigName(SERVER_CODE)
    expect(SERVER_CODE.slice(bodyStart, bodyEnd).replace(/\s+/g, ' ').trim()).toMatch(
      new RegExp(`^return replySettingsOf\\s*\\(\\s*${holder}\\s*\\)\\s*;?$`),
    )
    // config.ts's pure function (tested below), not a local stand-in.
    expect(importSource(SERVER_CODE, 'replySettingsOf')).toBe('./config.ts')
    expect(indicesOf(/\b(?:function|let|const|var)\s+replySettingsOf\b/g, SERVER_CODE)).toEqual([])
  })

  test('replySettingsOf over the holder after a confirmed apply that changes both chunk settings (and both reactions) yields the start-time chunk values and no reaction', () => {
    const startTime = makePersonaConfig({ queued_ack_reaction: 'hourglass', ack_reaction: 'eyes', reply_chunk_limit: 2000, reply_chunk_mode: 'length' }, '/start-base')
    const applied = makePersonaConfig({ queued_ack_reaction: 'bee', ack_reaction: 'thumbsup', reply_chunk_limit: 1000, reply_chunk_mode: 'newline' }, '/applied-base')
    const startValues: ReplySettings = { reply_chunk_limit: 2000, reply_chunk_mode: 'length' }
    // The fixture changes both chunk settings.
    expect(replySettingsOf(applied)).toEqual({ reply_chunk_limit: 1000, reply_chunk_mode: 'newline' })

    // onApplied's `<holder> = configInEffect(<start-time>, <confirmed>)` (pinned above).
    const inEffect = configInEffect(startTime, applied)

    // Exactly the two chunk keys: a reaction key (start-time or confirmed)
    // would make toEqual fail.
    expect(replySettingsOf(inEffect)).toEqual(startValues)
  })

  test('replySettingsOf retains default chunking after a confirmed change', () => {
    const startTime = makePersonaConfig({}, '/start-base')
    const applied = makePersonaConfig({ queued_ack_reaction: 'hourglass', ack_reaction: 'eyes', reply_chunk_limit: 1000, reply_chunk_mode: 'length' }, '/applied-base')

    const settings = replySettingsOf(configInEffect(startTime, applied))

    expect(settings).toEqual(replySettingsOf(startTime))
    expect(Object.keys(settings).sort()).toEqual(['reply_chunk_limit', 'reply_chunk_mode'])
    expect([settings.reply_chunk_limit, settings.reply_chunk_mode]).not.toEqual([1000, 'length'])
  })
})

// ---------------------------------------------------------------------------
// replySettingsOf: the server-wide reply chunking settings of a config
// ---------------------------------------------------------------------------

describe('replySettingsOf', () => {
  const DEFAULTS: ReplySettings = { reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT, reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE }
  const CHUNK_KEYS = ['reply_chunk_limit', 'reply_chunk_mode']

  test.each([
    ['null (before the start resolves)', null],
    ['undefined', undefined],
  ])('with no config (%s): exactly the default chunking', (_label, config) => {
    const settings = replySettingsOf(config)

    expect(settings).toEqual(DEFAULTS)
    expect(Object.keys(settings).sort()).toEqual(CHUNK_KEYS)
  })

  test('a config with both reactions and both chunk keys: exactly its two chunk values, no reaction key, and the config is not changed', () => {
    const config = makePersonaConfig({ queued_ack_reaction: 'hourglass', ack_reaction: 'eyes', reply_chunk_limit: 1234, reply_chunk_mode: 'length' }, '/base')
    // Not the defaults, so a default can't stand in for a value read.
    expect([config.reply_chunk_limit, config.reply_chunk_mode]).not.toEqual([DEFAULT_REPLY_CHUNK_LIMIT, DEFAULT_REPLY_CHUNK_MODE])
    const before = structuredClone(config)

    const settings = replySettingsOf(config)

    expect(settings).toEqual({ reply_chunk_limit: 1234, reply_chunk_mode: 'length' })
    expect(Object.keys(settings).sort()).toEqual(CHUNK_KEYS)
    expect(config).toEqual(before)
  })

  test('a config missing both chunk keys and both reactions: the default chunking', () => {
    const { queued_ack_reaction: _q, ack_reaction: _a, reply_chunk_limit: _l, reply_chunk_mode: _m, ...rest } = makePersonaConfig({}, '/base')
    const config = rest as PersonaConfig
    expect(['ack_reaction', 'queued_ack_reaction', 'reply_chunk_limit', 'reply_chunk_mode'].filter((key) => key in config)).toEqual([])

    expect(replySettingsOf(config)).toEqual(DEFAULTS)
  })

  test('a config with reactions but no chunk keys: the default chunking, and its reactions not carried', () => {
    const { reply_chunk_limit: _l, reply_chunk_mode: _m, ...rest } = makePersonaConfig({ queued_ack_reaction: 'hourglass', ack_reaction: 'eyes' }, '/base')

    const settings = replySettingsOf(rest as PersonaConfig)

    expect(settings).toEqual(DEFAULTS)
    expect(Object.keys(settings).sort()).toEqual(CHUNK_KEYS)
  })
})

test('production removal previews consume queue counts as facts and confirmation exposes the retained event', () => {
  const props = controllerProps()
  expect(props.get('queueOpenCount')).toMatch(/^key\s*=>\s*deliveryQueue\?\.openCount\(key\)\s*\?\?\s*0$/)
  expect(props.get('onQueueRetained')).toMatch(/^key\s*=>\s*deliveryQueue\?\.retained\(key\)$/)
})
