/** Offline dependency controls only; these outputs cannot establish real Unit credit. */
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, type PairBinding } from '../ci-live/lib/release-pair.ts'
import { LOCAL_UNIT_PIDS_LIMIT, runLocalUnit, retireLocalUnit, type UnitIO } from './release-acceptance/test2/release-unit.ts'
import { recordedRecoveryFiles } from './release-acceptance/test2/release-recovery.ts'
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'

const owned: string[] = []
afterEach(() => { for (const path of owned.splice(0)) rmSync(path, { recursive: true, force: true }) })

function fixture(fault = '') {
  const root = mkdtempSync(join(tmpdir(), 'r116-local-unit-fake-')); owned.push(root)
  const evidence = join(root, 'evidence'); mkdirSync(evidence)
  const release = { commit: 'a'.repeat(40), tree: 'b'.repeat(40), version: '0.20.1' as const, receiptSha256: digest('fake') }
  const binding = { run: 'offline-unit-fixture', release } as PairBinding
  const name = 'cscb-ci-unit-' + binding.run, id = 'c'.repeat(64), image = 'sha256:' + 'd'.repeat(64)
  const calls: { phase: string; argv: string[]; cleanup?: boolean }[] = [], inspections: string[][] = []
  let present = false, running = false, admitted = 0
  const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
  const io: UnitIO = {
    admit() { admitted++ },
    async inspect(kind, ref) {
      inspections.push([kind, ref])
      if (kind === 'image') return { Id: image, Config: { Labels: { 'cscb-release-pair': binding.run, 'cscb-unit': '1' } } }
      if (fault === 'inspection-refused') throw new Error('wrapper refusal')
      return { Id: fault === 'wrong-id' ? 'e'.repeat(64) : id, Name: '/' + name,
        Config: { Labels: { 'cscb-release-pair': fault === 'foreign' ? 'other-run' : binding.run, 'cscb-unit': '1' } },
        State: { Running: running, ExitCode: fault === 'unit-failed' ? 1 : 0 } }
    },
    async command(phase, argv, cleanup) {
      calls.push({ phase, argv, cleanup })
      if (phase === 'prepare') {
        const attempt = join(root, 'local-unit'), context = join(attempt, 'local-context')
        mkdirSync(context, { recursive: true })
        mkdirSync(join(attempt, 'canonical-input'))
        mkdirSync(join(attempt, 'canonical-input/context'))
        writeFileSync(join(attempt, 'canonical-input/context/Dockerfile'), 'FAKE_CANONICAL_RECIPE\n')
        writeFileSync(join(context, 'Dockerfile'), 'FAKE_DERIVED_RECIPE\n')
        write(join(attempt, 'canonical-input/prepared.json'), { classification: 'FAKE_DEPENDENCIES' })
        write(join(attempt, 'canonical-input/context-seal.json'), {})
        const seal = '{}\n'; writeFileSync(join(attempt, 'local-context-seal.json'), seal)
        write(join(attempt, 'local-prepared.json'), { classification: 'LOCAL_TEST2', schedulerAuthority: false,
          run: binding.run, release: Object.fromEntries(Object.entries(release).reverse()), context,
          contextSeal: digest(seal), canonicalContextSeal: digest('canonical fake') })
      } else if (phase === 'build') writeFileSync(join(root, 'local-unit/image.id'), image + '\n')
      else if (phase === 'create') {
        expect(JSON.parse(readFileSync(join(evidence, `recovery-container-${name}.json`), 'utf8')))
          .toEqual({ run: binding.run, name, kind: 'unit' })
        present = true
        if (fault === 'create-lost') throw new Error('uncertain create')
      } else if (phase === 'attach') {
        expect(existsSync(join(evidence, 'unit-start.intent.json'))).toBe(true)
        running = true
        if (fault === 'attach-lost') throw new Error('uncertain attach')
        running = false
        if (fault === 'unit-failed') return { code: 1, stdout: '' }
      } else if (phase === 'export') {
        const output = argv.at(-1)!
        for (const role of ['unit', 'typecheck', 'mock-guard']) {
          write(join(output, role + '.intent.json'), { argv: ['FAKE_DEPENDENCIES'], release })
          write(join(output, role + '.exit.json'), { code: fault === 'unit-failed' ? 1 : 0 })
          writeFileSync(join(output, role + '.log'), 'FAKE_DEPENDENCIES\n')
        }
        writeFileSync(join(output, 'unit.xml'), '<FAKE_DEPENDENCIES/>')
        write(join(output, 'm-bootstrap-provenance.json'), { kind: 'FAKE_DEPENDENCIES' })
      } else if (phase.includes('find') || phase === 'cleanup-confirm' || phase === 'status') {
        return { code: 0, stdout: present ? id + '\n' : '' }
      } else if (phase === 'cleanup-stop') {
        if (fault === 'stop-stuck') return { code: 1, stdout: '' }
        running = false
      } else if (phase === 'cleanup-kill') running = false
      else if (phase === 'cleanup-wait') expect(running).toBe(false)
      else if (phase === 'cleanup-rm') { expect(running).toBe(false); present = false }
      return { code: 0, stdout: '' }
    },
  }
  return { root, evidence, binding, io, name, id, image, calls, inspections, admitted: () => admitted,
    present: () => present, start() { present = running = true } }
}

