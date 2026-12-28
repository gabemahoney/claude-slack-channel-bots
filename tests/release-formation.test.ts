import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'
import { publicCheck, PUBLIC_CODES } from './release-acceptance/ad-public-check.ts'
import { makeAdLatestFixture, adJson } from './test-helpers/ad-latest.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'

const scratch: string[] = []
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }) })
const clock = { now: () => 0, setTimeout: () => 0, clearTimeout() {} }

function receipt(stderr: string, fault = 'exit', exit = 1, name = 'ad-pinned-recheck') {
  const root = mkdtempSync(join(tmpdir(), 'r118-receipt-')); scratch.push(root)
  const home = join(root, 'home'); mkdirSync(home)
  const script = `import importlib.util,json,sys,subprocess
from pathlib import Path
s=importlib.util.spec_from_file_location('pair',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
out=sys.argv[2];fault=sys.argv[3];raw=sys.argv[4].encode();code=int(sys.argv[5]);name=sys.argv[6]
calls=[]
def runner(argv,**kwargs):
    calls.append(argv)
    if fault=='launch': raise OSError('PRIVATE backend launch')
    if fault=='timeout': raise subprocess.TimeoutExpired(argv,1,stderr=raw)
    if fault=='interrupt': raise KeyboardInterrupt('PRIVATE interrupt')
    return subprocess.CompletedProcess(argv,code,b'PRIVATE auth username',raw)
def check(raw):
    if fault=='check': raise ValueError('PRIVATE checker')
    return fault!='reject'
def post():
    if fault=='post': raise ValueError('PRIVATE post-check')
try: m.formation_step(out,'a'*40,out,name,['fake-public'],check,runner=runner,post_check=post)
except (m.bs.Refused,KeyboardInterrupt): pass
print(json.dumps({'receipt':json.loads(Path(out,name+'.result.json').read_text()),'calls':calls,'codes':sorted(m.PUBLIC_AD_CODES)}))
`
  const result = spawnSync('/usr/bin/python3', ['-I', '-S', '-B', '-c', script,
    join(import.meta.dir, 'release-acceptance/release-pair.py'), root, fault, stderr, String(exit), name], {
    env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: 5000,
  })
  assertNoLeak({ stdout: result.stdout, stderr: result.stderr, error: result.error })
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
  const body = JSON.parse(result.stdout)
  expect(body.calls).toEqual([['fake-public']])
  expect(body.codes).toEqual([...PUBLIC_CODES].sort())
  expect(result.stdout).not.toContain('PRIVATE')
  return body.receipt
}

test('public AD failure survives the actual formation receipt; no private backend data escapes', async () => {
  const f = makeAdLatestFixture()
  f.routes.set(f.urls.release, { status: 404, body: adJson({ token: 'PRIVATE backend' }) })
  const result = await publicCheck(() => f.sources, { fetchAd: f.fetchAd, clock })
  expect(result).toEqual({ exit: 1, stderr: 'AD_PUBLIC_CHECK: RUNTIME_NOT_PUBLISHED\n' })
  expect(receipt(result.stderr)).toMatchObject({ exit: 1, passed: false,
    failure_code: 'RUNTIME_NOT_PUBLISHED', stderr_line: 'AD_PUBLIC_CHECK: RUNTIME_NOT_PUBLISHED', automaticRetry: false })
  for (const raw of ['AD_PUBLIC_CHECK: token_abcdef123456789\n', 'AD_PUBLIC_CHECK: HTTP_FAILED\nPRIVATE token', '\u001b[31mPRIVATE', 'x'.repeat(4096)]) {
    const row = receipt(raw)
    expect(row.failure_code).toBe('STEP_NONZERO_EXIT')
    expect(row.stderr_line).toMatch(/^UNVALIDATED_STDERR_WITHHELD bytes=\d+ sha256=[a-f0-9]{64}$/)
    expect(JSON.stringify(row)).not.toContain(raw)
  }
  expect(receipt('npm error code E401\n', 'exit', 1, 'npm-auth')).toMatchObject({
    failure_code: 'E401', stderr_line: 'npm error code E401', passed: false, exit: 1 })
  expect(receipt('npm error code token_abcdef123456789\n', 'exit', 1, 'npm-auth').stderr_line)
    .toMatch(/^UNVALIDATED_STDERR_WITHHELD bytes=\d+ sha256=[a-f0-9]{64}$/)
})

