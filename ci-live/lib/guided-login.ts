/** Contained only. A single in-memory mask set spans both scenarios and
 * every phase, including failed operations and the final raw scans. */
import { CODEX_LOGIN_TARGET, CODEX_LOGIN_RECOVERY, type LoginRead } from './codex-auth.ts'
import { observeCodexLogin, requestCodexLogin } from './codex-login-bridge.ts'
import type { createScratchCodexLifecycle } from './codex-scratch.ts'
import { GUIDED_NATIVE_ROOT, type GuidedAuthProof, type GuidedCheckpoint } from './guided-setup.ts'
import { secretForms } from './redact.ts'
import { nativeFailureStatus, type GuidedNativeSite } from './guided-diagnostics.ts'

type Guard = ReturnType<typeof createScratchCodexLifecycle>
type Consumer = { instance: string; home: string; guard: Guard; proof: GuidedAuthProof[] }
const refusal = () => new Error(CODEX_LOGIN_RECOVERY)

/** Keep retirement independent of the phase that failed. Always attempt the
 * authoritative retirement, even if stopping the Bot server fails. */
export async function retireGuidedWriter(io: {
  started: boolean
  stopServer?(): Promise<unknown>
  retire(): Promise<void>
  finish?(stopped: boolean): Promise<void>
}): Promise<{ ok: true } | { ok: false; reason: 'server' | 'retirement' | 'persistence' }> {
  let failure: 'server' | 'retirement' | undefined
  if (io.started) {
    try { await io.stopServer?.() } catch { failure = 'server' }
    try { await io.retire() } catch { failure = 'retirement' }
  }
  try { await io.finish?.(!failure) }
  catch { return { ok: false, reason: failure ?? 'persistence' } }
  return failure ? { ok: false, reason: failure } : { ok: true }
}

export function createGuidedLogin(request = requestCodexLogin, mount = CODEX_LOGIN_TARGET) {
  const values = new Set<string>()
  let active: Consumer | undefined
  let finishAttempted = false
  let failed = false
  // Keep the first site alongside the driver's private scan set. A failed
  // login still forbids collectSecrets(), even for a diagnostic response.
  let firstFailure: GuidedNativeSite | undefined
  function recordFailure(site: GuidedNativeSite) { firstFailure ??= site }
  function failureStatus() {
    return firstFailure && nativeFailureStatus(firstFailure, [...values])
  }

  function checked(run: () => void) {
    try { run() } catch { recordFailure('scratch-guard'); failed = true; throw refusal() }
  }
  async function send(...args: Parameters<typeof request>) {
    try { await request(...args) } catch { recordFailure('login-bridge'); failed = true; throw refusal() }
  }

  function collectSecrets(known: readonly string[] = []) {
    if (failed) throw refusal()
    for (const value of known) values.add(value)
    return [...values]
  }

  function retain(v: unknown, secret = false) {
    if (typeof v === 'string' && v && secret) {
      for (const token of [v, v.trim()]) if (token) for (const form of secretForms(token)) values.add(form)
    } else if (v && typeof v === 'object') {
      for (const [key, child] of Object.entries(v)) retain(child, secret || /token|api.?key|secret/i.test(key))
    }
  }

  async function observe(c?: Consumer): Promise<LoginRead> {
    if (failed || active !== c) throw refusal()
    try {
      const read = await observeCodexLogin(GUIDED_NATIVE_ROOT, c?.home ?? CODEX_LOGIN_TARGET, request, mount)
      retain(read.json)
      return read
    } catch { recordFailure('login-bridge'); failed = true; throw refusal() }
  }

  function record(c: Consumer, checkpoint: GuidedCheckpoint) {
    // A guarded relaunch checks the live file and the original receipt
    // again, without starting another consumer or resetting its timeline.
    if ((checkpoint === 'launch' || checkpoint === 'idle')
      && c.proof.some(p => p.instance === c.instance && p.checkpoint === checkpoint)) return
    const cleaned = checkpoint === 'cleanup'
    const authPhase = cleaned ? 'cleaned' : checkpoint === 'prepare' ? 'absent' : 'active'
    c.proof.push({ instance: c.instance, checkpoint, authPhase, privateRegular: authPhase === 'active',
      ...(cleaned ? { persistenceVerified: true as const } : {}) })
  }

  return {
    collectSecrets, recordFailure, failureStatus,
    get active() { return active },
    get failed() { return failed },
    prepare(c: Consumer) {
      checked(() => c.guard.check('prepare'))
      record(c, 'prepare')
    },
    async activate(c: Consumer) {
      if (failed || active) throw refusal()
      checked(() => c.guard.check('inactive'))
      await send(GUIDED_NATIVE_ROOT, 'activate', c.home)
      active = c
      finishAttempted = false
      const read = await observe(c)
      checked(() => c.guard.check('activation', read))
      record(c, 'activation')
    },
    async beforeSpawn(c: Consumer) {
      // Relaunch of the same active home observes the current file.
      const read = await observe(c)
      checked(() => c.guard.beforeSpawn(read))
    },
    async launched(c: Consumer, instance: string) {
      if (instance !== c.instance || active !== c) throw refusal()
      const read = await observe(c)
      checked(() => c.guard.afterSpawn(instance, read))
      record(c, 'launch')
    },
    async idle(c: Consumer) {
      const read = await observe(c)
      checked(() => c.guard.check('idle', read))
      record(c, 'idle')
    },
    async refresh() {
      await observe(active)
      return collectSecrets()
    },
    async finish(c: Consumer, stopped: boolean) {
      if (!stopped) recordFailure('writer-retirement')
      if (active !== c || finishAttempted) throw refusal()
      finishAttempted = true
      // A config/receipt failure still permits the independent login
      // protocol to save a valid refresh from a verified stopped writer.
      let verified = false
      try {
        if (stopped) {
          const read = await observe(c)
          c.guard.check('recovery', read)
          record(c, 'recovery')
          c.guard.check('before-removal', read)
          record(c, 'before-removal')
          verified = true
        }
      } catch (error) {
        recordFailure('scratch-guard')
        throw error
      } finally {
        try {
          await request(GUIDED_NATIVE_ROOT, 'finish', c.home, () => stopped)
          if (!stopped || !verified) throw refusal()
          active = undefined
          checked(() => c.guard.check('cleanup'))
          await observe()
          record(c, 'cleanup')
        } catch { recordFailure('login-bridge'); failed = true; throw refusal() }
      }
    },
  }
}