test('local Unit uses one canonical-context build and owned capped secret-free container, then preserves exports', async () => {
  const f = fixture()
  const proof = await runLocalUnit(f.binding, join(f.root, 'tree'), f.evidence, f.io)
  expect(proof).toMatchObject({ classification: 'LOCAL_TEST2', schedulerAuthority: false, complete: true,
    release: f.binding.release, imageId: f.image, containerId: f.id, cleanup: { state: 'removed' } })
  expect(f.present()).toBe(false)
  expect(f.calls.map(c => c.phase)).toEqual(['prepare', 'build', 'create', 'attach', 'join', 'export',
    'cleanup-find', 'cleanup-wait', 'cleanup-rm', 'cleanup-confirm', 'cleanup-image'])
  const create = f.calls.find(c => c.phase === 'create')!.argv
  expect(LOCAL_UNIT_PIDS_LIMIT).toBe('4096')
  for (const pair of [['--cpus', '4'], ['--memory', '12g'], ['--memory-swap', '12g'], ['--pids-limit', LOCAL_UNIT_PIDS_LIMIT], ['--network', 'none']]) {
    expect(create.slice(create.indexOf(pair[0]!), create.indexOf(pair[0]!) + 2)).toEqual(pair)
  }
  expect(create.includes('--init')).toBe(true)
  const build = f.calls.find(c => c.phase === 'build')!.argv
  expect(build.slice(build.indexOf('--memory-swap'), build.indexOf('--memory-swap') + 2)).toEqual(['--memory-swap', '12g'])
  expect(create.some(x => ['--env', '-e', '--mount', '--volume', '-v'].includes(x))).toBe(false)
  expect(f.calls.every(c => c.argv[0] === (c.phase === 'prepare' ? '/usr/bin/python3' : '/usr/bin/docker'))).toBe(true)
  expect(f.admitted()).toBe(6)
  expect(readFileSync(join(f.evidence, 'unit.xml'), 'utf8')).toBe('<FAKE_DEPENDENCIES/>')
  expect(recordedRecoveryFiles(f.evidence)).toEqual([join(f.evidence, `recovery-container-${f.name}.json`)])
  assertNoLeak({ proof, calls: f.calls, inspections: f.inspections })
})

test.each(['create-lost', 'attach-lost', 'unit-failed'])('local Unit %s never relaunches and drains only the recorded owned container', async fault => {
  const f = fixture(fault)
  await expectRejectionToThrow(runLocalUnit(f.binding, join(f.root, 'tree'), f.evidence, f.io))
  expect(f.calls.filter(c => c.phase === 'create')).toHaveLength(1)
  expect(f.calls.filter(c => c.phase === 'attach')).toHaveLength(fault === 'create-lost' ? 0 : 1)
  expect(f.calls.filter(c => c.phase === 'cleanup-rm')).toHaveLength(1)
  expect(f.present()).toBe(false)
  expect(existsSync(join(f.evidence, 'unit-provenance.json'))).toBe(false)
  if (fault === 'unit-failed') expect(existsSync(join(f.evidence, 'unit.xml'))).toBe(true)
  assertNoLeak({ calls: f.calls, inspections: f.inspections })
})

test.each(['foreign', 'wrong-id', 'inspection-refused'])('local Unit %s refuses before stopping or removing anything', async fault => {
  const f = fixture(fault)
  await expectRejectionToThrow(runLocalUnit(f.binding, join(f.root, 'tree'), f.evidence, f.io))
  expect(f.calls.some(c => /cleanup-(stop|kill|rm|image)$/.test(c.phase))).toBe(false)
  expect(f.present()).toBe(true)
  assertNoLeak({ calls: f.calls, inspections: f.inspections })
})

test('recorded local Unit recovery uses TERM/grace, KILL fallback, join and confirmed removal', async () => {
  const f = fixture('stop-stuck'); f.start()
  const owner = { run: f.binding.run, name: f.name, kind: 'unit' as const }
  expect(await retireLocalUnit(owner, f.io)).toEqual({ name: f.name, id: f.id, state: 'removed' })
  expect(f.calls.map(c => c.phase)).toEqual(['cleanup-find', 'cleanup-stop', 'cleanup-kill', 'cleanup-wait', 'cleanup-rm', 'cleanup-confirm'])
  expect(f.calls.find(c => c.phase === 'cleanup-stop')!.argv).toEqual(['/usr/bin/docker', 'stop', '-t', '30', f.id])
  expect(f.calls.every(c => c.cleanup === true)).toBe(true)
  writeFileSync(join(f.evidence, 'recovery-unit-attach-child.json'), '{}')
  expect(recordedRecoveryFiles(f.evidence)).toEqual([join(f.evidence, 'recovery-unit-attach-child.json')])
  assertNoLeak({ calls: f.calls, inspections: f.inspections })
})
