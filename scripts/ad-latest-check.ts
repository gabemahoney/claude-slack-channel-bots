import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseAdPins, checkLatestAd, compareBaseAdRecord, formatAdCheckError, adCredentialFailureReason, createAdBaseReadError, adBaseReadFailureReason, AD_BASE_READ_UNRESOLVED_IMAGE, type AdCredentialProvider, type AdFetch, type AdLatestClock, type AdCheckError, type AdBaseRecordRead } from './lib/ad-latest.ts'
import { lookUpBaseBuildToken, inspectImage, childEnvironment, type SpawnFn, type ChildEnvironmentSource } from './ci-run.ts'
export type { AdBaseRecordRead } from './lib/ad-latest.ts'
export interface AdLatestCliDeps {
  readonly worktreeRoot: string
  readonly fetchAd: AdFetch
  readonly clock: AdLatestClock
  /** Tests may supply a provider directly or exercise the host lookup with spawn/env. */
  readonly getGitHubCredential?: AdCredentialProvider
  readonly spawn?: SpawnFn
  readonly env?: ChildEnvironmentSource
  readText(path: string): string
  readBaseRecord(image: string): Promise<AdBaseRecordRead>
  writeStdout(text: string): void
  writeStderr(text: string): void
}
export const AD_LATEST_CHECK_EXIT = 16
export const AD_LATEST_CHECK_SR = 'SR-2.8 (pinned agent-director release)'
export function adLatestFailureLine(error: AdCheckError): string {
  const recovery = adBaseReadFailureReason(error) ?? adCredentialFailureReason(error.code) ?? 'update and commit pins or restore lookup access, rebuild the base when appropriate, and rerun the entire /ci/prepare path'
  return `${AD_LATEST_CHECK_SR}: ${formatAdCheckError(error)}; ${recovery}`
}
export interface PrepareAdBaseRecordDeps {
  readonly spawn: SpawnFn
  readonly env: ChildEnvironmentSource
  readonly worktreeRoot: string
  readonly readAdBaseRecord: (imageId: string) => Promise<AdBaseRecordRead>
}
/** The main adapter's real inspect/read path, also driven by injected children in tests. */
export async function readPrepareAdBaseRecord(image: string, deps: PrepareAdBaseRecordDeps): Promise<AdBaseRecordRead> {
  let found
  try { found = await inspectImage({ spawn: deps.spawn, env: childEnvironment(deps.env), cwd: deps.worktreeRoot }, image) }
  catch (cause) { return { ok: false, error: createAdBaseReadError({ image, operation: 'image-inspect', cause }) } }
  if (!found.ok) return { ok: false, error: createAdBaseReadError({ image, operation: 'image-inspect', cause: found.error, exitCode: found.exitCode ?? undefined }) }
  if (!found.value) return { ok: false, error: createAdBaseReadError({ image, operation: 'image-inspect', reason: 'image-absent', cause: 'docker image inspect returned no image' }) }
  try {
    const read = await deps.readAdBaseRecord(found.value.id)
    if (read.ok || read.error.code !== 'BASE_RECORD_READ_FAILED' || read.error.source !== 'base' || read.error.access === 'signed-in') return read
    return { ok: false, error: createAdBaseReadError({ operation: 'record-read', cause: 'base record reader returned no failure detail', ...read.error.baseRead, image }) }
  } catch (cause) { return { ok: false, error: createAdBaseReadError({ image, operation: 'record-read', cause }) } }
}
export async function runAdLatestCheck(deps: AdLatestCliDeps): Promise<0 | 16> {
  const fail = (error: AdCheckError): 16 => { deps.writeStderr(adLatestFailureLine(error) + '\n'); return AD_LATEST_CHECK_EXIT }
  let sources
  try { sources = { dockerfile: deps.readText(join(deps.worktreeRoot, 'docker/Dockerfile.test.base')), packageJson: deps.readText(join(deps.worktreeRoot, 'package.json')), lockfile: deps.readText(join(deps.worktreeRoot, 'bun.lock')) } }
  catch { return fail({ code: 'PINS_UNREADABLE', source: 'pins' }) }
  const pins = parseAdPins(sources)
  if (!pins.ok) return fail(pins.error)
  const { spawn, env } = deps
  const getGitHubCredential = deps.getGitHubCredential ?? (spawn && env
    ? (remainingMs: number) => lookUpBaseBuildToken(spawn, env, deps.worktreeRoot, { timeoutMs: remainingMs, clock: deps.clock })
    : undefined)
  const latest = await checkLatestAd(pins.value, { fetchAd: deps.fetchAd, clock: deps.clock, getGitHubCredential })
  if (!latest.ok) return fail(latest.error)
  let dockerfile
  try { dockerfile = deps.readText(join(deps.worktreeRoot, 'docker/Dockerfile.test')) }
  catch (cause) { return fail(createAdBaseReadError({ image: AD_BASE_READ_UNRESOLVED_IMAGE, operation: 'dockerfile-read', cause })) }
  const image = /^FROM\s+(cscb-ci-base:v[0-9]+)\s*$/m.exec(dockerfile)?.[1]
  if (!image) return fail(createAdBaseReadError({ image: AD_BASE_READ_UNRESOLVED_IMAGE, operation: 'base-image-name', cause: 'no FROM cscb-ci-base:vN line in docker/Dockerfile.test' }))
  let read
  try { read = await deps.readBaseRecord(image) }
  catch (cause) { return fail(createAdBaseReadError({ image, operation: 'record-read', cause })) }
  if (!read.ok) return fail(read.error.code === 'BASE_RECORD_READ_FAILED' && read.error.source === 'base' && read.error.access !== 'signed-in'
    ? createAdBaseReadError({ operation: 'record-read', cause: 'base record reader returned no failure detail', ...read.error.baseRead, image }) : read.error)
  const compared = compareBaseAdRecord(pins.value, read.bytes)
  if (!compared.ok) return fail(compared.error)
  deps.writeStdout('Pinned agent-director release and base identity verified\n')
  return 0
}
if (import.meta.main) {
  const { createRealRunnerDeps } = await import('./ci-run.ts')
  const real = createRealRunnerDeps()
  process.exit(await runAdLatestCheck({ ...real,
    worktreeRoot: resolve(import.meta.dir, '..'),
    readText: path => readFileSync(path, 'utf8'),
    readBaseRecord: image => readPrepareAdBaseRecord(image, real),
    writeStdout: text => process.stdout.write(text),
  }))
}
