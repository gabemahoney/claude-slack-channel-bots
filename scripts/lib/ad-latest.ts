/** Pinned agent-director release provenance. Importing this module performs no I/O. */
import { createHash } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'

export interface AdPins {
  readonly version: string; readonly commit: string
  readonly binarySha256: string; readonly adminSha256: string; readonly installerSha256: string
  readonly clientVersion: string; readonly clientTarballSha256: string; readonly clientIntegrity: string
}
export interface AdPinSources { readonly dockerfile: string; readonly packageJson: string; readonly lockfile: string }
export type AdCheckCode = 'PINS_UNREADABLE' | 'PINS_INVALID' | 'PACKAGE_PIN_MISMATCH' | 'LOCK_PIN_MISMATCH'
  | 'HTTP_FAILED' | 'HTTP_STATUS' | 'HTTP_TIMEOUT' | 'HTTP_BODY_TOO_LARGE' | 'METADATA_INVALID'
  | 'RUNTIME_NOT_PUBLISHED' | 'CLIENT_NOT_PUBLISHED' | 'COMMIT_MISMATCH' | 'RELEASE_DIGEST_MISMATCH'
  | 'INSTALLER_DIGEST_MISMATCH' | 'CLIENT_INTEGRITY_MISMATCH' | 'CLIENT_DIGEST_MISMATCH'
  | 'BASE_RECORD_READ_FAILED' | 'BASE_RECORD_INVALID' | 'BASE_RECORD_MISMATCH'
  | 'GITHUB_CREDENTIAL_MISSING' | 'GITHUB_CREDENTIAL_INVALID' | 'GITHUB_CREDENTIAL_REJECTED'
export type AdCheckSource = 'pins' | 'github-release' | 'github-tag' | 'installer' | 'npm-metadata' | 'npm-tarball' | 'base'
export interface AdCheckError {
  readonly code: AdCheckCode; readonly source: AdCheckSource; readonly field?: string
  readonly expected?: string; readonly actual?: string; readonly status?: number
  readonly access?: 'signed-in'
  readonly baseRead?: AdBaseReadDiagnostic
}
export const AD_BASE_READ_OPERATIONS = ['dockerfile-read', 'base-image-name', 'image-inspect', 'record-read', 'record-cleanup'] as const
export type AdBaseReadOperation = typeof AD_BASE_READ_OPERATIONS[number]
export const AD_BASE_READ_REASONS = ['failed', 'docker-unreachable', 'image-absent'] as const
export type AdBaseReadReason = typeof AD_BASE_READ_REASONS[number]
export interface AdBaseReadDiagnostic {
  readonly image: string; readonly operation: AdBaseReadOperation; readonly reason: AdBaseReadReason
  readonly cause: string; readonly exitCode?: number
}
export interface AdBaseReadErrorInput {
  readonly image: string; readonly operation: AdBaseReadOperation; readonly cause: unknown
  readonly reason?: AdBaseReadReason; readonly exitCode?: number
}
export type AdCheckResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AdCheckError }
export interface AdLatestClock {
  now(): number; setTimeout(callback: () => void, delayMs: number): unknown; clearTimeout(handle: unknown): void
}
export interface AdHttpOptions { readonly signal: AbortSignal; readonly maxBytes: number; readonly githubCredential?: string }
export interface AdHttpResponse { readonly status: number; readonly body: Uint8Array }
export type AdFetch = (url: string, options: AdHttpOptions) => Promise<AdHttpResponse>
export type AdCredentialProvider = (remainingMs: number) => Promise<string | null>
export interface AdLatestDeps {
  readonly fetchAd: AdFetch; readonly clock: AdLatestClock
  readonly getGitHubCredential?: AdCredentialProvider
}
export interface LatestAdEvidence {
  readonly runtimeVersion: string; readonly runtimeCommit: string; readonly clientVersion: string
  readonly binarySha256: string; readonly adminSha256: string; readonly installerSha256: string
  readonly clientTarballSha256: string; readonly clientIntegrity: string
}
export interface AdBaseReleaseRecord {
  readonly version: string; readonly commit: string; readonly binary_sha256: string; readonly admin_sha256: string
  readonly installer_sha256: string; readonly client_version: string; readonly client_tarball: string; readonly client_tarball_sha256: string
}
export type AdBaseRecordRead =
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: AdCheckError }

