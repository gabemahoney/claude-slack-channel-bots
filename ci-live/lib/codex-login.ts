/** Import-safe admission. Token values live only in the lease closure. */
import { constants, closeSync, fstatSync, openSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { CODEX_LOGIN_TARGET, createCodexAdmission, type CodexLock, type CodexLoginLease } from './codex-auth.ts'
import * as parser from './codex-config-keys.ts'
import { countKnownSecrets, countTokenShaped } from './redact.ts'

export { CODEX_LOGIN_RECOVERY, CODEX_LOGIN_TARGET, CODEX_LOGIN_LOCK_WAIT_MS, CODEX_EXTRA_MEMORY_BYTES,
  CODEX_LOGIN_CONTAINER_LABEL, codexLoginContainerListArgs, assertNoCodexLoginContainers, CODEX_LOGIN_SCRIPTS, isCodexScript,
  readCodexLogin, type LoginIdentity, type LoginRead, type CodexLock, type CodexLoginDeps, type CodexLoginLease } from './codex-auth.ts'
export { codexLoginPids, serveCodexLogin, type LoginBridge } from './codex-login-bridge.ts'
export { CODEX_HOST_CONFIG_KEYS_ENV, decodeCodexHostConfigKeys } from './codex-config-keys.ts'
export { CODEX_VERSION } from './codex-scratch.ts'

export const { realCodexLoginDeps, acquireCodexLogin, codexModelFromConfig } = createCodexAdmission(
  resolve(import.meta.dir, '../..'), parser, (text, values) => !!(countTokenShaped(text) || countKnownSecrets(text, values)),
)

/** Linux flock locks the shared open-file description. The short-lived
 * utility inherits only fd 3; the runner keeps the close-on-exec descriptor
 * until release/exit. No lock helper survives the runner. */
export function openCodexLock(path: string, take: (fd: number) => { status: number | null; error?: unknown; signal?: unknown } = fd =>
  spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock', '3'], {
    stdio: ['ignore', 'ignore', 'ignore', fd], env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 5_000,
  })): CodexLock {
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | 0o2000000, 0o600)
  let closed = false
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o7777) !== 0o600 || st.nlink !== 1) throw new Error('invalid lock')
  } catch { closeSync(fd); throw new Error('Could not take the Codex login lock') }
  return {
    tryLock() {
      if (closed) return { kind: 'error', error: 'Codex login lock is closed' }
      let r: ReturnType<typeof take>
      try { r = take(fd) } catch { return { kind: 'error', error: 'Could not take the Codex login lock' } }
      if (r.status === 0 && !r.error && !r.signal) return { kind: 'taken' }
      if (r.status === 1 && !r.error && !r.signal) return { kind: 'held' }
      return { kind: 'error', error: 'Could not take the Codex login lock' }
    },
    release() { if (!closed) { closed = true; closeSync(fd) } },
  }
}

/** The live container also has its package and Slack credential mounts. */
export function assertLiveCodexMounts(mounts: readonly { source: string; target: string; readOnly: boolean }[], source: string): void {
  const login = mounts.filter(m => m.target === CODEX_LOGIN_TARGET || m.source === source)
  if (login.length !== 1 || login[0]?.source !== source || login[0]?.target !== CODEX_LOGIN_TARGET || login[0]?.readOnly !== false) {
    throw new Error('Live Codex container must have exactly one read-write login file mount')
  }
  if (mounts.length !== 3 || new Set(mounts.map(m => m.target)).size !== 3
    || mounts.some(m => m !== login[0] && (!m.readOnly || !['/tmp/package.tgz', '/home/testuser/.config/cscb-credentials'].includes(m.target)))) {
    throw new Error('Live Codex container has an unexpected mount')
  }
}

export const GUIDED_SETUP_IDS = ['GS-claude', 'GS-codex'] as const
export function needsGuidedSetup(dry: boolean, only: readonly string[]): boolean {
  return !dry && (only.length === 0 || GUIDED_SETUP_IDS.some(id => only.includes(id)))
}

/** The caller retains this guard during signal cleanup too. Retirement and
 * scans must complete before release; any failure retains the flock until
 * process exit, with the survivor label protecting subsequent runners. */
export class LiveCodexLease {
  private finishing: Promise<void> | undefined
  constructor(readonly login: CodexLoginLease, private readonly retainSecrets: (values: readonly string[]) => void) {
    this.retain()
  }
  private retain(): void {
    try { this.retainSecrets(this.login.secretValues()) }
    catch { this.login.fail() }
  }
  /** Collect refresh generations before masking logs, while still leased.
   * The final postcheck is repeated after verified container retirement. */
  refreshScanInputs(): void {
    try { this.login.collect() }
    finally { this.retain() }
  }
  finish(io: { retire(): Promise<boolean>; scan(): Promise<boolean> }): Promise<void> {
    return this.finishing ??= this.login.close({
      retire: () => io.retire(),
      scan: () => {
        this.retain()
        return io.scan()
      },
    })
  }
}
