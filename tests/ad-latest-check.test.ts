/** The publish CLI adapter, invoked in process; no Docker, network or child. */
import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { AD_LATEST_CHECK_EXIT, AD_LATEST_CHECK_SR, adLatestFailureLine, runAdLatestCheck, type AdLatestCliDeps } from '../scripts/ad-latest-check.ts'
import { AD_BASE_RECORD_PATH, AD_LATEST_DEADLINE_MS, AD_GITHUB_CREDENTIAL_MISSING_REASON, AD_GITHUB_CREDENTIAL_INVALID_REASON, AD_GITHUB_CREDENTIAL_REJECTED_REASON, formatAdCheckError, type AdCheckError, type AdFetch } from '../scripts/lib/ad-latest.ts'
import { GH_AUTH_TOKEN_ARGV, GH_PERSONAL_CONFIG_SUBPATH, imageInspectArgs, DOCKER_NO_SUCH_IMAGE_TEXT, type SpawnFn } from '../scripts/ci-run.ts'
import * as prepareAdapter from '../scripts/ad-latest-check.ts'
import * as baseDiagnostics from '../scripts/lib/ad-latest.ts'
import type { AdBaseRecordRead } from '../scripts/lib/ad-latest.ts'
import { adBytes, adJson, makeAdLatestFixture, AD_FIXTURE_OTHER_VERSION } from './test-helpers/ad-latest.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { createSpawnRecorder, type SpawnRecorder } from './test-helpers/ci-run.ts'
import { assertNoLeak, fakeToken } from './test-helpers/credentials.ts'

const recorders: SpawnRecorder[] = []
afterEach(() => { for (const recorder of recorders.splice(0)) recorder.assertNoFailures() })

function rig() {
  const f = makeAdLatestFixture(), clock = createFakeClock()
  const root = '/fixture/worktree'
  const env = { HOME: '/fixture/home', LANG: 'C' }
  const recorder = createSpawnRecorder({ clock })
  recorders.push(recorder)
  recorder.answer(GH_AUTH_TOKEN_ARGV, { exitCode: 1 })
  const reads: string[] = [], baseReads: string[] = [], stdout: string[] = [], stderr: string[] = []
  const image = 'cscb-ci-base:v12'
  const files = new Map([
    [join(root, 'docker/Dockerfile.test.base'), f.sources.dockerfile],
    [join(root, 'package.json'), f.sources.packageJson], [join(root, 'bun.lock'), f.sources.lockfile],
    [join(root, 'docker/Dockerfile.test'), `FROM ${image}\n`],
  ])
  const deps: AdLatestCliDeps = {
    worktreeRoot: root, fetchAd: f.fetchAd, clock, spawn: recorder.spawn, env,
    readText(path: string) { reads.push(path); const text = files.get(path); if (text === undefined) throw new Error('untrusted read exception'); return text },
    async readBaseRecord(tag: string) { baseReads.push(tag); return { ok: true, bytes: f.recordBytes } },
    writeStdout: (text: string) => { stdout.push(text) }, writeStderr: (text: string) => { stderr.push(text) },
  }
  return { f, deps, clock, recorder, env, root, image, files, reads, baseReads, stdout, stderr }
}

/** Only the anonymous release response changes; the successful fixture still validates all pins and the base. */
function refusedRelease(r: ReturnType<typeof rig>, status: 403 | 429, signedInStatus?: number, delayMs = 0): AdFetch {
  return async (url, options) => {
    if (url === r.f.urls.release && (!options.githubCredential || signedInStatus !== undefined)) {
      r.f.requests.push({ url, options })
      if (delayMs) await new Promise<void>(resolve => r.clock.setTimeout(resolve, delayMs))
      return { status: options.githubCredential ? signedInStatus! : status, body: adBytes(fakeToken('', 'private-http-body')) }
    }
    return r.f.fetchAd(url, options)
  }
}
function publicOutputs(r: ReturnType<typeof rig>) {
  return { stdout: r.stdout, stderr: r.stderr, reads: r.reads, baseReads: r.baseReads,
    spawns: r.recorder.spawns().map(({ argv, env, cwd }) => ({ argv, env, cwd })) }
}

