import { afterEach, describe, expect, test } from 'bun:test'
import { sameRecoveryProcess, retireProcessGroup, type KernelProcess } from './release-acceptance/test2/release-recovery.ts'
import * as suite from './release-acceptance/test2/release-suite.ts'
import * as checks from '../ci-live/checks/release-pair-checks.ts'
import * as native from '../docker/live/release-pair-native.ts'
import { ContainerRun } from '../ci-live/runtime/container-run.ts'
import { assertNoLeak, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { retainedPack } from '../ci-live/lib/retained-pack.ts'
import { admitPair, digest, pairCredit, PAIR_CASES, verifyPairObservation, verifyPairRow, verifySuitePopulation, PAIR_ROOT,
  type PairBinding, type PairObservation } from '../ci-live/lib/release-pair.ts'
import { onceHeavyPlan, matrixPlan, localCodexExtension, discoverGateScripts, assertJobComplete } from '../scripts/real-agent-matrix.ts'
import { readdirSync } from 'node:fs'
import { nativePairFacts } from '../ci-live/lib/release-pair-native-facts.ts'
import { agentProfileFor } from '../src/agent-profiles.ts'
import { releasePairBuildRecipe, buildPairImageArgs } from '../ci-live/lib/docker.ts'
import { parseArgs } from '../ci-live/lib/args.ts'
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'

const scratch: string[] = []
function own() { const p = mkdtempSync(join(tmpdir(), 'r116-driver-')); scratch.push(p); return p }
afterEach(() => { for (const p of scratch.splice(0)) rmSync(p, { recursive: true, force: true }) })

function canonical(v: any): string {
  return Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object'
    ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v)
}
function binding(path = '/fixture/pack.tgz'): PairBinding {
  const h = digest('fixture'), now = Date.now()
  const b: PairBinding = { schema: 'r116-release-pair-binding-v1', run: 'offline-pair-fixture',
    source: { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }, release: { commit: 'c'.repeat(40), tree: 'd'.repeat(40), version: '0.20.1', receiptSha256: h },
    c: { lineage: '/fixture/lineage', selectionSha256: h, job: 'j20300101000000-f1c7ed', commit: 'a'.repeat(40), submittedAt: new Date(now - 1000).toISOString() },
    pack: { path, sha256: digest('retained bytes') }, suite: { path: '/fixture/evidence/suite.json', sha256: h },
    endpoint: { profileSha256: h, capsuleSha256: h }, models: { codex: 'gpt-6.1-sol', claude: 'azure/anthropic/claude-opus-5-5', claudeBaseUrl: 'https://inference-api.nvidia.com' },
    admission: { reference: 'OFFLINE FIXTURE MI approval record', windowStart: new Date(now - 60_000).toISOString(), windowEnd: new Date(now + 3600_000).toISOString(), recoveryAfterWindowEnd: true,
      argvSha256: { prepare: h, start: h, collect: h, stop: h }, authorities: {} as any,
      cost: { owner: 'pgm', monitorReference: 'OFFLINE FIXTURE pgm monitor record', hourlyStopUsd: 30, accountWindowMinutes: 30 },
      context: { callLimit: 16, timeoutMs: 2000, outputBytes: 4096, automaticRetry: false } } }
  const a = b.admission
  const values: Record<string, unknown> = {
    semantics: { ...Object.fromEntries([...Array.from({ length: 10 }, (_, i) => `S${i + 1}`), 'T2_heavy_tmpdir_irrelevant', 'T3_ci_cwd_equal'].map(n => [n, true])),
      profileSha256: h, sourceCommit: b.release.commit, client_version: 'fixture-version' },
    current_facts: { client_version: 'fixture-version', client_sha256: h, socket: '/fixture/docker.sock', run_bound: true, run: b.run },
    client: { path: '/usr/bin/docker', sha256: h, version: 'fixture-version' }, socket: { path: '/fixture/docker.sock' },
    interpreter: { path: '/fixture/python', sha256: h }, capsule_trust: Object.fromEntries(['current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission'].map(k => [k, { [h]: {} }])),
    admission: { profile: 'release-pair', run: b.run, source: b.source, release: b.release, c: b.c, pack: b.pack,
      reference: a.reference, windowStart: a.windowStart, windowEnd: a.windowEnd, recoveryAfterWindowEnd: a.recoveryAfterWindowEnd, argvSha256: a.argvSha256 } }
  for (const [kind, value] of Object.entries(values)) (a.authorities as any)[kind] = { state: 'SEALED', value, recordSha256: digest(canonical(value)) }
  return b
}
function observation(b: PairBinding, agent: 'codex' | 'claude' = 'codex'): PairObservation {
  const letter = agent === 'codex' ? 'a' : 'b', model = b.models[agent]
  return { producer: 'FAKE_DEPENDENCIES', agent, model, provider: agent === 'codex' ? 'codex-login' : 'inferencehub-api', apiOnly: true,
    row: { instance_id: 'cscb_persona_' + letter, agent, state: 'waiting', started_at: '2030-01-01T00:00:00Z', session_id: agent + '-session',
      cwd: '/home/testuser/cscb-live/' + letter, labels: { service: 'cscb', persona: 'persona_' + letter, model: digest(model),
        cscb_server: digest('/home/testuser/.config/claude-slack-channel-bots').slice(0, 12), config_dir: digest(PAIR_ROOT + '/' + agent + '-home').slice(0, 12) } },
    input: { channel: 'CONE', ts: '1900000000.000001', user: 'UHUMAN', received: true, durable: true, nonce: 'fixture-secret' },
    reply: { channel: 'CONE', ts: '1900000001.000001', thread: '1900000000.000001', user: 'UBOT', bot: 'BBOT', text: 'fixture-secret', nativeTool: true, count: 1 },
    usage: 12, transcriptSha256: digest('native'), journalSha256: digest('journal') }
}