export const AD_HTTP_TIMEOUT_MS = 15_000
export const AD_LATEST_DEADLINE_MS = 120_000
export const AD_METADATA_MAX_BYTES = 1_048_576
export const AD_INSTALLER_MAX_BYTES = 1_048_576
export const AD_CLIENT_MAX_BYTES = 8_388_608
export const AD_BASE_RECORD_MAX_BYTES = 16_384
/** Shared with the CI runner's credential validation and output scans. */
export const SECRET_MIN_LENGTH = 8
const API = 'https://api.github.com/repos/gabemahoney/agent-director'
export const adGitHubReleaseUrl = (version: string) => `${API}/releases/tags/v${version}`
export const adNpmVersionUrl = (version: string) => `https://registry.npmjs.org/agent-director/${version}`
export const AD_BASE_RECORD_PATH = '/opt/agent-director/client/release.json'
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.(0|[1-9]\d*))?$/
// Base-record filenames follow the same strict version grammar as the pins.
const CLIENT_TARBALL = new RegExp(`^/opt/agent-director/client/agent-director-${VERSION.source.slice(1, -1)}\\.tgz$`)
const COMMIT = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/
const hash = (algorithm: string, bytes: Uint8Array) => createHash(algorithm).update(bytes).digest('hex')
const integrity = (bytes: Uint8Array) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`
const object = (v: unknown): Record<string, any> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : undefined
function fail<T>(code: AdCheckCode, source: AdCheckSource, field?: string, expected?: string, actual?: string): AdCheckResult<T> {
  return { ok: false, error: { code, source, ...(field === undefined ? {} : { field }), ...(expected === undefined ? {} : { expected }), ...(actual === undefined ? {} : { actual }) } }
}

export function parseAdPins(sources: AdPinSources): AdCheckResult<AdPins> {
  const fields = { AD_VERSION: VERSION, AD_COMMIT: COMMIT, AD_SHA256: SHA256, AD_ADMIN_SHA256: SHA256,
    AD_INSTALL_SH_SHA256: SHA256, AD_CLIENT_VERSION: VERSION, AD_CLIENT_TGZ_SHA256: SHA256 }
  const args: Record<string, string> = {}
  for (const [field, pattern] of Object.entries(fields)) {
    const lines = sources.dockerfile.split('\n').filter(line => new RegExp(`^\\s*ARG\\s+${field}(?:=|\\s|$)`, 'i').test(line))
    const value = lines.length === 1 ? new RegExp(`^ARG ${field}=([^\\s]+)$`).exec(lines[0]!)?.[1] : undefined
    if (value === undefined || !pattern.test(value)) return fail('PINS_INVALID', 'pins', field)
    args[field] = value
  }
  try {
    const pkg = object(JSON.parse(sources.packageJson))
    const lock = object(Bun.JSONC.parse(sources.lockfile))
    if (!pkg || !lock) return fail('PINS_INVALID', 'pins')
    if (pkg.dependencies?.['agent-director'] !== args.AD_CLIENT_VERSION) return fail('PACKAGE_PIN_MISMATCH', 'pins')
    const entry = lock.packages?.['agent-director']
    if (lock.workspaces?.['']?.dependencies?.['agent-director'] !== args.AD_CLIENT_VERSION || !Array.isArray(entry) ||
      entry[0] !== `agent-director@${args.AD_CLIENT_VERSION}` || typeof entry[3] !== 'string' || !INTEGRITY.test(entry[3])) return fail('LOCK_PIN_MISMATCH', 'pins')
    return { ok: true, value: { version: args.AD_VERSION!, commit: args.AD_COMMIT!, binarySha256: args.AD_SHA256!,
      adminSha256: args.AD_ADMIN_SHA256!, installerSha256: args.AD_INSTALL_SH_SHA256!, clientVersion: args.AD_CLIENT_VERSION!,
      clientTarballSha256: args.AD_CLIENT_TGZ_SHA256!, clientIntegrity: entry[3] } }
  } catch { return fail('PINS_INVALID', 'pins') }
}

/** One deadline also bounds transports which ignore AbortSignal. */
async function request(url: string, source: AdCheckSource, maxBytes: number, deadline: number, deps: AdLatestDeps, githubCredential?: string): Promise<AdCheckResult<Uint8Array>> {
  const controller = new AbortController()
  const requestDeadline = Math.min(deps.clock.now() + AD_HTTP_TIMEOUT_MS, deadline)
  const wait = requestDeadline - deps.clock.now()
  if (wait <= 0) return fail('HTTP_TIMEOUT', source)
  let timer: unknown
  const timeout = new Promise<AdCheckResult<Uint8Array>>(resolve => {
    timer = deps.clock.setTimeout(() => { controller.abort(); resolve(fail('HTTP_TIMEOUT', source)) }, wait)
  })
  const work = Promise.resolve().then(() => {
    if (controller.signal.aborted || deps.clock.now() >= requestDeadline) return undefined
    return deps.fetchAd(url, { signal: controller.signal, maxBytes, ...(githubCredential === undefined ? {} : { githubCredential }) })
  }).then((r): AdCheckResult<Uint8Array> => {
    if (!r || controller.signal.aborted || deps.clock.now() >= requestDeadline) return fail('HTTP_TIMEOUT', source)
    if (r.status < 200 || r.status >= 300) return { ok: false, error: {
      code: githubCredential !== undefined && r.status === 401 ? 'GITHUB_CREDENTIAL_REJECTED' : 'HTTP_STATUS', source, status: r.status,
    } }
    if (r.body.byteLength > maxBytes) return fail('HTTP_BODY_TOO_LARGE', source)
    return { ok: true, value: r.body }
  }, () => fail<Uint8Array>(controller.signal.aborted || deps.clock.now() >= requestDeadline ? 'HTTP_TIMEOUT' : 'HTTP_FAILED', source))
  try { return await Promise.race([work, timeout]) } finally { deps.clock.clearTimeout(timer) }
}

/** Late or failed lookup results never escape the check's original deadline. */
async function lookupCredential(deadline: number, deps: AdLatestDeps): Promise<string | null> {
  const remainingMs = deadline - deps.clock.now()
  if (remainingMs <= 0 || !deps.getGitHubCredential) return null
  let timer: unknown
  const timeout = new Promise<null>(resolve => { timer = deps.clock.setTimeout(() => resolve(null), remainingMs) })
  const work = Promise.resolve().then(() => {
    const remaining = deadline - deps.clock.now()
    return remaining > 0 ? deps.getGitHubCredential!(remaining) : null
  }).then(value => deps.clock.now() < deadline ? value : null, () => null)
  try { return await Promise.race([work, timeout]) } finally { deps.clock.clearTimeout(timer) }
}

function usableCredential(value: unknown): value is string {
  return typeof value === 'string' && value.length >= SECRET_MIN_LENGTH && !/[^\x21-\x7e]/.test(value)
}

function json(bytes: Uint8Array): Record<string, any> | undefined {
  try { return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))) } catch { return undefined }
}
class CheckFailure { constructor(readonly error: AdCheckError) {} }

/** Verify the pinned agent-director release, including published pre-releases. */
export async function checkLatestAd(pins: AdPins, deps: AdLatestDeps): Promise<AdCheckResult<LatestAdEvidence>> {
  const deadline = deps.clock.now() + AD_LATEST_DEADLINE_MS
  let githubCredential: string | undefined
  const refuse = (code: AdCheckCode, source: AdCheckSource, field?: string): never => { throw new CheckFailure({ code, source, ...(field ? { field } : {}) }) }
  const bytes = async (url: string, source: AdCheckSource, max = AD_METADATA_MAX_BYTES): Promise<Uint8Array> => {
    const github = source === 'github-release' || source === 'github-tag' || source === 'installer'
    let result = await request(url, source, max, deadline, deps, github ? githubCredential : undefined)
    if (github && githubCredential === undefined && !result.ok && result.error.code === 'HTTP_STATUS' &&
      (result.error.status === 403 || result.error.status === 429)) {
      const credential = await lookupCredential(deadline, deps)
      if (credential === null || credential === undefined || credential === '' || deps.clock.now() >= deadline) throw new CheckFailure({
        code: 'GITHUB_CREDENTIAL_MISSING', source, status: result.error.status,
      })
      if (!usableCredential(credential)) throw new CheckFailure({ code: 'GITHUB_CREDENTIAL_INVALID', source, status: result.error.status })
      githubCredential = credential
      result = await request(url, source, max, deadline, deps, githubCredential)
    }
    if (!result.ok) {
      const code = result.error.code === 'HTTP_STATUS' && result.error.status === 404
        ? source === 'github-release' ? 'RUNTIME_NOT_PUBLISHED' : source === 'npm-metadata' ? 'CLIENT_NOT_PUBLISHED' : result.error.code
        : result.error.code
      throw new CheckFailure({ ...result.error, code })
    }
    return result.value
  }
  const metadata = async (url: string, source: AdCheckSource): Promise<Record<string, any>> => {
    const value = json(await bytes(url, source))
    return value ?? refuse('METADATA_INVALID', source)
  }
  try {
    const release = await metadata(adGitHubReleaseUrl(pins.version), 'github-release')
    if (release.draft !== false || typeof release.prerelease !== 'boolean' || typeof release.tag_name !== 'string' || !VERSION.test(release.tag_name.slice(1)) || release.tag_name[0] !== 'v') refuse('METADATA_INVALID', 'github-release')
    if (release.tag_name !== `v${pins.version}`) refuse('METADATA_INVALID', 'github-release', 'tag_name')
    const npm = await metadata(adNpmVersionUrl(pins.clientVersion), 'npm-metadata')
    if (npm.name !== 'agent-director' || typeof npm.version !== 'string' || !VERSION.test(npm.version)) refuse('METADATA_INVALID', 'npm-metadata')
    if (npm.version !== pins.clientVersion) refuse('METADATA_INVALID', 'npm-metadata', 'version')
    const tarballUrl = `https://registry.npmjs.org/agent-director/-/agent-director-${pins.clientVersion}.tgz`
    if (npm.dist?.tarball !== tarballUrl || typeof npm.dist.integrity !== 'string' || !INTEGRITY.test(npm.dist.integrity) ||
      typeof npm.dist.shasum !== 'string' || !COMMIT.test(npm.dist.shasum)) refuse('METADATA_INVALID', 'npm-metadata')
    let ref = (await metadata(`${API}/git/ref/tags/${release.tag_name}`, 'github-tag')).object
    const seen = new Set<string>()
    for (let count = 0; ref?.type === 'tag'; count++) {
      if (count >= 8 || typeof ref.sha !== 'string' || !COMMIT.test(ref.sha) || seen.has(ref.sha)) refuse('METADATA_INVALID', 'github-tag')
      seen.add(ref.sha)
      ref = (await metadata(`${API}/git/tags/${ref.sha}`, 'github-tag')).object
    }
    if (ref?.type !== 'commit' || typeof ref.sha !== 'string' || !COMMIT.test(ref.sha)) refuse('METADATA_INVALID', 'github-tag')
    if (ref.sha !== pins.commit) refuse('COMMIT_MISMATCH', 'github-tag')
    for (const [name, field] of [['agent-director-linux-amd64', 'binarySha256'], ['agent-director-admin-linux-amd64', 'adminSha256']] as const) {
      const assets = Array.isArray(release.assets) ? release.assets.filter((a: any) => a?.name === name) : []
      const digest = assets.length === 1 ? assets[0]?.digest : undefined
      if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) refuse('METADATA_INVALID', 'github-release', field)
      if (digest.slice(7) !== pins[field]) refuse('RELEASE_DIGEST_MISMATCH', 'github-release', field)
    }
    const installer = await bytes(`https://raw.githubusercontent.com/gabemahoney/agent-director/${pins.commit}/skills/install-agent-director/install.sh`, 'installer', AD_INSTALLER_MAX_BYTES)
    if (hash('sha256', installer) !== pins.installerSha256) refuse('INSTALLER_DIGEST_MISMATCH', 'installer')
    const tarball = await bytes(tarballUrl, 'npm-tarball', AD_CLIENT_MAX_BYTES)
    for (const [field, actual, expected] of [['integrity', integrity(tarball), npm.dist.integrity], ['lockIntegrity', integrity(tarball), pins.clientIntegrity], ['shasum', hash('sha1', tarball), npm.dist.shasum]]) {
      if (actual !== expected) refuse('CLIENT_INTEGRITY_MISMATCH', 'npm-tarball', field)
    }
    if (hash('sha256', tarball) !== pins.clientTarballSha256) refuse('CLIENT_DIGEST_MISMATCH', 'npm-tarball')
    return { ok: true, value: { runtimeVersion: pins.version, runtimeCommit: pins.commit, clientVersion: pins.clientVersion,
      binarySha256: pins.binarySha256, adminSha256: pins.adminSha256, installerSha256: pins.installerSha256,
      clientTarballSha256: pins.clientTarballSha256, clientIntegrity: pins.clientIntegrity } }
  } catch (error) { return { ok: false, error: {
    ...(error instanceof CheckFailure ? error.error : { code: 'METADATA_INVALID' as const, source: 'github-release' as const }),
    ...(githubCredential === undefined ? {} : { access: 'signed-in' as const }),
  } } }
}

