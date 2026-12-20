/** Isolation/refusal contract for the shared bounded Bun-test entry. */
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInFakeHome, runInFakeHomeTestCase } from './test-helpers/fake-home-subprocess.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture(source: string) {
  const home = mkdtempSync(join(tmpdir(), 'fake-home-test-contract-'))
  roots.push(home)
  const testPath = join(home, 'fixture.test.ts')
  writeFileSync(testPath, source)
  return { home, testPath }
}

test('Bun-test mode selects a literal name and observes the guarded child home', () => {
  const f = fixture(`import { test } from 'bun:test'
    test('selected [case].*', () => process.stdout.write('selected fixture\\n'))
    test('selected case other', () => { throw new Error('wrong case selected') })
  `)
  const result = runInFakeHome({ ...f, testName: 'selected [case].*', timeoutMs: 1000, tools: [],
    env: { TMPDIR: f.home }, stateDir: join(f.home, 'state'),
  })
  expect(result.observedHomedir).toBe(f.home)
  expect(result.status, result.stderr).toBe(0)
  expect(result.payloadStdout.split('\n').filter(line => line === 'selected fixture')).toEqual(['selected fixture'])
  expect(readdirSync(f.home).filter(name => name.startsWith('.fake-home-preload-'))).toEqual([])
  assertNoLeak(result)
})

test('Bun-test mode refuses an unguarded cwd before creating its preload', () => {
  const f = fixture('')
  expect(() => runInFakeHome({ ...f, testName: 'unused', cwd: f.home, tools: [] })).toThrow('requires the guarded repository cwd')
  expect(readdirSync(f.home)).toEqual(['fixture.test.ts'])
})

test('Bun-test mode kills a synchronous spin and removes its preload', () => {
  const f = fixture("import { test } from 'bun:test'; test('spin', () => { for (;;) {} })")
  // Normal fixture startup takes about 150 ms; the external bound must end a
  // synchronous spin that cannot yield to Bun's own five-second test timeout.
  let failure: unknown
  try { runInFakeHome({ ...f, testName: 'spin', timeoutMs: 1000, tools: [], env: { TMPDIR: f.home } }) }
  catch (error) { failure = error }
  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toContain('signal=SIGKILL')
  expect(readdirSync(f.home).filter(name => name.startsWith('.fake-home-preload-'))).toEqual([])
  assertNoLeak(failure)
}, 3000)

test('bounded test cases require completion proof from the exact selected body', async () => {
  const f = fixture("import { test } from 'bun:test'; test('empty case', () => {})")
  await expectRejectionToThrow(runInFakeHomeTestCase({ testPath: f.testPath, name: 'empty case', timeoutMs: 1000 }, async () => {
    throw new Error('the parent must not run the child body')
  }), 'selected case did not complete')
}, 3000)

test('bounded test cases return only after the selected body and cleanup complete', async () => {
  const helper = resolve(import.meta.dir, 'test-helpers/fake-home-subprocess.ts')
  const f = fixture(`import { test } from 'bun:test'
    import { runInFakeHomeTestCase } from ${JSON.stringify(helper)}
    test('completed [case]', () => runInFakeHomeTestCase({ testPath: import.meta.path, name: 'completed [case]', timeoutMs: 1000 }, async () => {
      try { await Promise.resolve() } finally { process.stdout.write('cleanup finished\\n') }
    }))
  `)
  await runInFakeHomeTestCase({ testPath: f.testPath, name: 'completed [case]', timeoutMs: 1000 }, async () => {
    throw new Error('the parent must not run the child body')
  })
}, 3000)