test('admission binds release, submitted C, provider, window, exact argv and endpoint proof', () => {
  const b = binding(); admitPair(b, Date.now()) // Submitted C has no green authority prerequisite.
  for (const change of [
    (x: PairBinding) => { x.release.version = '0.20.0' as any },
    (x: PairBinding) => { x.c.commit = 'f'.repeat(40) },
    (x: PairBinding) => { x.models.claudeBaseUrl = 'https://other.invalid' },
    (x: PairBinding) => { delete (x as any).admission },
    (x: PairBinding) => { x.admission.windowEnd = new Date(Date.now() - 100).toISOString() },
    (x: PairBinding) => { x.admission.authorities.current_facts.value = { run_bound: true } },
  ]) { const x = structuredClone(b); change(x); expect(() => admitPair(x, Date.now())).toThrow() }
  expect(() => admitPair(b, Date.now(), 'start', ['wrong', 'argv'])).toThrow('PAIR_ARGV')
  assertNoLeak(b)
})

test('prepare validates future permission without admitting early start or expired prepare', () => {
  const b = binding(), now = Date.now()
  function window(start: number, end: number) {
    b.admission.windowStart = new Date(start).toISOString()
    b.admission.windowEnd = new Date(end).toISOString()
    const record = b.admission.authorities.admission
    Object.assign(record.value as object, { windowStart: b.admission.windowStart, windowEnd: b.admission.windowEnd,
      recoveryAfterWindowEnd: b.admission.recoveryAfterWindowEnd })
    record.recordSha256 = digest(canonical(record.value))
  }
  window(now + 60_000, now + 120_000)
  expect(() => admitPair(b, now, 'prepare')).not.toThrow()
  expect(() => admitPair(b, now, 'start')).toThrow('PAIR_WINDOW')
  window(now - 60_000, now)
  expect(() => admitPair(b, now, 'prepare')).toThrow('PAIR_WINDOW')
  expect(() => admitPair(b, now, 'start')).toThrow('PAIR_WINDOW')
  for (const verb of ['collect', 'stop'] as const) expect(() => admitPair(b, now, verb)).not.toThrow()
})

test('actual admission preserves named approval/monitor records and keeps fingerprints separate', () => {
  const reseal = (b: PairBinding) => {
    const record = b.admission.authorities.admission
    const value = record.value as { reference: string; argvSha256: typeof b.admission.argvSha256 }
    value.reference = b.admission.reference
    value.argvSha256 = b.admission.argvSha256
    record.recordSha256 = digest(canonical(record.value))
  }
  for (const reference of ['OFFLINE FIXTURE MI review R116/approval-7', 'https://example.invalid/records/MI-approval-7', 'Record ' + 'a'.repeat(64)]) {
    const b = binding(); b.admission.reference = reference
    b.admission.cost.monitorReference = 'OFFLINE FIXTURE pgm monitor/account-9'; reseal(b)
    admitPair(b, Date.now())
    expect((b.admission.authorities.admission.value as any).reference).toBe(reference)
  }
  for (const value of ['', ' ', ' padded', 'padded ', 'two\nlines', 'two\rlines', 'nul\0record',
    'a'.repeat(40), 'b'.repeat(64), 'C'.repeat(64), 'x'.repeat(1025), 'é'.repeat(513)]) {
    for (const field of ['reference', 'monitorReference'] as const) {
      const b = binding()
      if (field === 'reference') b.admission.reference = value
      else b.admission.cost.monitorReference = value
      reseal(b)
      expect(() => admitPair(b, Date.now())).toThrow(field === 'reference' ? 'PAIR_ADMISSION' : 'PAIR_COST_MONITOR')
    }
  }
  const argv = binding(); argv.admission.argvSha256.collect = 'OFFLINE named record'; reseal(argv)
  expect(() => admitPair(argv, Date.now())).toThrow('PAIR_ARGV')
  const record = binding(); record.admission.authorities.admission.recordSha256 = 'OFFLINE named record'
  expect(() => admitPair(record, Date.now())).toThrow('PAIR_AUTHORITY:admission')
})