export function compareBaseAdRecord(pins: AdPins, bytes: Uint8Array): AdCheckResult<AdBaseReleaseRecord> {
  const record = bytes.length <= AD_BASE_RECORD_MAX_BYTES ? json(bytes) : undefined
  if (!record) return fail('BASE_RECORD_INVALID', 'base')
  const expected: AdBaseReleaseRecord = { version: pins.version, commit: pins.commit, binary_sha256: pins.binarySha256,
    admin_sha256: pins.adminSha256, installer_sha256: pins.installerSha256, client_version: pins.clientVersion,
    client_tarball: `/opt/agent-director/client/agent-director-${pins.clientVersion}.tgz`, client_tarball_sha256: pins.clientTarballSha256 }
  for (const field of Object.keys(expected) as (keyof AdBaseReleaseRecord)[]) {
    const pattern = field === 'version' || field === 'client_version' ? VERSION : field === 'commit' ? COMMIT :
      field === 'client_tarball' ? CLIENT_TARBALL : SHA256
    if (typeof record[field] !== 'string' || !pattern.test(record[field])) return fail('BASE_RECORD_INVALID', 'base', field)
  }
  for (const field of Object.keys(expected) as (keyof AdBaseReleaseRecord)[]) {
    if (record[field] !== expected[field]) return fail('BASE_RECORD_MISMATCH', 'base', field, expected[field], record[field])
  }
  return { ok: true, value: expected }
}

