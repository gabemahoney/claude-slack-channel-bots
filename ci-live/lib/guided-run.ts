import type { ContainerExec } from './container.ts'
import type { CheckContext } from '../checks/context.ts'
import { guidedSpec, guidedPrompt, guidedProblems, safeInstructionsReview, validGuidedCodex, GUIDED_TIMEOUT_MS, type GuidedProjection, type GuidedReply, type SetupAgent } from './guided-setup.ts'
import { guidedFailureReason, readGuidedState, type GuidedPhase } from './guided-diagnostics.ts'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const GUIDED_DRIVER_FILES = ['guided-native.ts', 'guided-setup.ts', 'guided-agent.ts', 'guided-files.ts', 'guided-diagnostics.ts', 'codex-scratch.ts', 'codex-config-keys.ts', 'redact.ts', 'live-config.ts', 'personas.ts'] as const
export const GUIDED_DRIVER_DIR = '/home/testuser/cscb-live/guided-driver'

/** Used by main and exercised over real scratch files by the unit tests. */
export function guidedStateSink(resultsDir: string) {
  return (name: string, text: string): void => {
    if (!/^guided-(?:claude|codex)-[a-f0-9]{24}-state\.json$/.test(name)) throw new Error('Guided Setup state filename refused')
    writeFileSync(join(resultsDir, name), text, { mode: 0o600, flag: 'wx' })
  }
}
class DriverFailure extends Error {
  constructor(readonly phase: GuidedPhase, readonly skillUnavailable = false) { super('Guided Setup native phase failed') }
}

export interface GuidedService {
  run(agent: SetupAgent, ctx: CheckContext): Promise<{ problems: string[]; evidence: string[] }>
  complete(run?: string): boolean
  close(signal?: AbortSignal): Promise<boolean>
}

/** Host-side orchestrator. Sources, secrets and container I/O are injected;
 * the checks never load browser/runtime modules or native APIs. */