test('native/Slack observations discriminate identity, peer, provider, retained session and correlation', () => {
  const b = binding(), original = observation(b)
  const expected = { agent: 'codex' as const, channel: 'CONE', ts: original.input.ts, user: 'UHUMAN', botUser: 'UBOT', botId: 'BBOT', nonce: 'fixture-secret', initial: original.row }
  expect(verifyPairObservation(b, original, expected)).toBe('FAKE_NO_CREDIT')
  for (const change of [
    (x: PairObservation) => { x.row.instance_id = 'foreign' }, (x: PairObservation) => { x.row.started_at = '2031-01-01T00:00:00Z' },
    (x: PairObservation) => { x.row.session_id = 'new-session' }, (x: PairObservation) => { x.row.labels!.model = 'wrong' },
    (x: PairObservation) => { x.provider = 'inferencehub-api' }, (x: PairObservation) => { x.apiOnly = false },
    (x: PairObservation) => { x.reply.user = 'UOTHER' }, (x: PairObservation) => { x.reply.bot = 'BOTHER' },
    (x: PairObservation) => { x.reply.count = 2 }, (x: PairObservation) => { x.reply.thread = '1900000002.000001' },
    (x: PairObservation) => { x.reply.text = 'wrong' }, (x: PairObservation) => { x.reply.nativeTool = false },
    (x: PairObservation) => { x.input.received = false }, (x: PairObservation) => { x.input.durable = false },
    (x: PairObservation) => { x.usage = 0 }, (x: PairObservation) => { x.transcriptSha256 = 'wrong' },
  ]) { const x = structuredClone(original); change(x); expect(() => verifyPairObservation(b, x, expected)).toThrow() }
  const observations = Array.from({ length: 3 }, () => [observation(b), observation(b, 'claude')]).flat()
  const cleanup = { stopped: true, scanned: true, retired: true, credentialsClosed: true, hostUnchanged: true }
  expect(pairCredit('REAL_RUNNER', observations, cleanup, PAIR_CASES)).toBe('FAKE_NO_CREDIT')
  expect(() => pairCredit('REAL_RUNNER', observations, cleanup, Array.from({ length: 11 }, (_, i) => 'invented-' + i))).toThrow()
  expect(() => pairCredit('REAL_RUNNER', observations, { ...cleanup, retired: false }, PAIR_CASES)).toThrow()
  expect(() => pairCredit('REAL_RUNNER', observations.slice(1), cleanup, PAIR_CASES)).toThrow()
  verifySuitePopulation(['one', 'two'], [{ fileName: 'one', result: 'pass' }, { fileName: 'two', result: 'pass' }])
  expect(() => verifySuitePopulation(['one', 'two'], [{ fileName: 'one', result: 'pass' }])).toThrow()
  expect(() => verifySuitePopulation(['one'], [{ fileName: 'one', result: 'skip' }])).toThrow()
  assertNoLeak({ b, observations, cleanup })
})