export const AD_BASE_READ_CAUSE_MAX_CHARS = 512
export const AD_BASE_READ_CAUSE_TRUNCATION_MARKER = ' [truncated]'
export const AD_BASE_READ_UNRESOLVED_IMAGE = 'cscb-ci-base:vN (unresolved)'

/** Only base-read callers supply external text; lookup exceptions never enter here. */
function baseReadCauseText(cause: unknown): string {
  try {
    const text = cause instanceof Error ? cause.message : String(cause)
    return stripVTControlCharacters(text).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/gu, ' ').trim() || 'no error detail available'
  } catch { return 'no error detail available' }
}
export function sanitizeAdBaseReadCause(cause: unknown): string {
  const chars = Array.from(baseReadCauseText(cause))
  return chars.length <= AD_BASE_READ_CAUSE_MAX_CHARS ? chars.join('')
    : chars.slice(0, AD_BASE_READ_CAUSE_MAX_CHARS - AD_BASE_READ_CAUSE_TRUNCATION_MARKER.length).join('') + AD_BASE_READ_CAUSE_TRUNCATION_MARKER
}
function baseReadImage(image: string): string {
  return /^(?:cscb-ci-base:v[0-9]+|sha256:[0-9a-f]{64})$/.test(image) ? image : AD_BASE_READ_UNRESOLVED_IMAGE
}
export function createAdBaseReadError(input: AdBaseReadErrorInput): AdCheckError {
  const text = baseReadCauseText(input.cause)
  const docker = ['image-inspect', 'record-read', 'record-cleanup'].includes(input.operation)
  const unreachable = /cannot connect to the docker daemon|is the docker daemon running\?/i.test(text)
    || /ECONNREFUSED|connection refused/i.test(text) && /docker|docker\.sock/i.test(text)
  return { code: 'BASE_RECORD_READ_FAILED', source: 'base', baseRead: {
    image: baseReadImage(input.image), operation: input.operation,
    reason: input.reason ?? (docker && unreachable ? 'docker-unreachable' : 'failed'),
    cause: sanitizeAdBaseReadCause(text),
    ...(Number.isInteger(input.exitCode) ? { exitCode: input.exitCode } : {}),
  } }
}
const BASE_READ_OPERATION_LABELS: Record<AdBaseReadOperation, string> = {
  'dockerfile-read': 'read docker/Dockerfile.test',
  'base-image-name': 'resolve base image from docker/Dockerfile.test',
  'image-inspect': 'docker image inspect',
  'record-read': `record read of ${AD_BASE_RECORD_PATH} via docker run`,
  'record-cleanup': `cleanup after record read of ${AD_BASE_RECORD_PATH} via docker rm --force`,
}
function baseReadDiagnostic(error: AdCheckError): AdBaseReadDiagnostic | undefined {
  return error.code === 'BASE_RECORD_READ_FAILED' && error.source === 'base' && error.access !== 'signed-in'
    && error.baseRead && Object.hasOwn(BASE_READ_OPERATION_LABELS, error.baseRead.operation) ? error.baseRead : undefined
}
export const AD_BASE_READ_DOCKER_UNREACHABLE_REASON = "Docker daemon unreachable (a sandboxed worker can't reach it); run prepare from an unsandboxed shell with Docker access and rerun the entire /ci/prepare path"
export const AD_BASE_READ_IMAGE_ABSENT_REASON = 'base image absent; build it with scripts/ci-base-build.sh, then rerun the entire /ci/prepare path'
export const AD_BASE_READ_DOCKERFILE_REASON = 'restore docker/Dockerfile.test with a FROM cscb-ci-base:vN line, then rerun the entire /ci/prepare path'
export const AD_BASE_READ_INSPECT_REASON = 'restore Docker access, verify the pinned base image, and rerun the entire /ci/prepare path'
export const AD_BASE_READ_RECORD_REASON = 'restore the pinned base record, rebuild the base when appropriate, and rerun the entire /ci/prepare path'
export const AD_BASE_READ_CLEANUP_REASON = 'restore Docker access and remove the temporary record-read container if needed, then rerun the entire /ci/prepare path'
export function adBaseReadFailureReason(error: AdCheckError): string | undefined {
  const read = baseReadDiagnostic(error)
  if (!read) return undefined
  if (read.reason === 'docker-unreachable') return AD_BASE_READ_DOCKER_UNREACHABLE_REASON
  if (read.reason === 'image-absent') return AD_BASE_READ_IMAGE_ABSENT_REASON
  switch (read.operation) {
    case 'dockerfile-read': case 'base-image-name': return AD_BASE_READ_DOCKERFILE_REASON
    case 'image-inspect': return AD_BASE_READ_INSPECT_REASON
    case 'record-read': return AD_BASE_READ_RECORD_REASON
    case 'record-cleanup': return AD_BASE_READ_CLEANUP_REASON
  }
}

