/** Production base-record reader with injected children only: no Docker daemon or process. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readRealAdBaseRecord,
  type AdBaseRecordReaderDeps,
  type SpawnRequest,
  type SpawnResult,
} from '../scripts/ci-run.ts'
import {
  AD_BASE_RECORD_MAX_BYTES,
  AD_BASE_RECORD_PATH,
  AD_BASE_READ_UNRESOLVED_IMAGE,
  type AdBaseReadDiagnostic,
  type AdBaseRecordRead,
} from '../scripts/lib/ad-latest.ts'

const IMAGE_ID = `sha256:${'a'.repeat(64)}`
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const completed = (overrides: Partial<SpawnResult> = {}): SpawnResult => ({
  exitCode: 0, stdout: bytes('fixture base record\n'), stderr: '', ...overrides,
})
type ChildAnswer = SpawnResult | { throws: Error } | { rejects: Error }

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Two scripted results, created lazily so a rejected result cannot leak an unhandled rejection. */
function harness(read: ChildAnswer = completed(), cleanup: ChildAnswer = completed()) {
  const root = mkdtempSync(join(tmpdir(), 'ad-base-reader-'))
  roots.push(root)
  const home = join(root, 'home')
  const worktreeRoot = join(root, 'worktree')
  mkdirSync(home)
  mkdirSync(worktreeRoot)
  const calls: SpawnRequest[] = []
  const env = Object.freeze({ HOME: home, PATH: '/dev/null', LANG: 'C', UNSET: undefined })
  const deps: AdBaseRecordReaderDeps = {
    env,
    worktreeRoot,
    spawn(request) {
      calls.push(request)
      if (calls.length > 2) throw new Error('unexpected extra child')
      const answer = calls.length === 1 ? read : cleanup
      if ('throws' in answer) throw answer.throws
      return {
        pid: null,
        processGroup: null,
        result: 'rejects' in answer ? Promise.reject(answer.rejects) : Promise.resolve(answer),
      }
    },
  }
  return { deps, calls, childEnv: { HOME: home, PATH: '/dev/null', LANG: 'C' } }
}

function expectFailure(result: AdBaseRecordRead, detail: Partial<AdBaseReadDiagnostic> & { cause: string }): void {
  expect(result).toEqual({
    ok: false,
    error: {
      code: 'BASE_RECORD_READ_FAILED',
      source: 'base',
      baseRead: { image: IMAGE_ID, operation: 'record-read', reason: 'failed', ...detail },
    },
  })
}