test('installed native record parsers plus durable delivery and native reply/usage prove the same message', () => {
  for (const agent of ['codex', 'claude'] as const) {
    const b = binding(), o = observation(b, agent), e = { ...o.input, model: o.model, agent }
    const text = `<channel chat_id="${e.channel}" ts="${e.ts}" user_id="${e.user}">message</channel>`
    const reply = { chat_id: e.channel, thread_ts: e.ts, text: e.nonce }
    const records = agent === 'codex' ? [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
      { type: 'turn_context', payload: { model: e.model } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { output_tokens: 12 } } } },
      { type: 'response_item', payload: { type: 'function_call', name: 'mcp__slack__reply', arguments: JSON.stringify(reply) } },
    ] : [{ type: 'user', message: { content: text } }, { type: 'assistant', message: { model: e.model,
      usage: { output_tokens: 12 }, content: [{ type: 'tool_use', name: 'mcp__slack__reply', input: reply }] } }]
    const journal = [{ kind: 'accepted', source: 'slack', key: { chat_id: e.channel, ts: e.ts }, user: e.user, seq: 1 }, { kind: 'delivered', seq: 1 }]
    const raw = records.map(r => JSON.stringify(r)).join('\n') + '\n', j = journal.map(r => JSON.stringify(r)).join('\n') + '\n'
    const parse = agentProfileFor(agent).deliveryTranscript.parseRecord
    const facts = nativePairFacts(raw, j, parse, e)
    expect(facts).toMatchObject({ received: true, durable: true, model: true, nativeTool: true, usage: 12 })
    expect(nativePairFacts(raw, JSON.stringify(journal[0]) + '\n', parse, e).durable).toBe(false)
    expect(nativePairFacts(raw, j, parse, { ...e, ts: '1900000009.000001' }).received).toBe(false)
    expect(nativePairFacts(raw, j, parse, { ...e, model: 'wrong' }).model).toBe(false)
    expect(nativePairFacts(raw, j, parse, { ...e, nonce: 'wrong' }).nativeTool).toBe(false)
    expect(() => nativePairFacts(raw.trimEnd(), j, parse, e)).toThrow()
    assertNoLeak({ records, journal, facts })
  }
})

test('R116 Python producer, explicit-Source, concurrent collection and Unit controls (FAKE)', () => {
  const root = own(), home = join(root, 'home'); mkdirSync(home)
  const observed = spawnSync('/usr/bin/python3', ['-I', '-S', '-B', join(import.meta.dir, 'release-acceptance/r116-controls.py'),
    join(import.meta.dir, 'release-acceptance'), root], { env: hostSafeChildEnv(home, { tools: ['git'] }), encoding: 'utf8', timeout: 120_000 })
  assertNoLeak({ stdout: observed.stdout, stderr: observed.stderr, error: observed.error })
  expect({ exit: observed.status, output: observed.stderr }).toEqual({ exit: 0, output: expect.stringContaining('\nOK\n') })
}, 130_000)

test('retained pack adoption rechecks bytes, path and custody without npm', () => {
  const root = own(), packDir = join(root, 'pack'); mkdirSync(packDir, { mode: 0o700 })
  const path = join(packDir, 'fixture-0.20.1.tgz'); writeFileSync(path, 'retained bytes', { mode: 0o444 })
  const pack = retainedPack(path, digest('retained bytes')); pack.check()
  const run = new ContainerRun(async () => { throw new Error('unexpected host effect') }, { info() {}, error() {} } as any,
    'fixture', root, undefined, join(root, 'login'))
  const adopted = run.adoptPack({ path, sha256: digest('retained bytes'), version: '0.20.1', commit: 'a'.repeat(40) })
  expect(adopted.tarball).toBe(path); adopted.remove(); expect(readFileSync(path, 'utf8')).toBe('retained bytes')
  expect(() => run.adoptPack({ path, sha256: '0'.repeat(64), version: '0.20.1', commit: 'a'.repeat(40) })).toThrow()
  expect(() => pack.check(path + '-other')).toThrow()
  chmodSync(path, 0o600); writeFileSync(path, 'replaced bytes'); chmodSync(path, 0o444)
  expect(() => pack.check()).toThrow()
  assertNoLeak({ adopted: { version: adopted.version, commit: adopted.commit }, path })
})

test('actual entrypoint keeps release API key and approval suffix out of config; ordinary compatibility remains', () => {
  const block = readFileSync(join(import.meta.dir, '../docker/live/entrypoint.sh'), 'utf8').split("<<'PY'\n")[1]!.split('\nPY')[0]!
  const key = fakeToken('', 'release-api-transport')
  for (const release of ['1', '0']) {
    const home = own(); mkdirSync(join(home, '.claude'))
    const observed = spawnSync('/usr/bin/python3', ['-I', '-S', '-B', '-c', block, home], {
      env: hostSafeChildEnv(home, { tools: [], extras: { ANTHROPIC_API_KEY: key, CSCB_LIVE_RELEASE_PAIR: release } }),
      encoding: 'utf8', timeout: 5000,
    })
    expect(observed.status).toBe(0)
    const raw = readFileSync(join(home, '.claude.json'), 'utf8'), config = JSON.parse(raw)
    const settings = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'))
    if (release === '1') {
      expect(raw.includes(key)).toBe(false); expect(raw.includes(key.slice(-20))).toBe(false)
      expect(config.apiKey).toBeUndefined(); expect(config.customApiKeyResponses).toBeUndefined()
      expect(settings.apiKeyHelper).toBe('/opt/cscb-live/release-api-key-helper.sh')
      assertNoLeak(writtenFile(home))
    } else {
      expect(config.apiKey === key).toBe(true)
      expect(config.customApiKeyResponses.approved[0] === key.slice(-20)).toBe(true)
      expect(settings.apiKeyHelper).toBeUndefined()
    }
    assertNoLeak({ stdout: observed.stdout, stderr: observed.stderr, release, result: observed.status })
  }
})

