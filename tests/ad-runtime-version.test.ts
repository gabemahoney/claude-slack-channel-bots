/** check_ad_runtime's release-record version form, run from the real
 * tests/integration/lib/scenario.sh against an inert executable. An ordinary
 * record (no candidate overlay) takes the published rc pin form that
 * docker/ad-client-check.sh accepts at image build, and nothing wider.
 */
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { SYNTHETIC_AD_RC_VERSION } from './test-helpers/agent-director-versions.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

// Every spelling derives from the pin, so the next pin move needs no edit here.
const PLAIN_CORE = CI_AD_RUNTIME_VERSION.replace(/-.*$/, '')

const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
const check = scenario.match(/^check_ad_runtime\(\) \{\n[\s\S]*?^\}/m)?.[0]
const clientCheck = readFileSync(join(import.meta.dir, '../docker/ad-client-check.sh'), 'utf8')

// Exit 91 is fail() (malformed record); 0 is an accepted runtime.
function runCheck(version: string, overlay: boolean | undefined): { status: number | null; stderr: string } {
  const root = mkdtempSync(join(process.env.HOME!, 'ad-runtime-version-'))
  try {
    const binary = join(root, 'inert-ad'), record = join(root, 'release.json')
    const bytes = '#!/bin/bash\nprintf \'%s\\n\' \'' + JSON.stringify({ version, commit: 'a'.repeat(40) }) + '\'\n'
    writeFileSync(binary, bytes, { mode: 0o755 })
    writeFileSync(record, JSON.stringify({ version, commit: 'a'.repeat(40),
      binary_sha256: createHash('sha256').update(bytes).digest('hex'),
      ...(overlay === undefined ? {} : { candidate_overlay: overlay }) }))
    const shell = 'set -euo pipefail\nrequire_ci_image() { :; }\nrequire_scenario_home() { :; }\n' +
      'fail() { printf "%s\\n" "$1" >&2; exit 91; }\n' + check + '\nSCENARIO_ROOT="$3"\ncheck_ad_runtime "$1" "$2" control\n'
    const result = spawnSync('/bin/bash', ['-c', shell, 'control', binary, record, root], { encoding: 'utf8', timeout: 5_000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'sha256sum'] }) })
    expect(result.error).toBeUndefined()
    return { status: result.status, stderr: result.stderr }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('check_ad_runtime is present in scenario.sh', () => {
  expect(check).toBeDefined()
})

test.each([
  [CI_AD_RUNTIME_VERSION], [PLAIN_CORE], [`${PLAIN_CORE}-rc.0`], [SYNTHETIC_AD_RC_VERSION],
])('a record without an overlay accepts the exact release or published rc pin %s', version => {
  const result = runCheck(version, undefined)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
})

test.each([
  [`${PLAIN_CORE}-beta.1`], [`${CI_AD_RUNTIME_VERSION}+build.1`], [`${PLAIN_CORE}-rc.02`], [`${PLAIN_CORE}-rc`], [`${CI_AD_RUNTIME_VERSION}.1`],
  [`${PLAIN_CORE}-alpha`], [`0${PLAIN_CORE}`], [`${PLAIN_CORE}-RC.2`], [PLAIN_CORE.split('.').slice(0, 2).join('.')],
])('a record without an overlay refuses the non-pin version %s', version => {
  for (const overlay of [undefined, false]) {
    const result = runCheck(version, overlay)
    expect(result.status).toBe(91)
    expect(result.stderr).toContain('runtime record has malformed identity fields')
  }
})

test('the candidate overlay still widens to any prerelease or build suffix', () => {
  expect(runCheck(`${PLAIN_CORE}-beta.1+build.7`, true).status).toBe(0)
})

test('the runtime check uses the image-build check\'s pinned version pattern', () => {
  const pinned = clientCheck.match(/^VERSION_RE='([^']+)'$/m)?.[1]
  expect(pinned).toBeDefined()
  expect(check).toContain(`local version_re='${pinned}'`)
})
