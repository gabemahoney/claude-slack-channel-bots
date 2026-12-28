/** Formation checks public pins only; actual base proof stays in canonical C/Unit. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseAdPins, checkLatestAd, fetchReleasedAd, type AdLatestDeps, type AdPinSources } from '../../scripts/lib/ad-latest.ts'

export const PUBLIC_CODES = [
  'PINS_UNREADABLE', 'PINS_INVALID', 'PACKAGE_PIN_MISMATCH', 'LOCK_PIN_MISMATCH',
  'HTTP_FAILED', 'HTTP_STATUS', 'HTTP_TIMEOUT', 'HTTP_BODY_TOO_LARGE', 'METADATA_INVALID',
  'RUNTIME_NOT_PUBLISHED', 'CLIENT_NOT_PUBLISHED', 'COMMIT_MISMATCH', 'RELEASE_DIGEST_MISMATCH',
  'INSTALLER_DIGEST_MISMATCH', 'CLIENT_INTEGRITY_MISMATCH', 'CLIENT_DIGEST_MISMATCH',
  'GITHUB_CREDENTIAL_MISSING', 'GITHUB_CREDENTIAL_INVALID', 'GITHUB_CREDENTIAL_REJECTED',
  'PUBLIC_CHECK_INTERNAL',
] as const
export type PublicCode = typeof PUBLIC_CODES[number]
export type PublicResult = { exit: 0; stderr: '' } | { exit: 1; stderr: string }
function refused(code: string): PublicResult {
  const safe = PUBLIC_CODES.find(value => value === code) ?? 'PUBLIC_CHECK_INTERNAL'
  return { exit: 1, stderr: `AD_PUBLIC_CHECK: ${safe}\n` }
}
export async function publicCheck(readSources: () => AdPinSources, deps: AdLatestDeps): Promise<PublicResult> {
  let sources: AdPinSources
  try { sources = readSources() } catch { return refused('PINS_UNREADABLE') }
  try {
    const pins = parseAdPins(sources)
    if (!pins.ok) return refused(pins.error.code)
    const result = await checkLatestAd(pins.value, deps)
    return result.ok ? { exit: 0, stderr: '' } : refused(result.error.code)
  } catch { return refused('PUBLIC_CHECK_INTERNAL') }
}
if (import.meta.main) {
  const root = join(import.meta.dir, '../..')
  const result = await publicCheck(() => ({
    dockerfile: readFileSync(join(root, 'docker/Dockerfile.test.base'), 'utf8'),
    packageJson: readFileSync(join(root, 'package.json'), 'utf8'),
    lockfile: readFileSync(join(root, 'bun.lock'), 'utf8'),
  }), { fetchAd: fetchReleasedAd, clock: {
    now: Date.now, setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  } })
  process.stderr.write(result.stderr)
  process.exitCode = result.exit
}