test('formation records actual exit and safe evidence for check, post-check, launch, timeout and interruption', () => {
  for (const [fault, code] of [['check', 'STEP_CHECK_EXCEPTION'], ['post', 'STEP_CHECK_EXCEPTION'],
    ['reject', 'STEP_CHECK_REJECTED'], ['launch', 'STEP_LAUNCH_EXCEPTION_NO_RETRY'],
    ['timeout', 'STEP_TIMEOUT_UNCERTAIN_NO_RETRY'], ['interrupt', 'STEP_INTERRUPTED_UNCERTAIN_NO_RETRY']]) {
    expect(receipt('', fault, 0)).toMatchObject({ exit: ['launch', 'timeout', 'interrupt'].includes(fault!) ? null : 0,
      passed: false, failure_code: code, automaticRetry: false })
  }
  expect(receipt('', 'success', 0)).toMatchObject({ exit: 0, passed: true, failure_code: null, stderr_line: null })
})

test('public formation dependency closure contains only node builtins and the public pin core', async () => {
  // Parse the actual import graph so an added host adapter, even transitively, fails closed.
  const entry = join(import.meta.dir, 'release-acceptance/ad-public-check.ts')
  const core = resolve(import.meta.dir, '../scripts/lib/ad-latest.ts')
  const pending = [entry], seen = new Set<string>()
  while (pending.length) {
    const path = pending.pop()!
    if (seen.has(path)) continue
    seen.add(path)
    expect([entry, core]).toContain(path)
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier
        if (spec && ts.isStringLiteral(spec)) {
          if (spec.text.startsWith('node:')) expect(['node:fs', 'node:path', 'node:crypto', 'node:util']).toContain(spec.text)
          else pending.push(resolve(dirname(path), spec.text))
        }
      }
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(node.expression) && node.expression.text === 'require')) throw new Error('dynamic module loading forbidden')
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect([...seen].sort()).toEqual([entry, core].sort())
  const f = makeAdLatestFixture()
  expect(await publicCheck(() => f.sources, { fetchAd: f.fetchAd, clock })).toEqual({ exit: 0, stderr: '' })
  expect(f.requests.map(r => r.url)).toEqual([f.urls.release, f.urls.npm, f.urls.ref, f.urls.tag, f.urls.installer, f.urls.tarball])
  expect(await publicCheck(() => { throw new Error('PRIVATE') }, { fetchAd: f.fetchAd, clock }))
    .toEqual({ exit: 1, stderr: 'AD_PUBLIC_CHECK: PINS_UNREADABLE\n' })
  const invalid = { ...f.sources, packageJson: '{}' }
  expect(await publicCheck(() => invalid, { fetchAd: f.fetchAd, clock }))
    .toEqual({ exit: 1, stderr: 'AD_PUBLIC_CHECK: PACKAGE_PIN_MISMATCH\n' })
})

test('unchanged canonical provenance order refuses public or actual-byte failure before retention', async () => {
  const root = mkdtempSync(join(tmpdir(), 'r118-canonical-')); scratch.push(root)
  const source = readFileSync(join(import.meta.dir, 'release-acceptance/bootstrap/templates/m-provenance.ts'), 'utf8')
  const copy = join(root, 'provenance.ts')
  // Only relocate its import on a scratch copy; canonical source and predicates stay intact.
  writeFileSync(copy, source.replace("'/repo/scripts/lib/ad-latest.ts'", JSON.stringify(resolve(import.meta.dir, '../scripts/lib/ad-latest.ts'))))
  const { ordered } = await import(copy)
  for (const fault of ['public', 'bytes', 'none']) {
    const events: string[] = []
    const run = () => ordered(async () => {
      events.push('public')
      if (fault === 'public') throw new Error('public refused')
      return 'public proof'
    }, async (proof: string) => {
      expect(proof).toBe('public proof'); events.push('bytes')
      if (fault === 'bytes') throw new Error('actual bytes refused')
      return 'actual proof'
    }, (proof: string, actual: string) => {
      expect([proof, actual]).toEqual(['public proof', 'actual proof']); events.push('retained')
    })
    if (fault === 'none') await run()
    else await expectRejectionToThrow(run(), fault === 'public' ? 'public refused' : 'actual bytes refused')
    expect(events).toEqual(fault === 'public' ? ['public'] : fault === 'bytes' ? ['public', 'bytes'] : ['public', 'bytes', 'retained'])
  }
})
