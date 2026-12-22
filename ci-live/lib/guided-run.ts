import type { ContainerExec } from './container.ts'
import type { CheckContext } from '../checks/context.ts'
import { guidedSpec, guidedPrompt, guidedProblems, safeInstructionsReview, validGuidedAuth, validGuidedCodex, GUIDED_NATIVE_ROOT, GUIDED_TIMEOUT_MS, type GuidedProjection, type GuidedReply, type SetupAgent } from './guided-setup.ts'
import { GuidedFailures, guidedFailureReason, readGuidedState, type GuidedHostSite, type GuidedPhase } from './guided-diagnostics.ts'
import { CODEX_LOGIN_RECOVERY, type LoginBridge } from './codex-login.ts'
import { rawViolations } from './guided-files.ts'
import { GUIDED_DRIVER_FILES } from './docker.ts'
import { secretForms } from './redact.ts'
import { CONTAINER_LOGS_WAIT_MS, realCollectorClock, type CollectorClock } from './container-logs.ts'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export { GUIDED_DRIVER_FILES }
export const GUIDED_DRIVER_DIR = '/home/testuser/cscb-live/guided-driver'
const DRIVER_ENTRY = `${GUIDED_DRIVER_DIR}/guided-native.ts`

/** Used by main and exercised over real scratch files by the unit tests. */
export function guidedStateSink(resultsDir: string) {
  return (name: string, text: string): void => {
    if (!/^guided-(?:claude|codex)-[a-f0-9]{24}-state\.json$/.test(name)) throw new Error('Guided Setup state filename refused')
    writeFileSync(join(resultsDir, name), text, { mode: 0o600, flag: 'wx' })
  }
}
class DriverFailure extends Error {
  constructor(readonly phase: Exclude<GuidedPhase, 'cleanup'>, readonly skillUnavailable = false) { super('Guided Setup native phase failed') }
}

export interface GuidedService {
  run(agent: SetupAgent, ctx: CheckContext): Promise<{ problems: string[]; evidence: string[] }>
  complete(run?: string): boolean
  close(signal?: AbortSignal): Promise<boolean>
  failureDetails?(): string[]
}

/** Sealing follows the contained driver's stopped-writer handoff. A timeout
 * or an incomplete response can never substitute for the acknowledgement. */
export async function sealGuidedDriver(io: {
  seal(): Promise<{ code: number; timedOut?: boolean; stdout: string; stderr: string }>
  driver: Promise<boolean>
  dispose(): Promise<void>
  failures?: GuidedFailures
}): Promise<{ ok: true } | { ok: false; reason: 'seal' | 'driver' | 'bridge' }> {
  let reason: 'seal' | 'driver' | 'bridge' | undefined = 'seal'
  try {
    const r = await io.seal()
    io.failures?.native(r)
    if (r.code === 0 && !r.timedOut && r.stdout.replace(/\n$/, '') === '{"sealed":true}' && !r.stderr) {
      reason = 'driver'
      if (await io.driver === true) reason = undefined
    }
  } catch { /* retain the failing step only */ }
  if (reason) io.failures?.seal(reason === 'seal' ? 'seal' : 'seal-driver')
  try { await io.dispose() } catch { io.failures?.seal('seal-bridge'); reason = 'bridge' }
  return reason ? { ok: false, reason } : { ok: true }
}

function parseDriverRecord(text: string) {
  try {
    const value = JSON.parse(text)
    // The driver emits one JSON.stringify record. A duplicate may otherwise
    // hide an earlier failure in a later projection.
    if (value && typeof value === 'object' && !Array.isArray(value)
      && JSON.stringify(value) === text.replace(/\n$/, '')) return value
  } catch { /* withhold malformed input */ }
}

/** One normal phase. Keep cancellation checks on both sides of transport,
 * then scan both streams before interpreting or retaining a response. */