test('actual ContainerRun uses safe image/ownership projections and supported absence', async () => {
  for (const fault of ['absent', 'ours', 'foreign', 'wrapper', 'different-id', 'bad-ps']) {
    const calls: string[][] = [], logs: string[] = [], id = 'a'.repeat(64)
    let removed = false
    const spawn = async (argv: string[]) => {
      calls.push(argv)
      if (argv.includes('info')) return { code: 0, stdout: '29', stderr: '' }
      if (argv.includes('image') && argv.includes('inspect')) return { code: 0, stdout: 'sha256:' + id + '\n', stderr: '' }
      if (argv.includes('ps')) return { code: 0, stdout: removed || fault === 'absent' ? '' : fault === 'bad-ps' ? 'not-id' : id, stderr: '' }
      if (argv.includes('container') && argv.includes('inspect')) return fault === 'wrapper' ? { code: 3, stdout: '', stderr: 'refused' }
        : { code: 0, stdout: JSON.stringify([{ Id: fault === 'different-id' ? 'b'.repeat(64) : id,
          Config: { Labels: { 'cscb-live': '1', 'cscb-live-owner': String(process.pid + (fault === 'foreign' ? 1 : 0)) } } }]), stderr: '' }
      if (argv.includes('rm')) { removed = true; return { code: 0, stdout: '', stderr: '' } }
      throw new Error('unexpected fake argv')
    }
    const run = new ContainerRun(spawn as any, { info: (s: string) => logs.push(s), error: (s: string) => logs.push(s) } as any,
      'fixture', own(), undefined, join(tmpdir(), 'nonexistent-r116-login'))
    await run.assertDocker()
    expect(await run.remove()).toBe(['ours', 'absent'].includes(fault))
    expect(calls.filter(a => a.includes('inspect')).every(a => a[0] === 'bun' && a[1] === 'scripts/safe-docker-inspect.ts')).toBe(true)
    expect(calls.some(a => a.includes('rm'))).toBe(fault === 'ours')
    if (fault === 'absent') expect(calls.some(a => a.includes('container') && a.includes('inspect'))).toBe(false)
    assertNoLeak({ calls, logs })
  }
})

test('R116 recovery requires complete recorded kernel argv', () => {
  const record = { pid: 1234, startTicks: '54321', bootId: 'own-boot', argv: ['/usr/bin/bun', '--no-env-file', '/run/tree/scripts/ci-run.ts', 'run-id'] }
  const actual = { ...record, state: 'S' }
  expect(sameRecoveryProcess(record, actual)).toBe(true)
  for (const argv of [['/other/bun', ...record.argv.slice(1)], [...record.argv, 'planted'], record.argv.slice(1)]) {
    expect(sameRecoveryProcess(record, { ...actual, argv })).toBe(false)
  }
  expect(sameRecoveryProcess(record, { ...actual, bootId: 'another' })).toBe(false)
  expect(sameRecoveryProcess(record, { ...actual, startTicks: 'different' })).toBe(false)
  expect(sameRecoveryProcess(record, { ...actual, state: 'Z' })).toBe(false)
  assertNoLeak({ record, actual })
})

test('window budget ends long phases; owned TERM/KILL grace joins detached children', async () => {
  expect(suite.childBudget(60_000, 2000, 1000)).toBe(1000)
  expect(suite.childBudget(500, 2000, 1000)).toBe(500)
  expect(() => suite.childBudget(60_000, 1000, 1000)).toThrow('PAIR_WINDOW')
  const record: KernelProcess = { pid: 1001, bootId: 'owned-boot', startTicks: '100', argv: ['/own/bun', '--no-env-file', 'test'], state: 'S' }
  for (const planted of [false, true]) {
    let now = 0, members = [record, { ...record, pid: 1002, startTicks: '101', argv: ['/own/test-child'] }]
    const signals: any[] = []
    const end = retireProcessGroup(record, {
      now: () => now, sleep: async ms => { now += ms }, members: () => members,
      signal: (pid, sig) => {
        signals.push([pid, sig])
        if (sig === 'SIGTERM') {
          members = members.filter(m => m.pid !== record.pid) // leader exits, detached child ignores TERM
          if (planted) members = members.map(m => ({ ...m, argv: [...m.argv, 'planted'] }))
        } else members = members.filter(m => m.pid !== pid)
      },
    })
    if (planted) { await expectRejectionToThrow(end, 'PAIR_GROUP_CHILD_IDENTITY'); expect(signals).toEqual([[-1001, 'SIGTERM']]) }
    else { await end; expect(now).toBe(30_000); expect(signals).toEqual([[-1001, 'SIGTERM'], [1002, 'SIGKILL']]); expect(members).toEqual([]) }
    assertNoLeak({ record, signals, members })
  }
})