export function createGuidedService(options: {
  model: string
  secrets(): readonly string[]
  source(name: typeof GUIDED_DRIVER_FILES[number] | 'install-real-codex.sh'): string
  nonce(): string
  restoreCredentials(): void
  retainInstructions(name: string, text: string): void
  retainState(name: string, text: string): void
}): GuidedService {
  const passed = new Map<SetupAgent, string>()
  const verifierSha256 = createHash('sha256').update(options.source('install-real-codex.sh')).digest('hex')
  const closers: (() => Promise<any>)[] = []
  let running = false
  let closing: Promise<boolean> | undefined
  let cancelled = false
  let installed = false
  const checkOpen = () => { if (cancelled) throw new Error('Guided Setup cleanup cancelled further operations') }
  async function install(container: ContainerExec) {
    checkOpen()
    if (installed) return
    const r = await container.exec(['mkdir', '-m', '700', '-p', GUIDED_DRIVER_DIR])
    checkOpen()
    if (r.code !== 0) throw new Error('Guided Setup driver preparation failed')
    for (const file of GUIDED_DRIVER_FILES) {
      checkOpen()
      await container.writeFile(`${GUIDED_DRIVER_DIR}/${file}`, options.source(file), '600')
      checkOpen()
    }
    checkOpen()
    installed = true
  }
  return {
    complete: (run = passed.get('claude')) => !cancelled && !!run && passed.get('claude') === run && passed.get('codex') === run,
    close(signal) {
      if (signal?.aborted) cancelled = true
      signal?.addEventListener('abort', () => { cancelled = true }, { once: true })
      return closing ??= (async () => {
        if (running || cancelled) { cancelled = true; return false } // interrupted: raw scan is uncertified
        try {
          for (const close of closers) {
            checkOpen()
            const scan = await close()
            checkOpen()
            if (scan?.complete !== true || scan.sources < 1 || scan.violations !== 0) return false
          }
          return true // no scenario started produces no native conversation
        } catch { return false }
      })()
    },
    async run(agent, ctx) {
      if (closing || running) throw new Error('Guided Setup cannot overlap or run after cleanup')
      checkOpen()
      passed.delete(agent)
      if (ctx.mode !== 'real' || !ctx.human) throw new Error('Guided Setup requires the real test workspace')
      const spec = guidedSpec(ctx.runId, agent, options.nonce(), options.model, [ctx.ids.dHome, ctx.ids.coordination], ctx.ids.bots.d.userId, ctx.ids.bots.d.botId)
      guidedPrompt(spec, options.secrets()) // refusal before any container or chat operation
      let snapshot: any, stateNotice: string | undefined
      const stateName = `guided-${agent}-${spec.nonce}-state.json`
      const retainState = (finish?: GuidedProjection) => {
        if (stateNotice) return stateNotice
        const text = readGuidedState(snapshot?.stateProjection, options.secrets(), spec, finish)
        stateNotice = 'Guided Setup state projection withheld: unavailable, invalid or scan finding'
        if (text) {
          try { options.retainState(stateName, text); stateNotice = `retained state file: ${stateName}` }
          catch { stateNotice = 'Guided Setup state projection withheld: write failed' }
        }
        return stateNotice
      }
      const parse = (text: string) => {
        try {
          const v = JSON.parse(text)
          // The driver emits one JSON.stringify record. Reject duplicate
          // members before a later value can hide a failed verification.
          if (!v || typeof v !== 'object' || Array.isArray(v) || JSON.stringify(v) !== text.replace(/\n$/, '')) return undefined
          return v
        }
        catch { return undefined }
      }
      const recoverSnapshot = async () => {
        try {
          checkOpen()
          const r = await ctx.container.exec(['bun', `${GUIDED_DRIVER_DIR}/guided-native.ts`, 'diagnostics'], {
            stdin: JSON.stringify({ spec, secrets: options.secrets() }), timeoutMs: 15_000,
          })
          checkOpen()
          if (r.code === 0 && !r.timedOut) snapshot = parse(r.stdout)
        } catch { /* no raw transport or native error leaves this boundary */ }
      }
      const native = async (phase: GuidedPhase, replies?: GuidedReply[]) => {
        checkOpen()
        if (phase !== 'cleanup') snapshot = undefined
        let result
        try {
          result = await ctx.container.exec(['bun', `${GUIDED_DRIVER_DIR}/guided-native.ts`, phase], {
            stdin: JSON.stringify({ spec, secrets: options.secrets(), verifierSha256, replies }), timeoutMs: GUIDED_TIMEOUT_MS + 240_000,
          })
        } catch { checkOpen(); throw new DriverFailure(phase) }
        checkOpen()
        const value = parse(result.stdout)
        if (phase !== 'cleanup' && !result.timedOut) snapshot = value
        // Neither stdout nor stderr from a failed native operation is echoed.
        if (result.code !== 0 || result.timedOut) {
          throw new DriverFailure(phase, value?.error_code === 'skill_unavailable')
        }
        if (!value) throw new DriverFailure(phase)
        return value
      }
      running = true
      let finished = false
      try {
        await install(ctx.container)
        checkOpen()
        ctx.creds.moveDIntoMount()
        closers.push(() => native('cleanup'))
        await native('prepare')
        checkOpen()
        const bot = await native('wizard')
        checkOpen()
        if (bot.instance !== `cscb_${spec.name}` || typeof bot.session !== 'string' || !validGuidedCodex(spec, bot.codex)) throw new DriverFailure('wizard')
        const replies: GuidedReply[] = []
        for (const channel of spec.channels) {
          checkOpen()
          const inputTs = await ctx.human.post(channel, `<@${spec.botUser}> Please give the setup signature. Run ${spec.run}; input ${spec.nonce}.`)
          checkOpen()
          const reply = await ctx.human.waitForBotMessage(channel, { userId: spec.botUser, botId: spec.botId }, inputTs,
            (_text, message) => message.thread_ts === inputTs, 180_000)
          checkOpen()
          if (!reply) throw new Error('Guided Setup Bot reply deadline exceeded')
          replies.push({ channel, inputTs, replyTs: reply.ts, threadTs: reply.thread_ts, user: reply.user, botId: reply.bot_id,
            text: reply.text, instance: bot.instance, session: bot.session, receivedInput: false })
        }
        checkOpen()
        const projection = await native('finish', replies) as GuidedProjection
        checkOpen()
        finished = true
        // Recheck the bounded export before any host write or evidence text.
        // Refreshed secrets were checked inside containment before export.
        projection.instructionsReview = safeInstructionsReview(projection.instructionsReview?.text, projection.scans, options.secrets())
        const problems = guidedProblems(spec, projection)
        if (bot.session && projection.bot.session !== bot.session) problems.push('Guided Setup Bot session changed')
        const stateEvidence = retainState(projection)
        if (!stateEvidence.startsWith('retained state file:')) problems.push(stateEvidence)
        const review = projection.instructionsReview
        const retainedName = `guided-${agent}-${spec.nonce}-instructions.md`
        if (review) options.retainInstructions(retainedName, review.text)
        if (problems.length === 0) passed.set(agent, spec.run)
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
            ...projection.codex!.map(launch => `recorded: codex-native ${JSON.stringify(launch)}`),
            `wizard-generated instructions: ${spec.instructions}; rule=SETUP-${spec.nonce}; required template sections preserved; Recall absent; configuration validated`,
            `raw scans: ${projection.scans.sources} sources; 0 findings; complete=true`,
            ...projection.replies.map(r => `channel=${r.channel}; input=${r.inputTs}; reply=${r.replyTs}`),
          ]),
        ] }
      } catch (error) {
        if (cancelled) throw error
        if (!snapshot) await recoverSnapshot()
        checkOpen()
        const notice = retainState() // Always before cleanup can overwrite state.json.
        ctx.runNotes.push(`Guided Setup ${agent}: ${notice}`)
        if (error instanceof DriverFailure) {
          if (error.skillUnavailable) throw new Error('Installed user skill discovery/invocation unavailable (Epic 5 design risk)')
          throw new Error(`${guidedFailureReason(error.phase, snapshot?.diagnostics, options.secrets())}; ${notice}`)
        }
        throw new Error(`Guided Setup host operation failed; raw output withheld; ${notice}`)
      } finally {
        // Preserve the originating failure (including the design-risk code).
        // close() must still certify cleanup/scans before the lease can end.
        try { if (!finished && !cancelled) await native('cleanup').catch(() => undefined) }
        finally { try { options.restoreCredentials() } finally { running = false } }
      }
    },
  }
}
