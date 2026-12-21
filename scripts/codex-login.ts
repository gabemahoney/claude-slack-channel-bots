/** Import-safe admission. Token values live only in the lease closure. */
import { resolve } from 'node:path'
import { CODEX_LOGIN_TARGET, createCodexAdmission } from '../ci-live/lib/codex-auth.ts'
import * as parser from '../src/codex-config-keys.ts'
import { countKnownSecrets, countTokenShaped } from '../ci-live/lib/redact.ts'

export { CODEX_LOGIN_RECOVERY, CODEX_LOGIN_TARGET, CODEX_LOGIN_LOCK_WAIT_MS, CODEX_EXTRA_MEMORY_BYTES,
  CODEX_LOGIN_CONTAINER_LABEL, codexLoginContainerListArgs, assertNoCodexLoginContainers, CODEX_LOGIN_SCRIPTS, isCodexScript,
  readCodexLogin, refuseLoginInBuildInputs, type LoginIdentity, type LoginRead, type CodexLock, type CodexLoginDeps, type CodexLoginLease } from '../ci-live/lib/codex-auth.ts'
export { codexLoginPids, serveCodexLogin, type CodexBridgeFailureSite, type LoginBridge } from '../ci-live/lib/codex-login-bridge.ts'
export { CODEX_HOST_CONFIG_KEYS_ENV, decodeCodexHostConfigKeys } from '../src/codex-config-keys.ts'
export { readStrictNames, UNSAFE_ENTRY_REASON, packDirectory, packedTarballName, withPackedTarball } from '../ci-live/lib/strict-names.ts'
export const CODEX_VERSION = '0.179.0'

export const { realCodexLoginDeps, acquireCodexLogin, codexModelFromConfig } = createCodexAdmission(
  resolve(import.meta.dir, '..'), parser, (text, values) => !!(countTokenShaped(text) || countKnownSecrets(text, values)),
)

export function assertCodexMounts(mounts: readonly { source: string; target: string; readOnly: boolean }[], source: string): void {
  if (mounts.length !== 1 || mounts[0]?.source !== source || mounts[0]?.target !== CODEX_LOGIN_TARGET || mounts[0]?.readOnly !== false) {
    throw new Error('Codex container must have exactly one read-write login file mount')
  }
}