/** Check both complete requests, including bounds and absence of mounts, container env and stdin. */
function expectReadAndCleanup(h: ReturnType<typeof harness>): void {
  expect(h.calls).toHaveLength(2)
  const name = h.calls[0]!.argv[4]
  expect(name).toMatch(/^cscb-ad-record-.+/)
  const common = {
    env: h.childEnv,
    cwd: h.deps.worktreeRoot,
    ownProcessGroup: true,
    maxOutputBytes: AD_BASE_RECORD_MAX_BYTES,
  }
  expect(h.calls).toEqual([
    {
      ...common,
      timeoutMs: 20_000,
      argv: ['docker', 'run', '--rm', '--name', name, '--pull=never', '--network=none', '--read-only',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--entrypoint', '/usr/bin/cat', IMAGE_ID, AD_BASE_RECORD_PATH],
    },
    { ...common, timeoutMs: 5_000, argv: ['docker', 'rm', '--force', name] },
  ])
}

describe('b.htp: readRealAdBaseRecord retains the failed Docker operation and cause', () => {
  test.each(['', 'cscb-ci-base:v13', `sha256:${'A'.repeat(64)}`, 'untrusted-image\n--mount=fixture'])(
    'invalid immutable image ID %j never starts a child or echoes the input',
    async image => {
      const h = harness()
      const result = await readRealAdBaseRecord(image, h.deps)
      expectFailure(result, { image: AD_BASE_READ_UNRESOLVED_IMAGE, cause: 'invalid immutable base image ID' })
      expect(h.calls).toEqual([])
      if (image !== '') expect(JSON.stringify(result)).not.toContain(image)
    },
  )

  test.each([
    { title: 'nonzero read with stderr', exitCode: 125, stderr: '\u001b[31mcat: record missing\u001b[0m\n\ttry again', cause: 'cat: record missing try again' },
    { title: 'nonzero read without stderr', exitCode: 7, stderr: '', cause: 'docker run exited 7 with no error output' },
    { title: 'exit zero with stderr', exitCode: 0, stderr: 'cat: partial read\n', cause: 'cat: partial read' },
  ])('$title preserves exit code and normalized cause', async ({ exitCode, stderr, cause }) => {
    const h = harness(completed({ exitCode, stderr }))
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { exitCode, cause })
    expectReadAndCleanup(h)
  })

  test('oversized stdout reports only the size failure, never record contents', async () => {
    const marker = 'fixture-record-contents-must-not-be-echoed'
    const stdout = new Uint8Array(AD_BASE_RECORD_MAX_BYTES + 1).fill(120)
    stdout.set(bytes(marker))
    const h = harness(completed({ stdout }))
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { exitCode: 0, cause: `base record exceeds ${AD_BASE_RECORD_MAX_BYTES}-byte limit` })
    expect(JSON.stringify(result)).not.toContain(marker)
    expectReadAndCleanup(h)
  })

  test.each(['throws', 'rejects'] as const)('%s during read returns a normalized cause and still cleans up', async kind => {
    const error = new Error('\u001b[31mfixture spawn failure\u001b[0m\n\tnext line')
    const h = harness(kind === 'throws' ? { throws: error } : { rejects: error })
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { cause: 'fixture spawn failure next line' })
    expectReadAndCleanup(h)
  })

  test('docker run daemon refusal is a record-read/docker-unreachable failure', async () => {
    const cause = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
    const h = harness(completed({ exitCode: 125, stderr: cause }))
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { reason: 'docker-unreachable', cause, exitCode: 125 })
    expectReadAndCleanup(h)
  })

  test.each(['throws', 'rejects'] as const)('cleanup %s preserves the primary read failure', async kind => {
    const error = new Error('secondary cleanup failure')
    const h = harness(completed({ exitCode: 9, stderr: 'primary record read failure' }),
      kind === 'throws' ? { throws: error } : { rejects: error })
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { cause: 'primary record read failure', exitCode: 9 })
    expectReadAndCleanup(h)
  })

  test.each(['throws', 'rejects'] as const)('cleanup %s after a successful read returns record-cleanup failure', async kind => {
    const error = new Error('fixture cleanup failure\n\twhile removing container')
    const h = harness(completed(), kind === 'throws' ? { throws: error } : { rejects: error })
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expectFailure(result, { operation: 'record-cleanup', cause: 'fixture cleanup failure while removing container' })
    expectReadAndCleanup(h)
  })

  test.each([
    { title: 'binary and malformed record', stdout: new Uint8Array([0, 255, 13, 10, 123]) },
    { title: 'empty record', stdout: new Uint8Array() },
    { title: 'record exactly at the output limit', stdout: new Uint8Array(AD_BASE_RECORD_MAX_BYTES).fill(42) },
  ])('$title succeeds with the original bytes and bounded read/cleanup requests', async ({ stdout }) => {
    const h = harness(completed({ stdout }))
    const result = await readRealAdBaseRecord(IMAGE_ID, h.deps)
    expect(result).toEqual({ ok: true, bytes: stdout })
    if (!result.ok) throw new Error('expected successful read')
    expect(result.bytes).toBe(stdout)
    expectReadAndCleanup(h)
  })

  test('a completed nonzero cleanup keeps the existing successful-read behavior', async () => {
    const stdout = bytes('fixture successful read')
    const h = harness(completed({ stdout }), completed({ exitCode: 1, stderr: 'No such container' }))
    expect(await readRealAdBaseRecord(IMAGE_ID, h.deps)).toEqual({ ok: true, bytes: stdout })
    expectReadAndCleanup(h)
  })
})