/** Bind the same inspect/read adapter as main, with projected fake Docker answers. */
function baseRig() {
  const r = rig(), imageId = `sha256:${'b'.repeat(64)}`, recordReads: string[] = []
  r.recorder.answer(imageInspectArgs([r.image]), { stdout: JSON.stringify({ id: imageId, tags: [r.image], labels: {} }) + '\n' })
  const baseDeps = {
    spawn: r.recorder.spawn, env: { ...r.env, OMITTED: undefined }, worktreeRoot: r.root,
    async readAdBaseRecord(id: string): Promise<AdBaseRecordRead> { recordReads.push(id); return { ok: true, bytes: r.f.recordBytes } },
  }
  r.deps.readBaseRecord = image => prepareAdapter.readPrepareAdBaseRecord(image, baseDeps)
  return { ...r, imageId, recordReads, baseDeps }
}

function baseFailure(read: AdBaseRecordRead) {
  expect(read.ok).toBe(false)
  if (read.ok) throw new Error('expected base-record refusal')
  expect(read.error.code).toBe('BASE_RECORD_READ_FAILED')
  expect(read.error.source).toBe('base')
  return read.error
}

describe('b.htp prepare base-read diagnostics', () => {
  test.each(['missing FROM', 'unreadable Dockerfile'] as const)('%s identifies the unresolved image, operation and cause before a record read', async mode => {
    const r = rig()
    if (mode === 'missing FROM') r.files.set(join(r.root, 'docker/Dockerfile.test'), 'FROM unrelated:latest\n')
    else {
      const originalRead = r.deps.readText
      r.deps.readText = path => {
        if (path === join(r.root, 'docker/Dockerfile.test')) throw new Error('EACCES:\nDockerfile unavailable')
        return originalRead(path)
      }
    }
    expect(await runAdLatestCheck(r.deps)).toBe(16)
    const operation = mode === 'missing FROM' ? 'resolve base image from docker/Dockerfile.test' : 'read docker/Dockerfile.test'
    const cause = mode === 'missing FROM' ? 'no FROM cscb-ci-base:vN line in docker/Dockerfile.test' : 'EACCES: Dockerfile unavailable'
    expect(r.stderr).toEqual([`${AD_LATEST_CHECK_SR}: BASE_RECORD_READ_FAILED: base: image=cscb-ci-base:vN (unresolved): ${operation}: ${cause}; restore docker/Dockerfile.test with a FROM cscb-ci-base:vN line, then rerun the entire /ci/prepare path\n`])
    expect(r.baseReads).toEqual([])
    expect(r.recorder.spawns()).toEqual([])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test('a thrown readBaseRecord after FROM resolution retains the actual tag and normalized cause', async () => {
    const r = rig()
    r.deps.readBaseRecord = async tag => { r.baseReads.push(tag); throw new Error('record\nreader failed') }
    expect(await runAdLatestCheck(r.deps)).toBe(16)
    expect(r.baseReads).toEqual([r.image])
    expect(r.stderr).toEqual([`${AD_LATEST_CHECK_SR}: BASE_RECORD_READ_FAILED: base: image=${r.image}: record read of ${AD_BASE_RECORD_PATH} via docker run: record reader failed; restore the pinned base record, rebuild the base when appropriate, and rerun the entire /ci/prepare path\n`])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test('inspect daemon refusal gives the complete prepare line, exit 16 and no record read', async () => {
    const r = baseRig()
    const cause = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
    r.recorder.answer(imageInspectArgs([r.image]), { exitCode: 1, stderr: cause })
    expect(await runAdLatestCheck(r.deps)).toBe(16)
    expect(r.stderr).toEqual([`${AD_LATEST_CHECK_SR}: BASE_RECORD_READ_FAILED: base: image=${r.image}: docker image inspect: exit 1: ${cause}; Docker daemon unreachable (a sandboxed worker can't reach it); run prepare from an unsandboxed shell with Docker access and rerun the entire /ci/prepare path\n`])
    expect(r.recordReads).toEqual([])
    expect(r.recorder.spawns().map(({ argv, env, cwd }) => ({ argv, env, cwd }))).toEqual([
      { argv: imageInspectArgs([r.image]), env: r.env, cwd: r.root },
    ])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test('inspect success with no image tells prepare to build the absent base', async () => {
    const r = baseRig()
    // The production inspector maps Docker's not-found answer to ok/null.
    r.recorder.answer(imageInspectArgs([r.image]), { exitCode: 1, stderr: `${DOCKER_NO_SUCH_IMAGE_TEXT}: ${r.image}\n` })
    expect(await runAdLatestCheck(r.deps)).toBe(16)
    expect(r.stderr).toEqual([`${AD_LATEST_CHECK_SR}: BASE_RECORD_READ_FAILED: base: image=${r.image}: docker image inspect: docker image inspect returned no image; base image absent; build it with scripts/ci-base-build.sh, then rerun the entire /ci/prepare path\n`])
    expect(r.recordReads).toEqual([])
    expect(r.recorder.argvs()).toEqual([imageInspectArgs([r.image])])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test.each([
    ['missing executable', 'spawn docker ENOENT', 127],
    ['permission denied', 'permission denied while connecting to Docker socket', 1],
    ['malformed projection', '', 0],
  ] as const)('inspect %s preserves an inspect failure without calling the record reader', async (mode, cause, exitCode) => {
    const r = baseRig()
    r.recorder.answer(imageInspectArgs([r.image]), { exitCode, stderr: cause, stdout: mode === 'malformed projection' ? '{' : '' })
    const error = baseFailure(await prepareAdapter.readPrepareAdBaseRecord(r.image, r.baseDeps))
    expect(error.baseRead).toMatchObject({ image: r.image, operation: 'image-inspect', reason: 'failed', exitCode })
    expect(error.baseRead?.cause).toContain(cause || 'could not be parsed')
    expect(baseDiagnostics.adBaseReadFailureReason(error)).toBe(baseDiagnostics.AD_BASE_READ_INSPECT_REASON)
    expect(r.recordReads).toEqual([])
    expect(r.recorder.argvs()).toEqual([imageInspectArgs([r.image])])
    assertNoLeak(error)
  })

  test.each(['spawn throws', 'result rejects'] as const)('inspect %s is contextualized without retry or a record read', async mode => {
    const r = baseRig(), attempts: string[][] = []
    const spawn: SpawnFn = request => {
      attempts.push([...request.argv])
      if (mode === 'spawn throws') throw new Error('inspect\nunavailable')
      return { pid: 1, processGroup: null, result: Promise.reject(new Error('inspect\nunavailable')) }
    }
    const error = baseFailure(await prepareAdapter.readPrepareAdBaseRecord(r.image, { ...r.baseDeps, spawn }))
    expect(error.baseRead).toMatchObject({ image: r.image, operation: 'image-inspect', reason: 'failed' })
    expect(error.baseRead?.cause).toContain('inspect unavailable')
    expect(attempts).toEqual([imageInspectArgs([r.image])])
    expect(r.recordReads).toEqual([])
    assertNoLeak(error)
  })

  test('present inspect reads exactly the immutable ID and returns the record bytes unchanged', async () => {
    const r = baseRig()
    const read = await prepareAdapter.readPrepareAdBaseRecord(r.image, r.baseDeps)
    expect(read.ok).toBe(true)
    if (!read.ok) throw new Error('expected record bytes')
    expect(read.bytes).toBe(r.f.recordBytes)
    expect(r.recordReads).toEqual([r.imageId])
    expect(r.recorder.argvs()).toEqual([imageInspectArgs([r.image])])
    assertNoLeak(read)
  })

  test.each(['record-read', 'record-cleanup'] as const)('record %s failure gains the tag and preserves reader details', async operation => {
    const r = baseRig()
    r.baseDeps.readAdBaseRecord = async id => {
      r.recordReads.push(id)
      return { ok: false, error: { code: 'BASE_RECORD_READ_FAILED', source: 'base', baseRead: {
        image: id, operation, reason: 'docker-unreachable', cause: 'Cannot connect to the Docker daemon', exitCode: 9,
      } } }
    }
    const error = baseFailure(await prepareAdapter.readPrepareAdBaseRecord(r.image, r.baseDeps))
    expect(error.baseRead).toEqual({ image: r.image, operation, reason: 'docker-unreachable', cause: 'Cannot connect to the Docker daemon', exitCode: 9 })
    expect(baseDiagnostics.adBaseReadFailureReason(error)).toBe(baseDiagnostics.AD_BASE_READ_DOCKER_UNREACHABLE_REASON)
    expect(r.recordReads).toEqual([r.imageId])
    assertNoLeak(error)
  })

  test('a missing record in a present image refuses prepare with the tagged record cause', async () => {
    const r = baseRig()
    r.baseDeps.readAdBaseRecord = async id => {
      r.recordReads.push(id)
      return { ok: false, error: { code: 'BASE_RECORD_READ_FAILED', source: 'base', baseRead: {
        image: id, operation: 'record-read', reason: 'failed', cause: 'cat: release.json: No such file or directory', exitCode: 1,
      } } }
    }
    expect(await runAdLatestCheck(r.deps)).toBe(16)
    expect(r.stderr).toEqual([`${AD_LATEST_CHECK_SR}: BASE_RECORD_READ_FAILED: base: image=${r.image}: record read of ${AD_BASE_RECORD_PATH} via docker run: exit 1: cat: release.json: No such file or directory; restore the pinned base record, rebuild the base when appropriate, and rerun the entire /ci/prepare path\n`])
    expect(r.recordReads).toEqual([r.imageId])
    expect(r.recorder.argvs()).toEqual([imageInspectArgs([r.image])])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test.each(['legacy bare READ_FAILED', 'rejected reader'] as const)('%s gains record-read context and the tag', async mode => {
    const r = baseRig()
    r.baseDeps.readAdBaseRecord = async id => {
      r.recordReads.push(id)
      if (mode === 'rejected reader') throw new Error('record\nreader rejected')
      return { ok: false, error: { code: 'BASE_RECORD_READ_FAILED', source: 'base' } }
    }
    const error = baseFailure(await prepareAdapter.readPrepareAdBaseRecord(r.image, r.baseDeps))
    expect(error.baseRead).toEqual({ image: r.image, operation: 'record-read', reason: 'failed',
      cause: mode === 'rejected reader' ? 'record reader rejected' : 'base record reader returned no failure detail' })
    expect(r.recordReads).toEqual([r.imageId])
    assertNoLeak(error)
  })

  test('other record errors pass through without acquiring raw context', async () => {
    const r = baseRig(), error: AdCheckError = { code: 'BASE_RECORD_INVALID', source: 'base', field: 'version' }
    r.baseDeps.readAdBaseRecord = async id => { r.recordReads.push(id); return { ok: false, error } }
    const read = await prepareAdapter.readPrepareAdBaseRecord(r.image, r.baseDeps)
    expect(read).toEqual({ ok: false, error })
    if (!read.ok) expect(read.error).toBe(error)
    expect(r.recordReads).toEqual([r.imageId])
    assertNoLeak(read)
  })
})

describe('fresh /publish prepare AD check', () => {
  test.each([true, false])('admits pinned prerelease=%s with older npm latest and verifies the present base', async prerelease => {
    const r = rig()
    r.f.release.prerelease = prerelease
    r.f.routes.set(r.f.urls.release, { status: 200, body: adJson(r.f.release) })
    if (!prerelease) r.f.routes.set(r.f.latestUrls.release, { status: 200, body: adJson(r.f.release) })
    expect(await runAdLatestCheck(r.deps)).toBe(0)
    expect(r.baseReads).toEqual([r.image])
    expect(r.f.requests.map(r => r.url)).toEqual([
      r.f.urls.release, r.f.urls.npm, r.f.urls.ref, r.f.urls.tag, r.f.urls.installer, r.f.urls.tarball,
    ])
    expect(r.recorder.spawns()).toEqual([])
    expect(r.stdout).toEqual(['Pinned agent-director release and base identity verified\n'])
    expect(r.stderr).toEqual([])
    expect(r.clock.pendingCount()).toBe(0)
    assertNoLeak(publicOutputs(r))
  })

  test.each(['release', 'npm'] as const)('a different version in the pinned %s record refuses prepare before a base read', async key => {
    const r = rig()
    r.f.routes.set(r.f.urls[key], { status: 200, body: adJson(key === 'release'
      ? { ...r.f.release, tag_name: `v${AD_FIXTURE_OTHER_VERSION}` }
      : { ...r.f.npm, version: AD_FIXTURE_OTHER_VERSION }) })
    expect(await runAdLatestCheck(r.deps)).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr.join('')).toContain(`SR-2.8 (pinned agent-director release): METADATA_INVALID: ${key === 'release' ? 'github-release: tag_name' : 'npm-metadata: version'}`)
    expect(r.stderr.join('')).not.toContain('latest')
    expect(r.baseReads).toEqual([])
    expect(r.stdout).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test('pin disagreement stops before HTTP or a base read', async () => {
    const r = rig()
    r.files.set(join(r.root, 'package.json'), r.f.sources.packageJson.replace(r.f.pins.clientVersion, AD_FIXTURE_OTHER_VERSION))
    expect(await runAdLatestCheck(r.deps)).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr.join('')).toContain('PACKAGE_PIN_MISMATCH')
    expect(r.baseReads).toEqual([])
    expect(r.f.requests).toEqual([])
  })

  test('unreadable pins fail with a safe code and no HTTP', async () => {
    const r = rig()
    r.files.delete(join(r.root, 'bun.lock'))
    expect(await runAdLatestCheck(r.deps)).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr.join('')).toContain('PINS_UNREADABLE')
    expect(r.stderr.join('')).not.toContain('untrusted read exception')
    expect(r.f.requests).toEqual([])
  })

  test('a fresh lookup failure cannot reuse an earlier successful invocation', async () => {
    const r = rig()
    expect(await runAdLatestCheck(r.deps)).toBe(0)
    r.f.routes.set(r.f.urls.release, { status: 429, body: adBytes('private server body') })
    expect(await runAdLatestCheck(r.deps)).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr.join('')).toContain('GITHUB_CREDENTIAL_MISSING')
    expect(r.stderr.join('')).not.toContain('private server body')
    expect(r.baseReads).toHaveLength(1)
  })

  test('fallback binds the bounded personal/plain lookup to the release checkout, then validates the base', async () => {
    const r = rig(), token = fakeToken('', 'release-lookup')
    const requestMs = 11, personalMs = 7
    r.recorder.answer(GH_AUTH_TOKEN_ARGV, { stdout: `${token}\n` })
    r.recorder.answer(GH_AUTH_TOKEN_ARGV, { exitCode: 1, delayMs: personalMs }, { times: 1 })
    const result = runAdLatestCheck({ ...r.deps, fetchAd: refusedRelease(r, 429, undefined, requestMs) })
    await r.clock.advance(requestMs + personalMs)
    expect(await result).toBe(0)
    expect(r.baseReads).toEqual([r.image])
    expect(r.recorder.spawns().map(({ argv, env, cwd, timeoutMs, atMs }) => ({ argv, env, cwd, timeoutMs, atMs }))).toEqual([
      { argv: GH_AUTH_TOKEN_ARGV, env: { ...r.env, GH_CONFIG_DIR: `${r.env.HOME}/${GH_PERSONAL_CONFIG_SUBPATH}` }, cwd: r.root, timeoutMs: AD_LATEST_DEADLINE_MS - requestMs, atMs: requestMs },
      { argv: GH_AUTH_TOKEN_ARGV, env: r.env, cwd: r.root, timeoutMs: AD_LATEST_DEADLINE_MS - requestMs - personalMs, atMs: requestMs + personalMs },
    ])
    expect(r.f.requests.filter(request => request.url === r.f.urls.release).map(request => request.options.githubCredential)).toEqual([undefined, token])
    expect(r.f.requests).toHaveLength(7)
    expect(r.stderr).toEqual([])
    expect(r.clock.pendingCount()).toBe(0)
    assertNoLeak(publicOutputs(r))
  })

  test.each([
    ['GITHUB_CREDENTIAL_MISSING', AD_GITHUB_CREDENTIAL_MISSING_REASON],
    ['GITHUB_CREDENTIAL_INVALID', AD_GITHUB_CREDENTIAL_INVALID_REASON],
    ['GITHUB_CREDENTIAL_REJECTED', AD_GITHUB_CREDENTIAL_REJECTED_REASON],
  ] as const)('%s gives the labelled exit and recovery before any base read', async (code, reason) => {
    const r = rig(), token = fakeToken('', 'release-failure')
    r.recorder.answer(GH_AUTH_TOKEN_ARGV, code === 'GITHUB_CREDENTIAL_MISSING'
      ? { notStarted: token }
      : { stdout: `${token}${code === 'GITHUB_CREDENTIAL_INVALID' ? '\r' : ''}\n` })
    const error: AdCheckError = { code, source: 'github-release', status: code === 'GITHUB_CREDENTIAL_REJECTED' ? 401 : 403,
      ...(code === 'GITHUB_CREDENTIAL_REJECTED' ? { access: 'signed-in' as const } : {}) }
    expect(await runAdLatestCheck({ ...r.deps, fetchAd: refusedRelease(r, 403, code === 'GITHUB_CREDENTIAL_REJECTED' ? 401 : undefined) })).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr).toEqual([`${adLatestFailureLine(error)}\n`])
    expect(r.stderr[0]).toContain(`${AD_LATEST_CHECK_SR}: ${formatAdCheckError(error)}; ${reason}`)
    expect(r.stdout).toEqual([])
    expect(r.baseReads).toEqual([])
    expect(r.f.requests).toHaveLength(code === 'GITHUB_CREDENTIAL_REJECTED' ? 2 : 1)
    expect(r.clock.pendingCount()).toBe(0)
    assertNoLeak(publicOutputs(r))
  })

  test('a lookup still running at the deadline refuses prepare and its late credential cannot restart it', async () => {
    const r = rig()
    r.recorder.answer(GH_AUTH_TOKEN_ARGV, { stdout: fakeToken('', 'late-release'), delayMs: AD_LATEST_DEADLINE_MS + 1 })
    const result = runAdLatestCheck({ ...r.deps, fetchAd: refusedRelease(r, 429) })
    await r.clock.advance(AD_LATEST_DEADLINE_MS)
    expect(await result).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr).toEqual([`${adLatestFailureLine({ code: 'GITHUB_CREDENTIAL_MISSING', source: 'github-release', status: 429 })}\n`])
    await r.clock.advance(1)
    expect(r.recorder.spawns().map(spawn => spawn.timeoutMs)).toEqual([AD_LATEST_DEADLINE_MS])
    expect(r.f.requests).toHaveLength(1)
    expect(r.baseReads).toEqual([])
    expect(r.clock.pendingCount()).toBe(0)
    assertNoLeak(publicOutputs(r))
  })

  test('a signed-in transport exception is reported without its contaminated message', async () => {
    const r = rig(), token = fakeToken('', 'release-transport-error')
    r.recorder.answer(GH_AUTH_TOKEN_ARGV, { stdout: token })
    const fetchAd = refusedRelease(r, 403)
    const exit = await runAdLatestCheck({ ...r.deps, fetchAd: (url, options) => {
      if (options.githubCredential) throw new Error(token)
      return fetchAd(url, options)
    } })
    expect(exit).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.stderr).toEqual([`${adLatestFailureLine({ code: 'HTTP_FAILED', source: 'github-release', access: 'signed-in' })}\n`])
    expect(r.baseReads).toEqual([])
    assertNoLeak(publicOutputs(r))
  })

  test.each(['malformed', 'mismatch'] as const)('present base %s refuses prepare', async mode => {
    const r = rig()
    r.deps.readBaseRecord = async (tag: string) => {
      r.baseReads.push(tag)
      return { ok: true, bytes: mode === 'malformed' ? adBytes('{') : adJson({ ...r.f.record, version: AD_FIXTURE_OTHER_VERSION }) }
    }
    expect(await runAdLatestCheck(r.deps)).toBe(AD_LATEST_CHECK_EXIT)
    expect(r.baseReads).toEqual([r.image])
    expect(r.stderr.join('')).toContain({ malformed: 'BASE_RECORD_INVALID', mismatch: 'BASE_RECORD_MISMATCH' }[mode])
  })

  test('stable failure line names SR-2.8 and recovery; no unchecked body is required', () => {
    const error: AdCheckError = { code: 'HTTP_STATUS', source: 'github-release', status: 503 }
    expect(adLatestFailureLine(error)).toContain('SR-2.8 (pinned agent-director release)')
    expect(adLatestFailureLine(error)).toContain(error.code)
    expect(adLatestFailureLine(error)).toBe(`${AD_LATEST_CHECK_SR}: ${formatAdCheckError(error)}; update and commit pins or restore lookup access, rebuild the base when appropriate, and rerun the entire /ci/prepare path`)
    expect(AD_LATEST_CHECK_EXIT).toBe(16)
    expect(AD_BASE_RECORD_PATH).toBe('/opt/agent-director/client/release.json')
  })
})