test('R116 implementations are import safe', () => {
  expect(typeof suite.fullSuite).toBe('function')
  expect(typeof checks.createReleasePairService).toBe('function')
  expect(typeof native.createPairNative).toBe('function')
  expect(typeof ContainerRun).toBe('function')
  assertNoLeak({ imported: true })
})

test('dedicated actual class builds from verified base AD without resolving or copying a host AD', async () => {
  const original = readFileSync(join(import.meta.dir, '../docker/Dockerfile.live'), 'utf8')
  const recipe = releasePairBuildRecipe(original)
  expect(recipe).not.toContain('COPY --from=agent-director-bin')
  expect(recipe).toContain('/opt/agent-director/check/ad-client-check.sh --client')
  expect(() => releasePairBuildRecipe(original + original)).toThrow()
  expect(() => releasePairBuildRecipe(original.replace('COPY --from=agent-director-bin', '# missing'))).toThrow()
  expect(buildPairImageArgs({ repoRoot: '/fixture', uid: 1000, gid: 1000 })).not.toContain('--build-context')
  expect(() => parseArgs(['--release-pair', '/fixture/binding', '--agent-director-binary', '/host/ad'])).toThrow()
  const calls: string[][] = [], root = own(), logs: string[] = []
  const run = new ContainerRun(async argv => {
    calls.push([...argv])
    expect(argv[0]).toBe('docker'); expect(argv[1]).toBe('build')
    const staged = readFileSync(argv[argv.indexOf('-f') + 1]!, 'utf8')
    expect(staged).toBe(recipe)
    expect(argv).not.toContain('--build-context')
    return { code: 0, stdout: '', stderr: '', timedOut: false }
  }, { info: (s: string) => logs.push(s), error: (s: string) => logs.push(s) } as any,
  'offlinefixture', join(import.meta.dir, '..'), undefined, join(root, 'unused-login'))
  run.agentDirectorBinary = () => { throw new Error('host AD discovery forbidden') }
  await run.buildPairImage()
  expect(calls.length).toBe(1)
  assertNoLeak({ calls, logs })
})

test('HOST invariant gets the exact verified base core as a temporary contained input; changed core refuses', async () => {
  for (const fault of ['none', 'wrong-core', 'failed-export'] as const) {
    const root = own(), repo = join(root, 'repo'); mkdirSync(join(repo, 'docker'), { recursive: true })
    const bytes = Buffer.from('FAKE public core; never executed')
    writeFileSync(join(repo, 'docker/Dockerfile.test.base'), 'ARG AD_SHA256=' + digest(bytes) + '\n')
    const calls: string[][] = []
    const run = new ContainerRun(async argv => {
      calls.push([...argv])
      return { code: fault === 'failed-export' ? 1 : 0, stdout: (fault === 'wrong-core' ? Buffer.from('wrong') : bytes).toString('base64') + '\n', stderr: '', timedOut: false }
    }, { info() {}, error() {} } as any, 'fixture', repo, undefined, join(root, 'unused-login'))
    run.agentDirectorBinary = () => { throw new Error('no host AD discovery') }
    if (fault === 'none') {
      const core = await run.pairHostReader(); core.check()
      expect(core.sha256).toBe(digest(bytes))
      expect(readFileSync(core.path)).toEqual(bytes)
      writeFileSync(core.path, 'changed')
      expect(() => core.check()).toThrow('PAIR_BASE_CORE_CHANGED')
      run.removeProbe()
    } else await expectRejectionToThrow(run.pairHostReader(), fault === 'wrong-core' ? 'PAIR_BASE_CORE_CHANGED' : 'PAIR_BASE_CORE_EXPORT')
    expect(calls.length).toBe(1)
    expect(calls[0]).toContain('/opt/agent-director/bin/agent-director')
    expect(calls[0]).toContain('/usr/bin/base64')
    expect(calls[0]).not.toContain('--env')
    assertNoLeak({ calls, fault })
  }
})