/** Print trusted labels, validated comparisons and bounded base-only causes. */
export function formatAdCheckError(error: AdCheckError): string {
  const parts: string[] = [error.code, error.source]
  if (error.field && /^[A-Za-z0-9_]+$/.test(error.field)) parts.push(error.field)
  if (error.status !== undefined && Number.isInteger(error.status)) parts.push(`HTTP ${error.status}`)
  if (error.access === 'signed-in') parts.push('signed-in')
  for (const field of ['expected', 'actual'] as const) {
    const v = error[field]
    if (v && (VERSION.test(v) || COMMIT.test(v) || SHA256.test(v) || INTEGRITY.test(v))) parts.push(`${field}=${v}`)
  }
  const read = baseReadDiagnostic(error)
  if (read) {
    parts.push(`image=${baseReadImage(read.image)}`, BASE_READ_OPERATION_LABELS[read.operation])
    if (Number.isInteger(read.exitCode)) parts.push(`exit ${read.exitCode}`)
    parts.push(sanitizeAdBaseReadCause(read.cause))
  }
  return parts.join(': ')
}

export const AD_GITHUB_CREDENTIAL_MISSING_REASON = 'the pinned agent-director release could not be confirmed: GitHub refused anonymous access and no gh sign-in was found; sign gh in to GitHub as described in docker/README.md and check gh auth status, or retry after the anonymous allowance resets'
export const AD_GITHUB_CREDENTIAL_INVALID_REASON = 'the pinned agent-director release could not be confirmed: the gh sign-in gave an unusable credential; sign gh in to GitHub again'
export const AD_GITHUB_CREDENTIAL_REJECTED_REASON = 'the pinned agent-director release could not be confirmed: GitHub refused the gh sign-in; sign gh in to GitHub again and check gh auth status'