export async function runGuidedPhase(phase: Exclude<GuidedPhase, 'cleanup'>, io: {
  container: Pick<ContainerExec, 'exec'>
  checkOpen(): void
  input(): string
  checkOutput(stdout: string, stderr: string): void
  snapshot(value: unknown): void
  failures?: GuidedFailures
}) {
  io.checkOpen()
  io.snapshot(undefined)
  let result
  try {
    result = await io.container.exec(['bun', DRIVER_ENTRY, phase], {
      stdin: io.input(), timeoutMs: GUIDED_TIMEOUT_MS + 240_000,
    })
  } catch { io.checkOpen(); throw new DriverFailure(phase) }
  io.checkOpen()
  io.failures?.native(result)
  io.checkOutput(result.stdout, result.stderr)
  const value = parseDriverRecord(result.stdout)
  if (!result.timedOut) io.snapshot(value)
  if (result.code !== 0 || result.timedOut || !value) {
    throw new DriverFailure(phase, value?.error_code === 'skill_unavailable')
  }
  return value
}

/** Host-side orchestrator. Sources, secrets and container I/O are injected;
 * the checks never load browser/runtime modules or native APIs. */
export function createGuidedService(options: {
  model: string
  secrets(): readonly string[]
  failures?: GuidedFailures
  clock?: CollectorClock
  login?: {
    connect(cancelled: () => boolean, allowActivation: (home: string) => boolean): Promise<LoginBridge>
    refresh(): void
    secretValues(): readonly string[]
  }
  source(name: typeof GUIDED_DRIVER_FILES[number] | 'install-real-codex.sh'): string
  nonce(): string
  restoreCredentials(): void
  retainInstructions(name: string, text: string): void
  retainState(name: string, text: string): void
}): GuidedService {
  const failures = options.failures ?? new GuidedFailures()
  const passed = new Map<SetupAgent, string>()
  const verifierSha256 = createHash('sha256').update(options.source('install-real-codex.sh')).digest('hex')
  let bridge: LoginBridge | undefined
  let driver: Promise<boolean> | undefined
  let container: ContainerExec | undefined
  let starting: Promise<void> | undefined
  let disposed: Promise<void> | undefined
  let failed = false, unsafe = false
  const entry = DRIVER_ENTRY
  const bridgeEntry = `${GUIDED_DRIVER_DIR}/codex-login-bridge.ts`
  const dispose = () => bridge ? disposed ??= bridge.close() : Promise.resolve()
  function refuse(site?: GuidedHostSite): never {
    if (site) failures.phase(site)
    unsafe = true
    throw new Error(CODEX_LOGIN_RECOVERY)
  }
  function refresh() {
    try { if (!options.login) return refuse('login-missing'); options.login.refresh() }
    catch { refuse('refresh') }
  }
  function input(spec: Parameters<typeof guidedPrompt>[0], replies?: GuidedReply[]) {
    refresh()
    // The native driver reads Codex credentials only from its private
    // mount/home. Never send them back through a generic redactor list.
    const privateForms = new Set(options.login!.secretValues().flatMap(value =>
      [value, value.trim()].flatMap(secretForms)))
    const secrets = options.secrets().filter(value => !privateForms.has(value))
    const text = JSON.stringify({ spec, secrets, verifierSha256, replies })
    if ([...privateForms].some(value => value && text.includes(value))) refuse('input-scan')
    return text
  }
  function checkOutput(stdout: string, stderr: string) {
    refresh()
    if (rawViolations(stdout, options.secrets()) || rawViolations(stderr, options.secrets())) refuse('output-scan')
  }
  let running = false
  let sealing = false
  let closing: Promise<boolean> | undefined
  let cancelled = false
  let installed = false
  // Authorize only the host-selected homes during this wizard phase.
  // The bridge binds each finish to the activating connection.
  let expectedHomes: string[] = []
  const completedHomes: string[] = []
  function allowActivation(home: string) {
    if (cancelled || unsafe || expectedHomes[0] !== home) return false
    expectedHomes.shift()
    return true
  }
  function requireHandoffs(finished: readonly string[], active?: string, minimum = finished.length) {
    try {
      const observed = bridge?.handoffs?.()
      if (observed && observed.active === active && observed.finished.length >= minimum
        && observed.finished.length <= finished.length && observed.finished.every((home, i) => finished[i] === home)) return
    } catch { /* a failed bridge cannot certify output */ }
    refuse('handoff')
  }
  const checkOpen = () => { if (cancelled) throw new Error('Guided Setup cleanup cancelled further operations') }
  async function install(target: ContainerExec) {
    checkOpen()
    if (installed) return
    container = target
    const r = await container.exec(['mkdir', '-m', '700', '-p', GUIDED_DRIVER_DIR])
    checkOpen()
    if (r.code !== 0) throw new Error('Guided Setup driver preparation failed')
    for (const file of GUIDED_DRIVER_FILES) {
      checkOpen()
      await container.writeFile(`${GUIDED_DRIVER_DIR}/${file}`, options.source(file), '600')
      checkOpen()
    }
    checkOpen()
    if (!options.login) return refuse('login-missing')
    const wait = container.exec(['bun', bridgeEntry, 'wait', GUIDED_NATIVE_ROOT], { timeoutMs: 35_000 })
    const [bootstrap, connected] = await Promise.allSettled([wait, options.login.connect(() => cancelled, allowActivation)])
    if (connected.status === 'fulfilled') bridge = connected.value
    if (cancelled) { await dispose(); checkOpen() }
    if (!bridge || bootstrap.status !== 'fulfilled' || bootstrap.value.code !== 0 || bootstrap.value.timedOut
      || bootstrap.value.stdout || bootstrap.value.stderr) return refuse('bootstrap')
    driver = container.exec(['bun', entry, 'serve'], { timeoutMs: 2 * 60 * 60_000 })
      .then(r => r.code === 0 && !r.timedOut && !r.stdout && !r.stderr, () => false)
    installed = true
  }
  async function close() {
    const interrupted = running
    if (interrupted) cancelled = true
    if (interrupted && !driver) return false // install observes cancellation and disposes a late bridge
    try { await starting }
    catch {
      try { await dispose() } catch { /* already unsafe */ }
      unsafe = true
      return false
    }
    if (!driver) return !interrupted && !unsafe && !bridge
    sealing = true
    try {
      const result = await sealGuidedDriver({
        seal: () => container!.exec(['bun', entry, 'seal'], { stdin: '{}', timeoutMs: 60_000 }),
        driver, dispose, failures,
      })
      if (!result.ok) unsafe = true
      return !interrupted && !unsafe && !cancelled
    } finally { sealing = false }
  }
  return {
    failureDetails: () => failures.takeDetails(options.secrets()),
    complete: (run = passed.get('claude')) => !failed && !unsafe && !cancelled && !!run && passed.get('claude') === run && passed.get('codex') === run,
    close(signal) {
      const abort = () => {
        // The same signal can abort later log collection after a clean seal.
        if (sealing) failures.seal('seal-cancelled')
        cancelled = true
        unsafe = true
        void dispose().catch(() => undefined)
      }
      if (signal?.aborted) abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (closing) return closing
      // A full run closes this pair before Check 28 clears tmpfs on
      // restart. A signal may instead supply an earlier, urgent deadline.
      const clock = options.clock ?? realCollectorClock
      let timer: unknown
      const expired = new Promise<boolean>(resolve => {
        timer = clock.setTimeout(() => { abort(); resolve(false) }, CONTAINER_LOGS_WAIT_MS)
      })
      return closing = Promise.race([close(), expired]).finally(() => clock.clearTimeout(timer))
    },
    async run(agent, ctx) {
      if (unsafe || failed) refuse('host-operation')
      if (closing || running) {
        failed = true
        throw new Error('Guided Setup cannot overlap or run after cleanup')
      }
      checkOpen()
      passed.delete(agent)
      if (ctx.mode !== 'real' || !ctx.human) throw new Error('Guided Setup requires the real test workspace')
      const spec = guidedSpec(ctx.runId, agent, options.nonce(), options.model, [ctx.ids.dHome, ctx.ids.coordination], ctx.ids.bots.d.userId, ctx.ids.bots.d.botId)
      const wizard = agent === 'codex' ? [join(dirname(spec.home), 'wizard-home')] : []
      const homes = [...wizard, spec.folder], beforeBot = [...completedHomes, ...wizard]
      const afterBot = [...beforeBot, spec.folder]
      guidedPrompt(spec, options.secrets()) // refusal before any container or chat operation
      let snapshot: any, stateNotice: string | undefined
      const stateName = `guided-${agent}-${spec.nonce}-state.json`
      const retainState = (finish?: GuidedProjection) => {
        if (stateNotice) return stateNotice
        const text = readGuidedState(snapshot?.stateProjection, options.secrets(), spec, finish)
        stateNotice = 'Guided Setup state projection withheld: unavailable, invalid or scan finding'
        if (text) {
          // A failed phase can also supply a complete-looking projection.
          // Cleanup must have finished every activation claimed in it.
          if (!finish) {
            const claimed = JSON.parse(text).auth?.filter((row: { checkpoint: string }) => row.checkpoint === 'activation').length ?? 0
            requireHandoffs(afterBot, undefined, completedHomes.length + claimed)
          }
          if (rawViolations(stateName, options.secrets())) refuse('state-name')
          try { options.retainState(stateName, text); stateNotice = `retained state file: ${stateName}` }
          catch { stateNotice = 'Guided Setup state projection withheld: write failed' }
        }
        return stateNotice
      }
      const recoverSnapshot = async () => {
        try {
          checkOpen()
          const r = await ctx.container.exec(['bun', entry, 'diagnostics'], {
            stdin: input(spec), timeoutMs: 15_000,
          })
          checkOpen()
          failures.native(r)
          checkOutput(r.stdout, r.stderr)
          if (r.code === 0 && !r.timedOut) snapshot = parseDriverRecord(r.stdout)
        } catch { /* no raw transport or native error leaves this boundary */ }
      }
      const cleanup = async () => {
        if (cancelled || !installed) return false
        let refused: 'cleanup-transport' | 'cleanup-output' = 'cleanup-transport'
        try {
          // Cleanup must be obtainable even when the last refresh/read failed.
          const r = await ctx.container.exec(['bun', entry, 'cleanup'], {
            stdin: JSON.stringify({ spec, secrets: [] }), timeoutMs: 60_000,
          })
          checkOpen()
          failures.native(r)
          refused = 'cleanup-output'
          checkOutput(r.stdout, r.stderr)
          const scan = parseDriverRecord(r.stdout)
          if (r.timedOut) failures.cleanup('cleanup-timeout')
          else if (r.code !== 0) failures.cleanup('cleanup-exit')
          else if (scan?.complete !== true) failures.cleanup('cleanup-incomplete')
          else if (!Number.isSafeInteger(scan.sources) || scan.sources <= 0) failures.cleanup('cleanup-sources')
          else if (scan.violations !== 0) failures.cleanup('cleanup-findings')
          else return true
        } catch { failures.cleanup(refused) }
        return false
      }
      const native = (phase: Exclude<GuidedPhase, 'cleanup'>, replies?: GuidedReply[]) => runGuidedPhase(phase, {
        container: ctx.container, checkOpen, checkOutput, failures,
        input: () => input(spec, replies), snapshot: value => { snapshot = value },
      })
      running = true
      try {
        await (starting ??= install(ctx.container))
        checkOpen()
        ctx.creds.moveDIntoMount()
        const prepared = await native('prepare')
        if (!validGuidedAuth(spec, prepared.auth, 'prepare')) refuse('prepare-auth')
        if (prepared.prepared !== true) throw new DriverFailure('prepare')
        checkOpen()
        expectedHomes = [...homes]
        const bot = await native('wizard').finally(() => { expectedHomes = [] })
        checkOpen()
        requireHandoffs(beforeBot, spec.folder)
        if (!validGuidedAuth(spec, bot.auth, 'wizard')) refuse('wizard-auth')
        if (bot.instance !== `cscb_${spec.name}` || typeof bot.session !== 'string' || !validGuidedCodex(spec, bot.codex)) throw new DriverFailure('wizard')
        const replies: GuidedReply[] = []
        for (const channel of spec.channels) {
          checkOpen()
          requireHandoffs(beforeBot, spec.folder)
          const inputTs = await ctx.human.post(channel, `<@${spec.botUser}> Please give the setup signature. Run ${spec.run}; input ${spec.nonce}.`)
          checkOpen()
          const reply = await ctx.human.waitForBotMessage(channel, { userId: spec.botUser, botId: spec.botId }, inputTs,
            (_text, message) => message.thread_ts === inputTs, 180_000)
          checkOpen()
          if (!reply) throw new Error('Guided Setup Bot reply deadline exceeded')
          refresh()
          if (rawViolations(JSON.stringify(reply), options.secrets())) refuse('reply-scan')
          replies.push({ channel, inputTs, replyTs: reply.ts, threadTs: reply.thread_ts, user: reply.user, botId: reply.bot_id,
            text: reply.text, instance: bot.instance, session: bot.session, receivedInput: false })
        }
        checkOpen()
        const projection = await native('finish', replies) as GuidedProjection
        checkOpen()
        requireHandoffs(afterBot)
        // Recheck the bounded export before any host write or evidence text.
        // Refreshed secrets were checked inside containment before export.
        if (!validGuidedAuth(spec, projection.auth)) refuse('finish-auth')
        projection.instructionsReview = safeInstructionsReview(projection.instructionsReview?.text, projection.scans, options.secrets())
        if (projection.scans?.complete !== true || projection.scans.violations !== 0
          || !Number.isSafeInteger(projection.scans.sources) || projection.scans.sources < 4) refuse('finish-scan')
        const problems = guidedProblems(spec, projection)
        if (bot.session && projection.bot.session !== bot.session) problems.push('Guided Setup Bot session changed')
        const stateEvidence = retainState(projection)
        if (!stateEvidence.startsWith('retained state file:')) problems.push(stateEvidence)
        const review = stateEvidence.startsWith('retained state file:') ? projection.instructionsReview : undefined
        const retainedName = `guided-${agent}-${spec.nonce}-instructions.md`
        if (rawViolations(retainedName, options.secrets())) refuse('instructions-name')
        if (review) options.retainInstructions(retainedName, review.text)
        if (problems.length === 0) {
          completedHomes.push(...homes)
          passed.set(agent, spec.run)
        } else { failures.phase('evidence'); failed = true }
        return { problems, evidence: [
          `Guided Setup ${agent}: run=${spec.run}; nonce=${spec.nonce}`,
          stateEvidence,
          ...(review ? [
            `instructionsReviewRequired=true; MI SR-17.4 sign-off pending; retained file: ${retainedName}`,
            ...review.items.map((item, i) => `instruction review item ${i + 1}: ${item}`),
          ] : ['instructionsReviewRequired=true; generated instructions withheld because safe review evidence is unavailable']),
          ...(problems.length ? ['Guided Setup evidence failed validation; raw fields withheld'] : [
            `wizard: instance=${projection.wizard.instance}; session=${projection.wizard.session}; installed skill verified`,
            `bot: instance=${projection.bot.instance}; session=${projection.bot.session}; agent=codex; fresh=true`,
            ...projection.auth!.map(fact => `recorded: codex-auth ${JSON.stringify(fact)}`),
            ...projection.codex!.map(launch => `recorded: codex-native ${JSON.stringify(launch)}`),
            `wizard-generated instructions: ${spec.instructions}; rule=SETUP-${spec.nonce}; required template sections preserved; Recall absent; configuration validated`,
            `raw scans: ${projection.scans.sources} sources; 0 findings; complete=true`,
            ...projection.replies.map(r => `channel=${r.channel}; input=${r.inputTs}; reply=${r.replyTs}`),
          ]),
        ] }
      } catch (error) {
        failed = true
        failures.phase(!installed ? 'install' : error instanceof DriverFailure ? error.phase : 'host-operation')
        checkOpen()
        // Cleanup first, retaining the failed phase in memory. A later
        // apparently clean response cannot cure a previous safety failure.
        if (installed && !(await cleanup())) unsafe = true
        checkOpen()
        if (unsafe || !installed) refuse()
        if (!snapshot) await recoverSnapshot()
        checkOpen()
        if (unsafe) refuse()
        refresh()
        const notice = retainState()
        ctx.runNotes.push(`Guided Setup ${agent}: ${notice}`)
        if (error instanceof DriverFailure) {
          if (error.skillUnavailable) throw new Error('Installed user skill discovery/invocation unavailable (Epic 5 design risk)')
          throw new Error(`${guidedFailureReason(error.phase, snapshot?.diagnostics, options.secrets())}; ${notice}`)
        }
        throw new Error(`Guided Setup host operation failed; raw output withheld; ${notice}`)
      } finally {
        try { options.restoreCredentials() }
        catch { refuse('restore') }
        finally { running = false }
      }
    },
  }
}