test('tiny actual Bun JUnit reporter output satisfies the same full-Unit parser', () => {
  const root = own(), repo = join(root, 'repo'), home = join(root, 'home'), evidence = join(root, 'evidence')
  mkdirSync(repo); mkdirSync(home); mkdirSync(evidence)
  writeFileSync(join(repo, 'example.test.ts'), "import { describe, test, expect } from 'bun:test'; describe('outer group', () => { test('actual reporter compatibility', () => expect(1 + 1).toBe(2)) });\n")
  const argv = ['--no-env-file', 'test', '--reporter=junit', '--reporter-outfile=' + join(evidence, 'unit.xml')]
  const observed = spawnSync(process.execPath, argv, { cwd: repo, env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: 5000 })
  assertNoLeak({ stdout: observed.stdout, stderr: observed.stderr, error: observed.error })
  expect(observed.status).toBe(0)
  writeFileSync(join(evidence, 'unit.log'), observed.stdout + observed.stderr)
  const rows = { 'unit.intent.json': { argv: ['bun', ...argv] }, 'unit.exit.json': { code: observed.status },
    'typecheck.intent.json': { argv: ['bun', '--no-env-file', 'run', 'typecheck'] }, 'typecheck.exit.json': { code: 0 },
    'mock-guard.intent.json': { argv: ['bun', '--no-env-file', 'run', 'check:mocks'] }, 'mock-guard.exit.json': { code: 0 } }
  for (const [name, data] of Object.entries(rows)) writeFileSync(join(evidence, name), JSON.stringify(data))
  const script = `import importlib.util,json,sys,pathlib\np=pathlib.Path(sys.argv[1]);s=importlib.util.spec_from_file_location('evidence',sys.argv[2]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nprint(json.dumps(m.unit_proof(lambda n:(p/n).read_bytes(),{'example.test.ts':{}},{'skip_titles':[]})))\n`
  const parsed = spawnSync('/usr/bin/python3', ['-I', '-S', '-B', '-c', script, evidence, join(import.meta.dir, 'release-acceptance/release-evidence.py')], {
    env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: 5000,
  })
  assertNoLeak({ stdout: parsed.stdout, stderr: parsed.stderr, error: parsed.error })
  expect({ status: parsed.status, stderr: parsed.stderr }).toEqual({ status: 0, stderr: '' })
  expect(JSON.parse(parsed.stdout)).toMatchObject({ classification: 'UNFILTERED_FULL_UNIT', tests: 1, files: ['example.test.ts'], failures: 0 })
})