/** Shared cause and recovery text; no external values enter these instructions. */
export function adCredentialFailureReason(code: AdCheckCode): string | undefined {
  switch (code) {
    case 'GITHUB_CREDENTIAL_MISSING': return AD_GITHUB_CREDENTIAL_MISSING_REASON
    case 'GITHUB_CREDENTIAL_INVALID': return AD_GITHUB_CREDENTIAL_INVALID_REASON
    case 'GITHUB_CREDENTIAL_REJECTED': return AD_GITHUB_CREDENTIAL_REJECTED_REASON
    default: return undefined
  }
}

/** Bounded HTTP binding; only GitHub receives an injected credential. No environment lookup. */
export const fetchReleasedAd: AdFetch = async (url, options) => {
  const target = new URL(url)
  if (target.username || target.password || !['https://api.github.com', 'https://raw.githubusercontent.com', 'https://registry.npmjs.org'].includes(target.origin)) throw new Error('Unsupported release origin')
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'cscb-ad-release-check', 'Cache-Control': 'no-cache' }
  if (options.githubCredential !== undefined) {
    if (!['https://api.github.com', 'https://raw.githubusercontent.com'].includes(target.origin) || !usableCredential(options.githubCredential)) throw new Error('Unsupported release credential')
    headers.Authorization = `token ${options.githubCredential}`
  }
  const response = await fetch(url, { signal: options.signal, redirect: 'error', headers })
  const reader = response.body?.getReader(), chunks: Uint8Array[] = []
  let size = 0
  if (reader) try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > options.maxBytes) { await reader.cancel(); return { status: response.status, body: new Uint8Array(options.maxBytes + 1) } }
      chunks.push(part.value)
    }
  } finally { reader.releaseLock() }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length }
  return { status: response.status, body }
}