test('actual pair service stages the existing bridge, correlates six messages, restarts, resumes and closes (FAKE)', async () => {
  const root = own(), packDir = join(root, 'pack'); mkdirSync(packDir, { mode: 0o700 })
  const path = join(packDir, 'fixture-0.20.1.tgz'); writeFileSync(path, 'retained bytes', { mode: 0o444 })
  const b = binding(path), events: any[] = [], retained: any[] = [], posts: any[] = []
  let finishDriver: (r: any) => void = () => {}, closed = false
  const secrets = new Map<string, string>()
  const ids = { aHome: 'CONE', coordination: 'CTWO', humanUserId: 'UHUMAN',
    bots: { a: { userId: 'UCODEX', botId: 'BCODEX' }, b: { userId: 'UCLAUDE', botId: 'BCLAUDE' } } }
  const container = {
    async writeFile(path: string) { events.push(['write', path]) },
    async exec(argv: string[], options?: any): Promise<any> {
      events.push(argv)
      const phase = argv.at(-1)
      const ok = (value: any = undefined) => ({ code: 0, stdout: value === undefined ? '' : JSON.stringify(value), stderr: '', timedOut: false })
      if (phase === 'serve') return new Promise(resolve => { finishDriver = resolve })
      if (phase === 'pair-prepare') return ok({ codex: observation(b).row, claude: observation(b, 'claude').row })
      if (phase === 'pair-restart' || phase === 'pair-resume') return ok({ serverRestarted: true, retainedSessions: true })
      if (phase === 'pair-observe') {
        const request = JSON.parse(options.stdin), o = observation(b, request.agent)
        o.input = { ...request.message, durable: true, received: true }
        o.reply = { ...request.reply, nativeTool: true }
        return ok(o)
      }
      if (phase === 'pair-close') return ok({ stopped: true, credentialsClosed: true, scanned: { complete: true, violations: 0 } })
      if (phase === 'seal') { finishDriver(ok()); return ok({ sealed: true }) }
      return ok()
    },
  }
  const service = checks.createReleasePairService({ binding: b, source: () => '// fake staged input', refresh() {}, secrets: () => [],
    retain: (name, value) => retained.push({ name, value }),
    connect: async (_cancel, allow) => {
      expect(allow(PAIR_ROOT + '/codex-home')).toBe(true)
      expect(allow(PAIR_ROOT + '/codex-home')).toBe(false)
      return { async close() { closed = true }, handoffs: () => ({ active: false, finished: [PAIR_ROOT + '/codex-home'] }) } as any
    } })
  const human = {
    async post(channel: string, text: string) {
      const match = text.match(/conversation: ([^. ]+)\./)
      if (match) secrets.set(channel, match[1]!)
      const ts = `1900000000.${String(posts.length + 1).padStart(6, '0')}`
      posts.push({ channel, text, ts }); return ts
    },
    async waitForBotMessage(channel: string, bot: any, ts: string) {
      return { ts: `1900000001.${ts.split('.')[1]}`, thread_ts: ts, user: bot.userId, bot_id: bot.botId, text: secrets.get(channel) }
    },
    async everythingAfter(channel: string, ts: string) {
      const bot = ids.bots[channel === ids.aHome ? 'a' : 'b']
      return [await this.waitForBotMessage(channel, bot, ts)]
    },
  }
  const result = await service.check.run({ container, ids, human, clock: { sleep: async () => {}, now: Date.now } } as any)
  expect(result.status).toBe('PASS'); expect(posts.length).toBe(6); expect(closed).toBe(true)
  expect(service.observations.length).toBe(6)
  expect(events.some(e => e.at(-1) === 'pair-restart')).toBe(true)
  expect(events.some(e => e.at(-1) === 'pair-resume')).toBe(true)
  const cleanup = { ...service.closedFacts, retired: true, hostUnchanged: true }
  expect(pairCredit('REAL_RUNNER', service.observations, cleanup, PAIR_CASES)).toBe('FAKE_NO_CREDIT')
  expect(retained.find(r => r.name === 'release-pair-complete.json').value.producer).toBe('FAKE_DEPENDENCIES')
  const final = join(root, 'final'); mkdirSync(final)
  checks.writePairFinal(b, service, ['HOST', 'teardown', 'release-pair', 'RP-02'].map(id => ({ id, status: 'PASS' })), final)
  expect(JSON.parse(readFileSync(join(final, 'release-pair-final.json'), 'utf8'))).toMatchObject({ producer: 'FAKE_DEPENDENCIES', outcome: 'FAKE_NO_CREDIT' })
  expect(posts.slice(2).every(p => !p.text.includes(secrets.get(p.channel)!))).toBe(true)
  assertNoLeak({ events, retained, posts, result })
})

test('once-heavy removes repeat trials and preserves every version/script/model variant and original validators', () => {
  const repo = join(import.meta.dir, '..'), integration = readdirSync(join(repo, 'tests/integration')), names = readdirSync(join(repo, 'tests/real-agent'))
  const jobs = matrixPlan('2.1.999', discoverGateScripts(integration), names), extension = localCodexExtension(names)
  const once = onceHeavyPlan(jobs, [extension])
  const variants = (rows: any[]) => rows.map(j => [j.version, j.runtimeLatest, [...new Set(j.invocations.map((i: any) => `${i.script}:${i.model}`))]])
  expect(variants(once.jobs)).toEqual(variants(jobs))
  expect(once.localAgents[0]!.invocations.length).toBe(5)
  expect(extension.invocations.length).toBe(15)
  expect(once.jobs.every(j => j.invocations.every(i => i.trial === 1))).toBe(true)
  for (const job of once.jobs) {
    const rows = job.invocations.map(i => ({ script: i.script, trial: i.trial, version: job.version, model: 'fixture-model', exit: 0, reported: true, duplicates: 0, tokens: null }))
    assertJobComplete(job, rows, 'fixture-model', 'fixture-model')
    expect(() => assertJobComplete(job, rows.slice(1), 'fixture-model', 'fixture-model')).toThrow()
    expect(() => assertJobComplete(job, rows.map((r, i) => i ? r : { ...r, exit: 1 }), 'fixture-model', 'fixture-model')).toThrow()
  }
  const population = suite.completeIntegrationScripts(repo)
  expect(population).toContain('test-78-fmk-real-codex-bot.sh')
  expect(() => suite.uniquePassingScripts([{ script: 'test-2-fixture.sh', result: 'pass' }, { script: 'test-2-fixture.sh', result: 'pass' }])).toThrow()
  assertNoLeak({ once, population })
})
