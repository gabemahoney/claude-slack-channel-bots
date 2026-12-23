/** Heavy coordinator contracts, driven with fake fetch, streams and children.
 * No Docker, agent, agent-director, tmux or model call runs on the host.
 */
import { expectRejection } from './test-helpers/promise-assertions.ts'
import { isDeepStrictEqual } from 'node:util'
import * as matrixFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  AI_CRITERIA, GATE_SLUGS, HEAVY_SCRIPTS, MATRIX_CPUS, MATRIX_MEMORY, MATRIX_TIMEOUT_MS,
  MATRIX_VERSIONS, SCHEDULER_JOB_CONTRACT, assertJobComplete, discoverGateScripts,
  matrixDockerArgs, matrixOptions, matrixPlan, selectedClaudePlan, safeModel, parseResultLine, runMatrix,
  createCodexTrialApproval, stageMatrixInputs, CODEX_AI_CRITERIA, localCodexExtension, assertCodexJobComplete, codexMatrixDockerArgs,
  type MatrixJob, type MatrixResult, type MatrixLoginIO,
} from '../scripts/real-agent-matrix.ts'
import { MATRIX_FAILURE_SITES, MATRIX_TRIAL_LABELS, MATRIX_TRIAL_OUTCOMES, MATRIX_WITHHOLD_PATHS, matrixFailureLine, type MatrixFailure } from '../scripts/sched-lanes/collab1-remote.ts'
import { CODEX_RELEASE, CPUS_PER_SHARD, SHARD_MEMORY_CAP_BYTES, SHARD_PIDS_LIMIT } from '../scripts/ci-run.ts'
import * as ciRunner from '../scripts/ci-run.ts'
import { assertNoLeak, fakeToken, formEncodedJsonToken, writtenFile } from './test-helpers/credentials.ts'
import { makeFakeCodexHome, probeFlock, fakeAuthLines, fakeLoginDriver, fakeCodexGrant, replacePrivateLogin } from './test-helpers/ci-run.ts'
import { codexConsumers } from '../scripts/codex-auth-evidence.ts'
import { codexTrialStop } from './real-agent/codex-failure.ts'
import { codexTrialFrames, CODEX_TRIAL_STOP_WORDS } from '../scripts/codex-trial-frame.ts'
import { CODEX_VERSION, CODEX_LOGIN_TARGET, CODEX_EXTRA_MEMORY_BYTES, codexLoginContainerListArgs, isCodexScript } from '../scripts/codex-login.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { LIVE_CLAUDE_CODE_VERSION, MIN_CLAUDE_CODE_VERSION } from './test-helpers/agent-director-versions.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { decodeCodexHostConfigKeys } from '../src/codex-config-keys.ts'
import { AI_FAILURE_PREFIX } from './real-agent/ai-failure-diagnostics.ts'
import * as diagnostics from './real-agent/ai-failure-diagnostics.ts'
import * as realDebugLog from './real-agent/real-debug-log.ts'

const GATE_NUMBERS = [32, 33, 34, 35, 36, 37, 38, 39, 40, 71] as const
const gateNames = () => GATE_SLUGS.map((slug, i) => `test-${GATE_NUMBERS[i]}-fmk-real-${slug}.sh`)
const memoryGate = 'integration/test-71-fmk-real-memory.sh'
const heavyNames = () => [...HEAVY_SCRIPTS, ...AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)]
const codexNames = () => CODEX_AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`)
const codexExtension = () => localCodexExtension(codexNames())
const codexModel = 'test/model:1'
const codexNative = { imageId: 'sha256:' + 'a'.repeat(64), install: CODEX_RELEASE }
const releaseLine = JSON.stringify(CODEX_RELEASE)
const trialNative = `recorded: codex-native ${releaseLine}`
const jobNative = `recorded: native Codex ${releaseLine}`
function codexLog(rows = codexResults()): string {
  return [jobNative, ...rows.flatMap(row => [trialNative, ...fakeAuthLines(row.script, row.trial), resultLine(row)]), ''].join('\n')
}
function codexResults(): MatrixResult[] {
  return codexExtension().invocations.map(i => ({ script: i.script, trial: i.trial, version: CODEX_VERSION, codexNative, model: codexModel, agent: 'codex', completed: true, exit: 0, reported: true, duplicates: 0, tokens: { input: 7, output: 3, cache_read: 5, cache_creation: 1 } }))
}
const gates = () => discoverGateScripts(gateNames())
const plan = (latest = '2.1.999') => matrixPlan(latest, gates(), heavyNames())
const model = 'claude-opus-5-5'
const opus = model

function resultsFor(job: MatrixJob, defaultModel = model, aiModel = defaultModel): MatrixResult[] {
  return job.invocations.map(i => ({ script: i.script, trial: i.trial, version: job.version,
    model: i.model === 'opus' ? aiModel : defaultModel, exit: 0, reported: true, duplicates: 2,
    tokens: { input: 7, output: 3, cache_read: 5, cache_creation: 1 } }))
}
const resultLine = (result: unknown) => `real-agent-result: ${JSON.stringify(result)}`
function jobForArgv(argv: string[]): MatrixJob {
  const imageAt = argv.findIndex(a => a.startsWith('cscb-real-agent:'))
  const version = argv[imageAt + 1]!
  return plan(version)[Number(argv[imageAt + 2]) === 1 ? 2 : MATRIX_VERSIONS.indexOf(version as typeof MATRIX_VERSIONS[number])]!
}

describe('heavy planning and result validation', () => {
  test('explicit Claude versions require every qualified scenario at three trials per version', () => {
    const jobs = selectedClaudePlan(['2.1.304', MIN_CLAUDE_CODE_VERSION], gates(), heavyNames())
    expect(jobs.map(j => j.version)).toEqual(['2.1.304', MIN_CLAUDE_CODE_VERSION])
    for (const job of jobs) {
      expect(job.runtimeLatest).toBe(false)
      expect(job.invocations).toHaveLength(job.version === MIN_CLAUDE_CODE_VERSION ? 78 : 81)
      expect(job.invocations.filter(i => i.script === memoryGate)).toEqual([1, 2, 3].map(trial => ({ script: memoryGate, trial, model: 'default' })))
      for (const script of [...gates(), ...heavyNames().map(n => `real-agent/${n}`)]) {
        expect(job.invocations.filter(i => i.script === script).map(i => i.trial)).toEqual(
          job.version === MIN_CLAUDE_CODE_VERSION && script === 'real-agent/test-107-fmk-real-legacy-input.sh' ? [] : [1, 2, 3])
      }
      const results = resultsFor(job)
      expect(() => assertJobComplete(job, results, model, model)).not.toThrow()
      expect(() => assertJobComplete(job, results.slice(1), model, model)).toThrow()
    }
  })

  test('pins the two native versions, resolves a separate runtime-latest job, and requires all gate and heavy cases', () => {
    expect(MATRIX_VERSIONS).toEqual([MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION])
    expect(AI_CRITERIA).toEqual([11, 12, 15, 20, 23, 91, 106])
    expect(HEAVY_SCRIPTS).toEqual([
      'test-101-fmk-real-busy.sh', 'test-102-fmk-real-replies.sh', 'test-103-fmk-real-latency100.sh',
      'test-104-fmk-real-idle-compact.sh', 'test-105-fmk-real-covered-current.sh',
      'test-106-fmk-real-covered-abandon.sh', 'test-107-fmk-real-legacy-input.sh',
      'test-108-fmk-real-idle-wake.sh',
      'test-109-fmk-real-burst.sh', 'test-110-fmk-real-delivery-switch.sh',
    ])
    const jobs = plan(MATRIX_VERSIONS[1])
    expect(jobs.map(j => [j.version, j.runtimeLatest])).toEqual([
      [MATRIX_VERSIONS[0], false], [MATRIX_VERSIONS[1], false], [MATRIX_VERSIONS[1], true],
    ])
    expect(jobs.map(j => j.invocations.length)).toEqual([
      GATE_SLUGS.length + HEAVY_SCRIPTS.length - 2, // no latency100 or unqualified legacy-input
      GATE_SLUGS.length + HEAVY_SCRIPTS.length + AI_CRITERIA.length * 3,
      GATE_SLUGS.length + HEAVY_SCRIPTS.length - 1, // latency100 runs once overall
    ])
    for (const job of jobs) {
      expect(job.invocations.filter(i => i.script === memoryGate)).toEqual([{ script: memoryGate, trial: 1, model: 'default' }])
      const requiredHeavy = [HEAVY_SCRIPTS[0], HEAVY_SCRIPTS[1], HEAVY_SCRIPTS[3], ...HEAVY_SCRIPTS.slice(4),
        ...(!job.runtimeLatest && job.version === MATRIX_VERSIONS[1] ? [HEAVY_SCRIPTS[2]] : [])]
      expect(job.invocations.filter(i => i.model === 'default')).toEqual([
        ...gates().map(script => ({ script, trial: 1, model: 'default' as const })),
        ...requiredHeavy.filter(name => job.version !== MIN_CLAUDE_CODE_VERSION || name !== 'test-107-fmk-real-legacy-input.sh').map(name => ({ script: `real-agent/${name}`, trial: 1, model: 'default' as const })),
      ])
    }
    jobs[0]!.invocations[0]!.trial = 3
    expect(jobs[1]!.invocations[0]!.trial).toBe(1)
  })

  test.each([MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION, '2.1.339'])(
    'only Test 107 is excluded from unqualified Claude %s across full and selected plans', version => {
      const legacy = 'real-agent/test-107-fmk-real-legacy-input.sh'
      const full = plan(version), reference = plan(LIVE_CLAUDE_CODE_VERSION)
      for (const [index, job] of full.entries()) {
        expect(job.invocations.filter(item => item.script !== legacy))
          .toEqual(reference[index]!.invocations.filter(item => item.script !== legacy))
        expect(job.invocations.filter(item => item.script === legacy)).toHaveLength(job.version === MIN_CLAUDE_CODE_VERSION ? 0 : 1)
      }
      for (const scripts of [undefined, [...HEAVY_SCRIPTS]]) {
        const [job] = selectedClaudePlan([version], gates(), heavyNames(), false, undefined, scripts)
        const [baseline] = selectedClaudePlan([LIVE_CLAUDE_CODE_VERSION], gates(), heavyNames(), false, undefined, scripts)
        expect(job!.invocations.filter(item => item.script !== legacy))
          .toEqual(baseline!.invocations.filter(item => item.script !== legacy))
        expect(job!.invocations.filter(item => item.script === legacy).map(item => item.trial))
          .toEqual(version === MIN_CLAUDE_CODE_VERSION ? [] : [1, 2, 3])
      }
      const select = (versions: string[]) => selectedClaudePlan(versions, gates(), heavyNames(), false, undefined, [legacy.slice('real-agent/'.length)])
      if (version === MIN_CLAUDE_CODE_VERSION) expect(() => select([version])).toThrow('No qualified Claude scenarios selected')
      else expect(select([MIN_CLAUDE_CODE_VERSION, version])).toEqual([{ version, runtimeLatest: false,
        invocations: [1, 2, 3].map(trial => ({ script: legacy, trial, model: 'default' })) }])
    })

  test('runs each AI criterion exactly three times using the AI selector across the matrix', () => {
    const invocations = plan().flatMap(job => job.invocations)
    for (const ac of AI_CRITERIA) expect(invocations.filter(i => i.script.endsWith(`-ai-ac${ac}.sh`)))
      .toEqual([1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial, model: 'opus' as const })))
  })

  test('native idle runs once per version job and a missing or failed case blocks that job; latency100 runs once overall', () => {
    const jobs = plan(MATRIX_VERSIONS[1])
    for (const job of jobs) {
      const results = resultsFor(job), idle = 'real-agent/test-104-fmk-real-idle-compact.sh'
      expect(job.invocations.filter(i => i.script === idle)).toEqual([{ script: idle, trial: 1, model: 'default' }])
      expect(() => assertJobComplete(job, results.filter(r => r.script !== idle), model, opus)).toThrow()
      expect(() => assertJobComplete(job, results.map(r => r.script === idle ? { ...r, exit: 1 } : r), model, opus)).toThrow()
    }
    expect(jobs.flatMap(j => j.invocations).filter(i => i.script.endsWith('-latency100.sh'))).toHaveLength(1)
  })

  test.each(['latest', '2.1', '2.1.296-beta', '2.1.296\nextra'])('rejects non-exact runtime latest %j', version => {
    expect(() => plan(version)).toThrow('exact version')
  })

  test.each(heavyNames())('refuses to plan when required heavy script %s is missing', name => {
    expect(() => matrixPlan('2.1.999', gates(), heavyNames().filter(n => n !== name))).toThrow(name)
  })

  test('discovers exactly ten Claude gates in stable order, independently of directory order and Codex', () => {
    expect(GATE_SLUGS).toEqual(['order', 'keys', 'compact', 'restarts', 'crash', 'mcp', 'cron', 'fidelity', 'downgrade', 'memory'])
    const discovered = discoverGateScripts([...gateNames().reverse(), 'test-41-fmk-real-codex.sh', 'test-78-fmk-real-codex-bot.sh', 'helper.sh'])
    expect(discovered).toEqual(gateNames().map(n => `integration/${n}`))
    expect(discovered.at(-1)).toBe(memoryGate)
    expect(() => discoverGateScripts(gateNames().slice(1))).toThrow('exactly ten')
    expect(() => discoverGateScripts(gateNames().filter(n => !n.endsWith('-memory.sh')))).toThrow('exactly ten')
    expect(() => discoverGateScripts([...gateNames(), 'test-99-fmk-real-other.sh'])).toThrow('exactly ten')
    expect(() => discoverGateScripts([...gateNames(), 'test-44-fmk-real-memory.sh'])).toThrow('exactly ten')
    expect(() => discoverGateScripts([...gateNames().slice(1), 'test-99-fmk-real-keys.sh'])).toThrow('for order')
    expect(() => discoverGateScripts([...gateNames().filter(n => !n.endsWith('-keys.sh')), 'test-44-fmk-real-memory.sh'])).toThrow('for keys')
  })

  test('refuses a plan whose gate list omits, reorders or misnames the memory gate', () => {
    expect(() => matrixPlan('2.1.999', gates().slice(0, -1), heavyNames())).toThrow('Invalid real gate script list')
    expect(() => matrixPlan('2.1.999', [memoryGate, ...gates().slice(0, -1)], heavyNames())).toThrow('Invalid real gate script list')
    expect(() => matrixPlan('2.1.999', [...gates().slice(0, -1), 'integration/test-71-fmk-real-other.sh'], heavyNames())).toThrow('Invalid real gate script list')
  })

  test('the committed integration directory holds exactly the GATE_SLUGS real Claude gates', () => {
    // Names only: no script runs. A new gate without a GATE_SLUGS entry fails here, not in a paid heavy run.
    const names = readdirSync(join(import.meta.dir, 'integration'))
    const real = names.filter(n => /^test-\d+-fmk-real-[a-z0-9-]+\.sh$/.test(n) && !isCodexScript(n))
    expect(real.map(n => n.replace(/^test-\d+-fmk-real-|\.sh$/g, '')).sort()).toEqual([...GATE_SLUGS].sort())
    expect(discoverGateScripts(names)).toEqual(gateNames().map(n => `integration/${n}`))
  })

  test('parses a memory gate result and rejects an unknown gate slug', () => {
    const result = resultsFor(plan()[0]!).find(r => r.script === memoryGate)!
    expect(result).toBeDefined()
    expect(parseResultLine(resultLine(result))).toEqual(result)
    expect(() => parseResultLine(resultLine({ ...result, script: 'integration/test-71-fmk-real-other.sh' }))).toThrow('Malformed real-agent-result')
  })

  test.each([
    ['missing trial', (r: MatrixResult[]) => r.slice(0, -1)],
    ['duplicate trial', (r: MatrixResult[]) => r.map((v, i) => i === r.length - 1 ? r[i - 1]! : v)],
    ['reordered results', (r: MatrixResult[]) => [...r].reverse()],
    ['wrong version', (r: MatrixResult[]) => r.map((v, i) => i === 0 ? { ...v, version: '2.1.998' } : v)],
    ['model substitution', (r: MatrixResult[]) => r.map(v => ({ ...v, model: 'claude-opus-4-8' }))],
    ['failed AI trial', (r: MatrixResult[]) => r.map((v, i) => i === r.length - 1 ? { ...v, exit: 1 } : v)],
    ['missing scenario report', (r: MatrixResult[]) => r.map((v, i) => i === 0 ? { ...v, reported: false } : v)],
  ] as const)('blocks PASS on %s', (_name, change) => {
    const job = plan().find(j => j.invocations.some(i => i.model === 'opus'))!, results = resultsFor(job)
    expect(() => assertJobComplete(job, results, model, opus)).not.toThrow()
    expect(() => assertJobComplete(job, change(results), model, opus)).toThrow()
  })

  test.each([
    { duplicates: -1 }, { trial: 4 }, { exit: 0.5 }, { reported: 'true' },
    { tokens: { input: -1, output: 0, cache_read: 0, cache_creation: 0 } },
    { tokens: { input: 0, output: 0, cache_read: 0 } },
    { tokens: { input: 0, output: 0, cache_read: 0, cache_creation: 0, total: 0 } },
  ])('rejects malformed result patch %j', patch => {
    expect(() => parseResultLine(resultLine({ ...resultsFor(plan()[0]!)[0], ...patch }))).toThrow()
  })

  test('ignores ordinary output and accepts reported duplicates with all token fields', () => {
    const result = resultsFor(plan()[0]!)[0]!
    expect(parseResultLine('recorded: real-agent-result: ignored')).toBeNull()
    expect(parseResultLine(resultLine(result))).toEqual(result)
    expect(() => parseResultLine('real-agent-result: {')).toThrow()
  })

  test.each(['tokens', 'duplicates', 'both'] as const)('accepts missing %s only for an unreported result and preserves the observed fields', missing => {
    const result = { ...resultsFor(plan()[0]!)[0]!, reported: false,
      ...(missing !== 'duplicates' ? { tokens: null } : {}),
      ...(missing !== 'tokens' ? { duplicates: null } : {}) }
    expect(parseResultLine(resultLine(result))).toEqual(result)
    expect(() => parseResultLine(resultLine({ ...result, reported: true }))).toThrow('Malformed real-agent-result')
    const job = plan()[0]!, results = resultsFor(job)
    results[0] = result
    expect(() => assertJobComplete(job, results, model, opus)).toThrow('did not pass')
  })

  test.each([
    ['aws/anthropic/bedrock-claude-opus-5-5', true], ['claude-opus-5-5', true], ['org/model:version@pin', true],
    ['', false], ['model with spaces', false], ['model\n', false], ['model\r', false],
    ['-model', false], ['a'.repeat(257), false], ['model$(command)', false],
  ])('safe selected model %j accepted=%s', (value, expected) => expect(safeModel(value)).toBe(expected))

  test('Codex local manifest contains exactly five criteria with three independent trials each', () => {
    expect(CODEX_AI_CRITERIA).toEqual([11, 12, 15, 20, 106])
    expect(codexExtension()).toEqual({ agent: 'codex', localOnly: true, invocations: CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`, trial, model: 'default' }))) })
    for (const name of codexNames()) expect(() => localCodexExtension(codexNames().filter(file => file !== name))).toThrow('absent')
    const results = codexResults().map(row => parseResultLine(resultLine(row))!)
    expect(() => assertCodexJobComplete(codexExtension(), results, codexModel)).not.toThrow()
    expect(plan().flatMap(job => job.invocations).some(item => item.script.includes('codex'))).toBe(false)
    expect(SCHEDULER_JOB_CONTRACT.plainEnv).not.toContain('CODEX_TEST_MODEL')
    expect(SCHEDULER_JOB_CONTRACT.plainEnv).not.toContain('CODEX_HOST_CONFIG_KEYS')
    expect(SCHEDULER_JOB_CONTRACT.context.some(item => item.includes('auth.json'))).toBe(false)
  })

  test.each([
    undefined, null, { ...codexNative, extra: true }, { ...codexNative, imageId: 'mutable:latest' },
    ...[{ version: '0.0.1' }, { target: 'other' }, { archiveSha256: '0'.repeat(64) }, { executable: '/other/codex' }, { extra: true }]
      .map(change => ({ ...codexNative, install: { ...CODEX_RELEASE, ...change } })),
  ])('strict trial reader rejects absent or inconsistent proof %j', proof => {
    const row = { ...codexResults()[0], codexNative: proof }
    expect(() => parseResultLine(resultLine(row))).toThrow('Malformed real-agent-result')
  })

  test.each([0, 3, Number.MAX_SAFE_INTEGER])('preserves a Codex message-copy count of %s without failing completed trials', duplicates => {
    const rows = codexResults()
    rows[0]!.duplicates = duplicates
    const parsed = rows.map(row => parseResultLine(resultLine(row))!)
    expect(parsed).toEqual(rows)
    expect(() => assertCodexJobComplete(codexExtension(), parsed, codexModel)).not.toThrow()
  })

  test.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, '1'])('rejects an invalid Codex message-copy count %j', duplicates => {
    const rows = codexResults()
    rows[0]!.duplicates = duplicates as number | null
    expect(() => parseResultLine(resultLine(rows[0]))).toThrow('Malformed real-agent-result')
    expect(() => assertCodexJobComplete(codexExtension(), rows, codexModel)).toThrow('did not pass')
  })

  test('local jobs use CI resource caps, CI environment names and a three-hour timeout; future scheduler reserves separately', () => {
    const args = matrixDockerArgs('test-job', 'test-image', plan()[0]!)
    const flag = (name: string) => args[args.indexOf(name) + 1]
    expect(MATRIX_MEMORY).toBe(String(SHARD_MEMORY_CAP_BYTES))
    expect(MATRIX_CPUS).toBe(CPUS_PER_SHARD)
    expect(flag('--memory')).toBe(MATRIX_MEMORY)
    expect(flag('--memory-swap')).toBe(MATRIX_MEMORY)
    expect(flag('--cpus')).toBe(String(MATRIX_CPUS))
    expect(flag('--pids-limit')).toBe(String(SHARD_PIDS_LIMIT))
    expect(flag('--log-driver')).toBe('none')
    // The coordinator checks explicit removal; Docker must leave the stopped container for that step.
    expect(args).not.toContain('--rm')
    expect(MATRIX_TIMEOUT_MS).toBe(3 * 60 * 60 * 1000)
    expect(args.flatMap((a, i) => a === '--env' ? [args[i + 1]] : [])).toEqual([
      'CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_AI_MODEL',
    ])
    expect(SCHEDULER_JOB_CONTRACT).toMatchObject({ memory: '2GiB', cpus: CPUS_PER_SHARD, timeout: '3h', network: 'on', kit: 'scripts/sched-lanes/sched-lanes.ts' })
    assertNoLeak(args)
  })
})

test.each(['installed', 'missing', 'wrong version', 'installer failure'])('Claude entrypoint exact version setup: %s', mode => {
  const root = mkdtempSync(join(tmpdir(), 'claude-job-setup-'))
  try {
    const entrypoint = readFileSync(join(import.meta.dir, '..', 'docker/real-agent-job.sh'), 'utf8')
    const setup = entrypoint.slice(entrypoint.indexOf('[[ "$version" =~'), entrypoint.indexOf('export REAL_AGENT_CLAUDE_VERSION'))
      .replaceAll('/opt/claude-code/$version/claude', '$fake')
    expect(setup.startsWith('[[ "$version" =~')).toBe(true)
    const fake = join(root, 'claude')
    writeFileSync(fake, `#!/bin/bash\nprintf '%s\\n' '${mode === 'wrong version' ? '2.1.999' : '2.1.304'} (Claude Code)'\n`, { mode: mode === 'installed' ? 0o700 : 0o600 })
    const program = `set -euo pipefail
version=2.1.304
latest=0
fake="$1"
mode="$2"
bash() {
  [[ "$1" == /opt/cscb-ci/install-real-agents.sh && "$2" == "$version" ]] || exit 9
  printf 'installer-called\\n'
  [[ "$mode" != 'installer failure' ]] || return 8
  chmod +x "$fake"
}
${setup}`
    const child = spawnSync('bash', ['-c', program, 'job-setup', fake, mode], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'chmod'] }), encoding: 'utf8', timeout: 5000,
    })
    expect(child.error).toBeUndefined()
    expect(child.status).toBe(mode === 'installer failure' ? 8 : mode === 'wrong version' ? 1 : 0)
    expect(child.stdout.includes('installer-called')).toBe(mode !== 'installed')
    expect(child.stdout.includes('recorded: matrix native Claude 2.1.304')).toBe(['installed', 'missing'].includes(mode))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Execute the actual scenario/report loop. Only the scenario launch is
// stubbed; no install, Docker, agent, model or host state is involved.
function claudeTrialLoop() {
  const entrypoint = readFileSync(join(import.meta.dir, '..', 'docker/real-agent-job.sh'), 'utf8')
  const loop = entrypoint.slice(entrypoint.indexOf('failed=0\n')).replace('log="/tmp/real-agent-script.log"', 'log="$trial_log"').replace('evidence_root=/tmp/cscb-real-evidence', 'evidence_root="$HOME/evidence"')
  expect(loop.startsWith('failed=0\n')).toBe(true)
  return `set -euo pipefail
keep_going="$1"
failure="$2"
visited="$3"
trial_log="$4"
shift 4
version=${MIN_CLAUDE_CODE_VERSION}
default_model=test/model
ai_model=test/ai
install() { mkdir -p "\${@: -1}"; }
gosu() {
  [[ "$1" == testuser && "$2" == env && "$3" == "REAL_AGENT_EVIDENCE_DIR=$evidence_dir" && -d "$evidence_dir" ]] || return 9
  printf 'debug kept\\n' > "$evidence_dir/debug.log"
  printf '%s\\n' "$script" >> "$visited"
  printf 'from stdout %s\\n' "$script"
  printf 'from stderr %s\\n' "$script" >&2
  if [[ "$failure" == handshake ]]; then
    read -r -t 2 answer && [[ "$answer" == continue ]] || return 8
  fi
  if [[ "$script" == *test-101-* && "$failure" == 'missing report' ]]; then return 0; fi
  printf 'duplicates: 0\\ntokens: {"input":1,"output":1,"cache_read":0,"cache_creation":0}\\n'
  if [[ "$failure" == holder ]]; then
    # In this subshell $$ still names the runner. Keep stdout open until
    # that runner exits, including when the test backstop kills it.
    timeout 4 tail -s 0.05 --pid="$$" -f /dev/null &
    printf '%s\\n' "$!" > "$HOME/holder"
    [[ -f /dev/stdout && /dev/stdout -ef "$trial_log" && /dev/stderr -ef "$trial_log" ]] || return 9
    return 7
  fi
  if [[ "$script" == *test-101-* && "$failure" == exit ]]; then return 7; fi
}
if [[ "$failure" == holder ]]; then
  trap 'kill -0 "$(<"$HOME/holder")" && printf "holder alive at runner exit\\n"' EXIT
fi
${loop}`
}

test('Claude runner finishes while a surviving trial child holds stdout open', () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-trial-holder-'))
  try {
    const script = 'real-agent/test-101-fmk-real-busy.sh'
    const result = spawnSync('bash', ['-c', claudeTrialLoop(), 'job-loop', '0', 'holder', join(root, 'visited'),
      join(root, 'trial.log'), script + ':1:default'], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'python3', 'tail', 'timeout', 'rm', 'mkdir'] }),
      encoding: 'utf8', timeout: 2500, killSignal: 'SIGKILL',
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('')
    const lines = result.stdout.trimEnd().split('\n')
    expect(lines.at(-1)).toBe('holder alive at runner exit')
    for (const stream of ['stdout', 'stderr']) expect(lines.filter(line => line === `from ${stream} ${script}`)).toHaveLength(1)
    expect(lines.filter(line => /^(?:duplicates|tokens):/.test(line))).toHaveLength(2)
    expect(lines.map(line => parseResultLine(line)).filter(Boolean)).toEqual([{
      script, trial: 1, version: MIN_CLAUDE_CODE_VERSION, model: 'test/model', exit: 7, reported: true, duplicates: 0,
      tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 },
    }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Claude runner streams both channels once before the trial can finish and parses its report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-live-trial-'))
  try {
    const script = 'real-agent/test-101-fmk-real-busy.sh'
    const child = Bun.spawn(['bash', '-c', claudeTrialLoop(), 'job-loop', '0', 'handshake', join(root, 'visited'),
      join(root, 'trial.log'), script + ':1:default'], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'python3', 'tail', 'rm', 'mkdir'] }),
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 4000, killSignal: 'SIGKILL',
    })
    const stderr = new Response(child.stderr).text()
    let output = '', released = false
    const progress = `from stdout ${script}\nfrom stderr ${script}\n`
    for await (const chunk of child.stdout) {
      output += Buffer.from(chunk).toString()
      if (!released && output.includes(progress)) {
        released = true
        child.stdin.write('continue\n')
        child.stdin.end()
      }
    }
    expect(await child.exited).toBe(0)
    expect(await stderr).toBe('')
    expect(released).toBe(true)
    expect(output.split(progress)).toHaveLength(2)
    const lines = output.split('\n')
    expect(lines.filter(line => /^(?:duplicates|tokens):/.test(line))).toHaveLength(2)
    expect(lines.map(line => parseResultLine(line)).filter(Boolean)).toEqual([{
      script, trial: 1, version: MIN_CLAUDE_CODE_VERSION, model: 'test/model', exit: 0, reported: true, duplicates: 0,
      tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 },
    }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([false, true].flatMap(keepGoing => ['exit', 'missing report'].map(failure => [keepGoing, failure] as const)))('Claude entrypoint keep-going=%s handles %s and preserves failure status', (keepGoing, failure) => {
  const root = mkdtempSync(join(tmpdir(), 'claude-job-loop-'))
  try {
    const scripts = ['test-101-fmk-real-busy.sh', 'test-102-fmk-real-replies.sh', 'test-104-fmk-real-idle-compact.sh'].map(name => `real-agent/${name}`)
    const visited = join(root, 'visited'), log = join(root, 'trial.log')
    const child = spawnSync('bash', ['-c', claudeTrialLoop(), 'job-loop', keepGoing ? '1' : '0', failure, visited, log,
      ...scripts.map(script => `${script}:1:default`)], { env: hostSafeChildEnv(root, { tools: ['bash', 'python3', 'tail', 'rm', 'mkdir'] }), encoding: 'utf8', timeout: 10000 })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(1)
    expect(child.stderr).toBe('')
    expect(readFileSync(visited, 'utf8').trim().split('\n')).toEqual(keepGoing ? scripts : scripts.slice(0, 1))
    const results = child.stdout.split('\n').map(line => parseResultLine(line)).filter(Boolean)
    expect(results).toHaveLength(keepGoing ? 3 : 1)
    expect(results[0]).toMatchObject(failure === 'exit'
      ? { exit: 7, reported: true, duplicates: 0, tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 } }
      : { exit: 0, reported: false, duplicates: null, tokens: null })
    for (const row of results) {
      for (const stream of ['stdout', 'stderr']) expect(child.stdout.split(`from ${stream} ${row!.script}\n`)).toHaveLength(2)
    }
    if (keepGoing) expect(results.slice(1).every(row => row!.exit === 0 && row!.reported)).toBe(true)
    expect(existsSync(log)).toBe(false)
    for (const script of (keepGoing ? scripts : scripts.slice(0, 1))) expect(readFileSync(join(root, 'evidence', `${script.split('/').at(-1)}-trial-1`, 'debug.log'), 'utf8')).toBe('debug kept\n')
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, results, visited: writtenFile(visited) })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

  const entrypoint = readFileSync(join(import.meta.dir, '../docker/real-agent-codex-job.sh'), 'utf8')
  // Run admission through the first report with the job's own shell options,
  // argument shifts and Python invocation. Skip the image guard and package setup.
  function runTrial(root: string, count: string, records: readonly string[], proof: string,
    { verifierStatus = 0, wrongSelection = false, staleProbe, auth, invocation }: { verifierStatus?: number; wrongSelection?: boolean; staleProbe?: string; auth?: string[]; invocation?: { script: string; trial: number } } = {}) {
    const header = entrypoint.match(/^([\s\S]*?)^\[\[ -e \/etc\/cscb-ci-image .*?\n([\s\S]*?)^gosu testuser bun install /m)
    const loop = entrypoint.match(/^declare -A seen\n[\s\S]*?^done$/m)?.[0]
    expect(header).not.toBeNull()
    expect(loop).toContain('child=subprocess.Popen')
    writeFileSync(join(root, 'gosu'), `#!/bin/bash
if [[ "$1" == testuser && "$2" == env ]]; then
  printf ran > "$HOME/trial.log"
  printf '%s\\n' "$fixture"
  exit 0
fi
[[ "$1" == testuser && "$2" == bun && "$3" == /opt/cscb-ci/codex-auth-evidence.ts ]] || exit 9
exec "$bun" --no-env-file "$validator" "$4" "$5"
`, { mode: 0o700 })
    const program = `${header![1]}
gosu() {
  case "$*" in
    "testuser bun /ci-live/lib/codex-login-bridge.ts wait /tmp"|"testuser bun /ci-live/lib/codex-login-bridge.ts seal /tmp") return 0 ;;
  esac
  [[ "$*" == "testuser bash /opt/cscb-ci/install-real-codex.sh --verify $selected" ]] || exit 7
  printf '%s\\n' "$proof"
  return "$verifierStatus"
}
${header![2]}
${loop!.replace(/^done$/m, '    exit "$status"\ndone')}`
    const args = codexMatrixDockerArgs('fixture', codexNative.imageId, codexExtension(), '/fixture/auth.json')
    const job = args.slice(args.indexOf('/opt/cscb-ci/real-agent-codex-job.sh'))
    if (invocation) job[3] = `${invocation.script}:${invocation.trial}`
    // Only the stale-host negative control changes the coordinator's expected proof.
    if (staleProbe !== undefined) job[2] = staleProbe
    const fixture = [
      `duplicates: ${count}`, `tokens: ${JSON.stringify(codexResults()[0]!.tokens)}`, ...records,
      `recorded: codex-model ${codexModel}`, 'recorded: codex-completed true', ...(auth ?? fakeAuthLines(invocation?.script ?? codexResults()[0]!.script, invocation?.trial ?? 1)),
    ].join('\n')
    const child = spawnSync('bash', ['-c', program, ...job], {
      env: hostSafeChildEnv(root, { pathDirs: [root], tools: ['bash', 'cat', 'python3'], extras: {
        bun: process.execPath, validator: join(import.meta.dir, '../scripts/codex-auth-evidence.ts'),
        selected: wrongSelection ? '/other/codex' : `/opt/codex/${CODEX_VERSION}/codex`,
        verifierStatus: String(verifierStatus), proof, fixture, CODEX_TEST_MODEL: codexModel,
        CODEX_HOST_CONFIG_KEYS: JSON.stringify({ version: 1, keys: [['model']] }),
      } }), input: 'next\n', encoding: 'utf8', timeout: 5000,
    })
    const log = join(root, 'trial.log'), started = existsSync(log)
    assertNoLeak({ log: started ? writtenFile(log) : undefined, stdout: child.stdout, stderr: child.stderr })
    expect(child.error).toBeUndefined()
    expect(child.signal).toBeNull()
    if (!child.stderr.startsWith('cscb-trial-stop ')) expect(child.stderr).toBe(started && child.status !== 2 ? `cscb-trial-end ${job[3]}\n` : '')
    const lines = child.stdout.split('\n')
    return { stdout: child.stdout, stderr: child.stderr, status: child.status, started, first: lines[0], results: lines.filter(line => line.startsWith('real-agent-result: ')) }
  }


describe('Codex entrypoint trial reporting', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'codex-trial-report-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  test.each(['verified', 'failed', 'missing', 'old', 'banner', 'duplicate', 'wrong selection'] as const)(
    'the entrypoint checks the selected install before starting any trial (%s)', kind => {
      const actual = kind === 'missing' ? '' : kind === 'old' ? JSON.stringify({ ...CODEX_RELEASE, version: '0.0.1' })
        : kind === 'banner' ? `codex-cli ${CODEX_VERSION}` : kind === 'duplicate' ? `${releaseLine}\n${releaseLine}` : releaseLine
      const job = runTrial(root, '0', [trialNative], actual, {
        verifierStatus: kind === 'failed' ? 1 : 0, wrongSelection: kind === 'wrong selection',
      })
      expect(job.started).toBe(kind === 'verified')
      expect(job.status).toBe(kind === 'verified' ? 0 : kind === 'wrong selection' ? 7 : 1)
      if (kind === 'verified') {
        expect(job.first).toBe(jobNative)
        expect(job.results.map(line => parseResultLine(line))).toEqual([codexResults()[0]!])
      } else expect(job.results).toEqual([])
    })

  test.each(['absent', 'legacy', 'duplicate', 'foreign', 'stale', 'contradiction', 'forged-boundary'] as const)(
    'extracted trial reporter withholds %s lifecycle evidence before the stderr fence', damage => {
      const first = codexResults()[0]!, valid = fakeAuthLines(first.script, first.trial)
      const auth = {
        absent: [], legacy: ['recorded: codex-auth-symlink true'], duplicate: [...valid, valid.at(-1)!],
        foreign: fakeAuthLines(codexResults()[3]!.script, first.trial),
        stale: fakeAuthLines(first.script, first.trial + 1),
        contradiction: valid.map(line => line.replace('"persistenceVerified":true', '"persistenceVerified":false')),
        'forged-boundary': [...valid, resultLine(first)],
      }[damage]
      const job = runTrial(root, '0', [trialNative], releaseLine, { auth })
      expect(job.started).toBe(true)
      expect(job.status).toBe(2)
      expect(job.results).toEqual([])
    })

  test.each(['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'] as const)(
    'the actual job converts %s into a failure-only frame with or without auth proof', word => {
      for (const auth of [undefined, []]) {
        const reason = word === 'turn-failed' ? 'native-turn-invalid' : word === 'bound' ? 'observation-bound-exceeded'
          : word === 'oracle' ? 'read-back-differs' : word === 'cscb' ? 'queue-acceptance-missing'
          : word === 'ad' ? 'ad-get-failed' : 'scratch-lifecycle-unprepared'
        const selected = codexTrialStop(reason, word === 'cleanup' ? 'cleanup' : 'scenario')
        expect(selected).toBe(word)
        const job = runTrial(root, '0', [trialNative, `recorded: codex-stop ${selected}`], releaseLine, { auth })
        expect(job.status).toBe(1) // The inert driver claimed exit 0 and successful completion.
        expect(job.results).toEqual([])
        expect(job.stdout).toBe(`${jobNative}\nrecorded: codex-model ${codexModel}\n`)
        const row = codexResults()[0]!
        expect(job.stderr).toBe(`cscb-trial-stop ${row.script}:${row.trial} ${word}\ncscb-trial-end ${row.script}:${row.trial}\n`)
        const reader = codexTrialFrames([row])
        expect(reader.push('stdout', Buffer.from(job.stdout))).toEqual({ ok: true })
        for (const byte of Buffer.from(job.stderr.slice(0, -1))) expect(reader.push('stderr', Buffer.from([byte]))).toEqual({ ok: true })
        expect(reader.push('stderr', Buffer.from('\n'))).toEqual({ ok: false, reason: 'Incomplete or unsafe Codex trial output', stop: word })
        expect(reader.complete()).toBe(false)
      }
    })

  test.each(['unknown', 'spacing', 'suffix', 'multiple', 'forged-success'] as const)(
    'the actual job keeps %s stop markers generic and withholds all trial bytes', damage => {
      const stops = damage === 'unknown' ? ['recorded: codex-stop private-unknown']
        : damage === 'spacing' ? ['recorded: codex-stop  bound']
        : damage === 'suffix' ? ['recorded: codex-stop bound private-suffix']
        : damage === 'multiple' ? ['recorded: codex-stop bound', 'recorded: codex-stop oracle']
        : ['recorded: codex-stop bound', resultLine(codexResults()[0]!)]
      const job = runTrial(root, '0', [trialNative, ...stops], releaseLine)
      expect(job.status).toBe(2)
      expect(job.results).toEqual([])
      expect(job.stderr).toBe('')
      expect(job.stdout).toBe(`${jobNative}\nrecorded: codex-model ${codexModel}\n`)
    })

  test.each(['unknown', 'wrong-trial', 'multiple', 'unfinished', 'result', 'extra-byte'] as const)(
    'host stop framing rejects %s and never completes a trial', damage => {
      const row = codexResults()[0]!, reader = codexTrialFrames([row])
      const stop = `cscb-trial-stop ${row.script}:${row.trial} bound\ncscb-trial-end ${row.script}:${row.trial}\n`
      const input = damage === 'unknown' ? stop.replace(' bound', ' unknown')
        : damage === 'wrong-trial' ? stop.replaceAll(':1', ':2')
        : damage === 'multiple' ? stop + stop : damage === 'unfinished' ? stop.slice(0, -1)
        : damage === 'extra-byte' ? stop + 'x' : stop
      if (damage === 'result') expect(reader.push('stdout', Buffer.from(resultLine(row) + '\n'))).toEqual({ ok: true })
      const read = reader.push('stderr', Buffer.from(input))
      expect(read).toEqual(damage === 'unfinished' ? { ok: true } : { ok: false, reason: 'Incomplete or unsafe Codex trial output' })
      expect(reader.complete()).toBe(false)
    })

  test.each(['clean', 'collect', 'cancelled', 'private', 'incomplete', 'stale', 'replayed', 'wrong-model', 'wrong-image'] as const)(
    'trial approval collects before checking %s and advances only verified consumers', damage => {
      const invocations = codexExtension().invocations.slice(0, 2), events: string[] = [], masks: string[] = []
      const secret = fakeCodexGrant('pending').json.tokens.refresh_token
      const approval = createCodexTrialApproval({ invocations, proof: codexNative, masks, secrets: masks,
        login: { model: codexModel, collect() {
          events.push('collect')
          if (damage === 'collect') throw new Error('unreadable')
          masks.push(secret)
        } },
        consumers: { complete() { events.push('complete'); return damage !== 'incomplete' },
          next(script, trial) { events.push(`next ${script}:${trial}`) } },
        cancelled() { events.push('cancelled'); return damage === 'cancelled' },
      })
      const [first, second] = codexResults()
      const row = { ...first! }
      if (damage === 'wrong-model') row.model = 'foreign'
      if (damage === 'wrong-image') row.codexNative = { ...codexNative, imageId: 'sha256:' + 'f'.repeat(64) }
      let text = codexLog([row])
      if (damage === 'stale') text = text.replace('codex-auth-context ', 'codex-auth-context foreign-')
      if (damage === 'private') text = secret + '\n' + text
      if (damage === 'clean' || damage === 'replayed') {
        approval.approve(text, resultLine(row))
        expect(events).toEqual(['collect', 'cancelled', 'complete', `next ${second!.script}:${second!.trial}`])
        expect(approval.complete()).toBe(false)
        if (damage === 'replayed') {
          expect(() => approval.approve(text + text, resultLine(row))).toThrow()
          expect(events.filter(event => event.startsWith('next'))).toHaveLength(1)
        } else {
          approval.approve(text + codexLog([second!]).slice(jobNative.length + 1), resultLine(second!))
          expect(events.at(-1)).toBe('next undefined:undefined')
        }
      } else {
        expect(() => approval.approve(text, resultLine(row))).toThrow()
        expect(events[0]).toBe('collect')
        expect(events.some(event => event.startsWith('next'))).toBe(false)
      }
      expect(approval.complete()).toBe(damage === 'clean')
      assertNoLeak(events)
    })

  test.each(['stdout', 'stderr'] as const)('split trial records accept %s first only after both fences', first => {
    const row = codexResults()[0]!, reader = codexTrialFrames([row])
    const parts = { stdout: Buffer.from(codexLog([row])), stderr: Buffer.from(`cscb-trial-end ${row.script}:${row.trial}\n`) }
    const second = first === 'stdout' ? 'stderr' : 'stdout'
    for (const pipe of [first, second] as const) {
      expect(reader.push(pipe, parts[pipe].subarray(0, -1))).toEqual({ ok: true })
      expect(reader.complete()).toBe(false)
      const result = reader.push(pipe, parts[pipe].subarray(-1))
      expect(result).toEqual(pipe === first ? { ok: true } : { ok: true, frame: { text: codexLog([row]), result: resultLine(row) } })
    }
    expect(reader.complete()).toBe(true)
    expect(reader.push('stderr', parts.stderr).ok).toBe(false)
    expect(reader.complete()).toBe(false)
  })

  test.each(['valid', 'missing', 'malformed', 'incomplete'] as const)('entrypoint host-key preflight %s validates the real environment payload', kind => {
    // Run only the entrypoint's admission program against its repo module.
    // The surrounding shell/native/container commands are never executed.
    const program = entrypoint.match(/^gosu testuser bun -e '(.+)'$/m)?.[1]
    expect(program).toBeDefined()
    const code = program!.replace('/test-repo/node_modules/claude-slack-channel-bots/src/codex-config-keys.ts', join(import.meta.dir, '..', 'src/codex-config-keys.ts'))
    const payload = kind === 'valid' ? JSON.stringify({ version: 1, keys: [['model'], ['tui']] })
      : kind === 'incomplete' ? JSON.stringify({ version: 1, keys: [['model'], ['tui', 'other']] })
      : kind === 'malformed' ? fakeToken('', 'invalid-projection') : undefined
    const child = spawnSync(process.execPath, ['-e', code], {
      env: hostSafeChildEnv(root, { tools: [], extras: payload === undefined ? {} : { CODEX_HOST_CONFIG_KEYS: payload } }),
      encoding: 'utf8', timeout: 5000,
    })
    expect(child.error).toBeUndefined()
    expect(child.signal).toBeNull()
    expect(child.status).toBe(kind === 'valid' ? 0 : 64)
    expect(child.stdout).toBe('')
    expect(child.stderr).toBe(kind === 'valid' ? '' : 'FAIL: Codex host config key projection is missing or invalid\n')
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
  })

  function runReporter(count: string, records = [trialNative], staleProbe?: string) {
    const { status, results } = runTrial(root, count, records, staleProbe ?? releaseLine, { staleProbe })
    expect(results).toHaveLength(1)
    const line = results[0]!
    return { status, line, report: JSON.parse(line.slice('real-agent-result: '.length)) }
  }

  test.each([
    ['0', 0, true], ['4', 4, true], ['-1', -1, false],
    ['1.5', null, false], ['invalid', null, false],
  ] as const)('reports message-copy text %j as count %s with completed=%s', (count, expected, valid) => {
    const { status, line, report } = runReporter(count)
    expect(status).toBe(valid ? 0 : 1)
    expect(report).toMatchObject({ agent: 'codex', duplicates: expected, completed: valid, reported: valid })
    if (valid) expect(parseResultLine(line)).toEqual({ ...codexResults()[0], duplicates: expected })
  })

  test.each([['missing', []], ['duplicate', [trialNative, trialNative]], ['different', [trialNative + 'x']]] as const)(
    'reporter refuses %s driver proof despite completion and usage', (_, records) => {
      const { status, report } = runReporter('0', [...records])
      expect(status).toBe(1)
      expect(report).toMatchObject({ completed: false, reported: false })
    })

  test('trial version comes from the verifier, and the host rejects a self-consistent old trial', () => {
    const old = { ...CODEX_RELEASE, version: '0.0.1' }
    const { line, report } = runReporter('0', [`recorded: codex-native ${JSON.stringify(old)}`], JSON.stringify(old))
    expect(report).toMatchObject({ version: old.version, codexNative: { install: old } })
    expect(() => parseResultLine(line)).toThrow('Malformed real-agent-result')
  })
})

describe('heavy execution with fake children', () => {
  let root: string, repo: string, output: string
  let stdout: string[], stderr: string[], calls: { argv: string[]; hasExpectedKey: boolean; model: string | undefined; aiModel: string | undefined; codexModel: string | undefined; hostConfigKeys: string | undefined; pid: number; detached: boolean | undefined; tmpdir: string | undefined }[], stage: string | undefined
  let response: (argv: string[], env: NodeJS.ProcessEnv) => { code?: number; text?: string; stderr?: string; hang?: boolean; retainPipes?: boolean; ignoreKill?: boolean }
  let latestResponse: () => Promise<Response>
  let activeJobs: number, maxJobs: number, loginInChildEnv: boolean
  const clock = createFakeClock()
  let kills: string[]
  let groupKills: { pid: number; signal: string | number | undefined }[], cancelledPipes: number[]
  const envNames = ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_OPUS_MODEL', 'CI_ANTHROPIC_AI_MODEL', 'CODEX_HOME', 'CODEX_TEST_MODEL', 'CODEX_HOST_CONFIG_KEYS',
    'CSCB_AD_SRC_DIR', 'CSCB_AD_KIT_DIR', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'CI_OPENAI_API_KEY'] as const
  let codex: ReturnType<typeof makeFakeCodexHome>
  let oldEnv: Record<string, string | undefined>
  let restore: (() => void)[]
  let failures: MatrixFailure[]
  const containerId = 'b'.repeat(64)
  let name: string, attachment: ReturnType<typeof response>, handoffs: number, acks: string[]
  let emitTrial: (driver: ReturnType<typeof fakeLoginDriver>) => void
  interface HeldTrial {
    result(bytes?: Buffer): void
    eof(): void
    failStdout(): void
    failStderr(): void
    closeStdout(): void
    closeStderr(): void
    exit(): void
    stderr(bytes?: Buffer): void
    reads: { stdout: number; stderr: number }
  }
  let heldTrial: { index: number; hold(pipes: HeldTrial): void } | undefined
  let driver: ReturnType<typeof fakeLoginDriver> | undefined
  let refresh: string | undefined, inspectionFault: ((row: ReturnType<typeof inspection>) => void) | undefined
  const retained = new Set<string>()
  const activations: boolean[] = []
  function inspection(running: boolean) {
    const cap = Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES
    return { Id: containerId, Image: codexNative.imageId, Name: '/' + name,
      State: { Running: running, Status: running ? 'running' : 'exited', OOMKilled: false, ExitCode: attachment.code ?? 0 },
      Config: { Env: [], Labels: { 'cscb.codex-login': 'true' } },
      HostConfig: { Memory: cap, MemorySwap: cap, PidsLimit: SHARD_PIDS_LIMIT, NanoCpus: MATRIX_CPUS * 1e9,
        Tmpfs: { '/tmp': ciRunner.CODEX_TMPFS_OPTIONS } as Record<string, string>,
        Ulimits: [{ Name: 'core', Soft: 0, Hard: 0 }], NetworkMode: 'bridge', IpcMode: 'private', PidMode: '',
        Privileged: false, AutoRemove: false, LogConfig: { Type: 'none' } },
      Mounts: [{ Type: 'bind', Source: codex.auth, Destination: CODEX_LOGIN_TARGET as string, RW: true }] }
  }

  // The inert job cannot emit another trial until the real host grants it.
  // Its two pipes deliberately alternate which end record arrives first.
  function attach(pid: number) {
    const specs = codexExtension().invocations
    const frames = (attachment.text ?? codexLog()).match(/[\s\S]*?^real-agent-result: .*\n/gm) ?? []
    let out!: ReadableStreamDefaultController<Uint8Array>, err!: ReadableStreamDefaultController<Uint8Array>
    let finish!: (code: number) => void, ended = false, stdoutFailed = false, stdoutClosed = false, stderrFailed = false, stderrClosed = false
    const exited = new Promise<number>(resolve => { finish = resolve })
    const reads = { stdout: 0, stderr: 0 }
    function end(code: number) {
      if (ended) return
      ended = true
      if (!stdoutFailed && !stdoutClosed) out.close()
      if (!stderrFailed && !stderrClosed) err.close()
      finish(code)
    }
    emitTrial = owner => {
      if (ended || stdoutFailed) return
      const index = acks.length, spec = specs[index]
      if (!spec || !frames[index]) {
        owner.session.seal()
        end(attachment.code ?? 0)
        return
      }
      if (stdoutClosed || stderrClosed) return
      const { script, trial } = spec
      for (const instance of codexConsumers(script, trial)) {
        const empty = !existsSync(owner.auth)
        owner.activate(script, trial, instance)
        activations.push(empty && readFileSync(owner.auth).equals(fakeCodexGrant(handoffs ? refresh : undefined).bytes))
        if (refresh && !handoffs) replacePrivateLogin(owner.auth, refresh)
        if (attachment.hang) return
        owner.session.observe(owner.home)
        owner.finish(true)
        handoffs++
      }
      const fence = Buffer.from(attachment.stderr ?? `cscb-trial-end ${script}:${trial}\n`)
      if (index === heldTrial?.index) {
        heldTrial.hold({ reads, result: (bytes = Buffer.from(frames[index]!)) => out.enqueue(bytes),
          failStdout() { stdoutFailed = true; out.error(new Error('synthetic read failure')) },
          closeStdout() { stdoutClosed = true; out.close() },
          failStderr() { stderrFailed = true; err.error(new Error('synthetic read failure')) },
          closeStderr() { stderrClosed = true; err.close() },
          exit() { finish(1) },
          stderr: (bytes = fence) => err.enqueue(bytes), eof: () => end(0) })
        return
      }
      if (index % 2) err.enqueue(fence)
      out.enqueue(Buffer.from(frames[index]!))
      if (!(index % 2)) err.enqueue(fence)
    }
    return { pid, exited,
      // No prefetch: the second pull proves the consumer processed the first
      // chunk and returned to read(), even while the other pipe is held.
      stdout: new ReadableStream<Uint8Array>({ start(c) { out = c }, pull() { reads.stdout++ } }, { highWaterMark: 0 }),
      stderr: new ReadableStream<Uint8Array>({ start(c) { err = c }, pull() { reads.stderr++ } }, { highWaterMark: 0 }),
      stdin: {
        write(text: string) { acks.push(text) },
        flush() { if (acks.at(-1) !== 'next\n') throw new Error('unexpected trial grant'); emitTrial(driver!) },
      },
      kill(signal: string) { kills.push(signal); end(137) } }
  }
  let release: () => void

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'matrix-test-'))
    repo = join(root, 'repo'); output = join(root, 'output')
    for (const dir of ['tests/integration', 'tests/real-agent', 'docker']) mkdirSync(join(repo, dir), { recursive: true })
    for (const name of gateNames()) writeFileSync(join(repo, 'tests/integration', name), '')
    for (const name of [...heavyNames(), ...codexNames()]) writeFileSync(join(repo, 'tests/real-agent', name), '')
    for (const input of ['docker/Dockerfile.real-agent', 'docker/Dockerfile.real-agent.dockerignore', 'docker/install-real-codex.sh',
      'docker/real-agent-job.sh', 'docker/real-agent-codex-job.sh', 'ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts', 'ci-live/lib/credential-text.ts',
      'scripts/codex-auth-evidence.ts']) cpSync(join(import.meta.dir, '..', input), join(repo, input))
    stdout = []; stderr = []; calls = []; kills = []; stage = undefined; activeJobs = 0; maxJobs = 0
    groupKills = []; cancelledPipes = []; loginInChildEnv = false
    oldEnv = Object.fromEntries(envNames.map(n => [n, process.env[n]]))
    delete process.env.CSCB_AD_KIT_DIR
    delete process.env.CSCB_AD_SRC_DIR
    codex = makeFakeCodexHome(root, codexModel)
    process.env.CODEX_HOME = codex.home
    process.env.CODEX_TEST_MODEL = 'inherited-model'
    process.env.CODEX_HOST_CONFIG_KEYS = 'inherited-untrusted-projection'
    process.env.CI_ANTHROPIC_API_KEY = fakeToken('', 'anthropic')
    process.env.CI_ANTHROPIC_MODEL = model
    process.env.CI_ANTHROPIC_BASE_URL = 'https://model.invalid'
    process.env.CI_ANTHROPIC_OPUS_MODEL = opus
    delete process.env.CI_ANTHROPIC_AI_MODEL
    response = () => ({})
    latestResponse = async () => new Response('2.1.999\n')
    restore = []; failures = []
    driver = undefined; inspectionFault = undefined; refresh = undefined; handoffs = 0; acks = []; retained.clear()
    heldTrial = undefined
    activations.length = 0
    release = () => {}
    const open = ciRunner.openLockFile
    const lockSpy = spyOn(ciRunner, 'openLockFile').mockImplementation(path => {
      const opened = open(path)
      if (opened.ok) release = () => opened.value.release()
      return opened
    })
    restore.push(() => lockSpy.mockRestore(), () => release())
    const killSpy = spyOn(process, 'kill').mockImplementation((pid, signal) => { groupKills.push({ pid, signal }); return true })
    restore.push(() => killSpy.mockRestore())
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => latestResponse()) as unknown as typeof fetch)
    restore.push(() => fetchSpy.mockRestore())
    const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(((text: string) => { stdout.push(String(text)); return true }) as typeof process.stdout.write)
    restore.push(() => stdoutSpy.mockRestore())
    const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(((text: string) => { stderr.push(String(text)); return true }) as typeof process.stderr.write)
    restore.push(() => stderrSpy.mockRestore())
    const timerSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms: number) => clock.setTimeout(cb, ms)) as unknown as typeof setTimeout)
    const clearSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(handle => clock.clearTimeout(handle))
    restore.push(() => timerSpy.mockRestore(), () => clearSpy.mockRestore())
    const spawnSpy = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: { env?: Record<string, string | undefined>; detached?: boolean }) => {
      const pid = 600_000 + calls.length
      // Capture only the comparison, never the child's inherited environment.
      loginInChildEnv ||= [...argv, ...Object.values(options.env ?? {})].some(value =>
        [...Object.values(codex.tokens), ...retained].some(token => value?.includes(token)))
      const env = options.env ?? {}
      calls.push({ argv: [...argv], hasExpectedKey: !!env.CI_ANTHROPIC_API_KEY && env.CI_ANTHROPIC_API_KEY === process.env.CI_ANTHROPIC_API_KEY,
        model: env.CI_ANTHROPIC_MODEL, aiModel: env.CI_ANTHROPIC_AI_MODEL, codexModel: env.CODEX_TEST_MODEL,
        hostConfigKeys: env.CODEX_HOST_CONFIG_KEYS, pid, detached: options.detached, tmpdir: env.TMPDIR })
      stage = env.TMPDIR
      const isJob = argv[0] === 'docker' && argv[1] === 'run' && !argv.includes('codex-probe')
      if (isJob) { activeJobs++; maxJobs = Math.max(maxJobs, activeJobs) }
      if (argv[0] === 'bun') {
        const archive = argv[argv.indexOf('--filename') + 1]!
        stage = dirname(archive); writeFileSync(archive, 'fake packed production')
      }
      let answer = response(argv, env)
      if (argv[1] === 'create') {
        attachment = answer
        name = argv[argv.indexOf('--name') + 1]!
        answer = { text: containerId + '\n' }
      }
      if (argv[1] === 'start') return attach(pid)
      if (argv[1] === 'build' && argv.includes('--iidfile') && !answer.code) {
        writeFileSync(argv[argv.indexOf('--iidfile') + 1]!, codexNative.imageId)
      }
      let text = answer.text ?? ''
      if (argv[0] === 'docker' && argv[1] === 'image' && argv[2] === 'inspect' && answer.text === undefined) {
        text = JSON.stringify([{ Id: 'a'.repeat(64), Config: { Env: [`ANTHROPIC_API_KEY=${fakeToken('', 'inspect-default')}`] } }])
      }
      if (argv[0] === 'docker' && argv[1] === 'container' && argv[2] === 'inspect' && answer.text === undefined) {
        const row = inspection(!driver)
        inspectionFault?.(row)
        text = JSON.stringify([row])
      }
      if (argv[0] === 'docker' && argv[1] === 'run' && argv.includes('codex-probe') && answer.text === undefined) text = String(process.getuid!()) + '\n' + releaseLine + '\n'
      if (isJob && answer.text === undefined) {
        text = resultsFor(jobForArgv(argv), env.CI_ANTHROPIC_MODEL, env.CI_ANTHROPIC_AI_MODEL).map(resultLine).join('\n') + '\n'
      }
      let finish!: (code: number) => void, stream!: ReadableStreamDefaultController<Uint8Array>
      const exited = new Promise<number>(resolve => { finish = resolve })
      const out = new ReadableStream<Uint8Array>({ start(controller) {
        stream = controller
        if (!answer.hang) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); finish(answer.code ?? 0) }
      }, cancel() { cancelledPipes.push(pid) } })
      return {
        pid, stdout: out, stderr: new ReadableStream({ start(c) {
          if (answer.stderr) c.enqueue(new TextEncoder().encode(answer.stderr))
          if (!answer.retainPipes) c.close()
        }, cancel() { cancelledPipes.push(pid) } }),
        exited: exited.finally(() => { if (isJob) activeJobs-- }),
        kill(signal: string) { kills.push(signal); if (answer.hang && !answer.ignoreKill) { if (!answer.retainPipes) stream.close(); finish(137) } },
      }
    }) as unknown as typeof Bun.spawn)
    restore.push(() => spawnSpy.mockRestore())
  })

  afterEach(() => {
    for (const fn of [...restore].reverse()) fn()
    for (const n of envNames) { if (oldEnv[n] === undefined) delete process.env[n]; else process.env[n] = oldEnv[n] }
    try {
      assertNoLeak({ stdout, stderr, failures })
      expect(loginInChildEnv).toBe(false)
      assertNoLeak(calls)
      if (existsSync(output)) assertNoLeak(readdirSync(output).map(n => writtenFile(join(output, n))))
      if (stage) expect(existsSync(stage)).toBe(false)
      expect(clock.pendingCount()).toBe(0)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  function expectMatrixRefusal(error: unknown, message: string) {
    assertNoLeak(error)
    expect(error).toMatchObject({ message })
  }

  function expectWithheld() {
    expect(matrixFs.lstatSync(output).isDirectory()).toBe(true)
    expect(readdirSync(output)).toEqual([])
    expect(statSync(output).mode & 0o777).toBe(0o700)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
  }

  const run = (planOnly = false, codexOnly = false, keepGoing = false, writeLine?: (line: string) => void, io: MatrixLoginIO = {}) => runMatrix({ repo, output, planOnly, codexOnly, keepGoing }, {
    writeLine,
    retainSecrets(values) { for (const value of values) retained.add(value) },
    async serve(control) {
      driver = fakeLoginDriver(control, codex.auth, root)
      emitTrial(driver)
      return { async close() { if (existsSync(driver!.auth)) control.fail() } }
    },
    ...io,
    onFailure(failure) { failures.push(failure); return io.onFailure?.(failure) },
  })
  const jobsRun = () => calls.filter(c => c.argv[1] === 'run' && !c.argv.includes('codex-probe') && !c.argv.includes('/opt/cscb-ci/real-agent-codex-job.sh'))
  const codexRuns = () => calls.filter(c => c.argv.includes('/opt/cscb-ci/real-agent-codex-job.sh'))

  // Independent pin: a newly declared site needs an execution fixture here.
  const failureSites = [
    'options', 'output-claim', 'stage', 'stage-changed', 'lease-acquire', 'inputs',
    'runtime-latest', 'plan', 'survivors', 'base-build', 'pack', 'build', 'image-proof',
    'claude-job', 'container-create', 'container-start', 'trials', 'final-reading',
    'container-cleanup', 'lease-postcheck', 'job-results', 'image-cleanup',
    'lease-retire', 'lease-close', 'lease-scan', 'final-scan', 'log-ownership', 'interrupted', 'report',
  ] as const
  test('failure vocabulary is closed and every site has an execution case', () => {
    expect(MATRIX_FAILURE_SITES).toEqual(failureSites)
    expect(MATRIX_WITHHOLD_PATHS).toEqual(['discard-after-lease-close', 'final-scan-match', 'log-ownership', 'none'])
    expect(MATRIX_TRIAL_OUTCOMES).toEqual(['frame-refused', 'approve-refused', 'timeout', 'fail',
      'turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'])
    expect(CODEX_TRIAL_STOP_WORDS).toEqual(['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'])
    const labels = CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3].map(n => `ac${ac}:${n}`))
    expect(['none', ...labels]).toEqual([...MATRIX_TRIAL_LABELS])
  })

  function installFailureSite(site: typeof failureSites[number], io: MatrixLoginIO, signalHandlers: ReturnType<typeof process.listeners>) {
    const state = { fired: false, lists: 0, savedStage: undefined as string | undefined }
    const privateFault = new Error(`private failure ${root}/${codex.tokens.access}`)
    const reportFault = new Error('synthetic report failure')
    const fault = site === 'report' ? reportFault : privateFault
    if (site === 'options') process.env.CI_ANTHROPIC_MODEL = 'invalid model'
    if (site === 'output-claim') mkdirSync(output)
    if (site === 'lease-acquire') chmodSync(codex.auth, 0o644)
    if (site === 'inputs') process.env.CI_ANTHROPIC_API_KEY = codex.tokens.access
    if (site === 'runtime-latest') latestResponse = async () => { state.fired = true; throw fault }
    if (site === 'plan') rmSync(join(repo, 'tests/real-agent', codexNames()[0]!))
    if (site === 'container-start') inspectionFault = row => { state.fired = true; row.HostConfig.Memory++ }
    if (site === 'final-reading') inspectionFault = row => { if (driver) { state.fired = true; row.State.OOMKilled = true } }
    if (site === 'trials') io.serve = async control => {
      driver = fakeLoginDriver(control, codex.auth, root)
      emitTrial(driver)
      return { async close() { state.fired = true; throw fault } }
    }
    if (site === 'report') io.writeLine = line => { if (line.startsWith('tokens:')) { state.fired = true; throw fault } }
    function listFault(argv: string[]) {
      if (argv.join(' ') === codexLoginContainerListArgs().join(' ')) {
        state.lists++
        if (site === 'survivors' && state.lists === 1 || site === 'lease-retire' && state.lists === 3) { state.fired = true; return { code: 1 } }
        if (site === 'lease-close' && state.lists === 3) { state.fired = true; writeFileSync(codex.auth, '{}') }
        if ((site === 'lease-scan' && state.lists === 3) || (site === 'final-scan' && state.lists === 2)) {
          state.fired = true
          writeFileSync(join(output, 'run.log'), codex.tokens.refresh)
        }
        if (site === 'log-ownership' && state.lists === 2) {
          state.fired = true
          renameSync(join(output, 'run.log'), join(root, 'original-log'))
          writeFileSync(join(output, 'run.log'), 'replacement')
        }
      }
      return undefined
    }
    function packFault(argv: string[]) {
      if (argv[0] === 'bun') {
        if (site === 'pack') { state.fired = true; return { code: 1 } }
        if (site === 'stage') { state.fired = true; rmSync(join(repo, 'docker/real-agent-job.sh')) }
        if (site === 'stage-changed') {
          state.fired = true; state.savedStage = stage + '.original'
          renameSync(stage!, state.savedStage!); mkdirSync(stage!)
        }
        if (site === 'interrupted') { state.fired = true; interruptMatrix(signalHandlers) }
      }
      return undefined
    }
    function commandFault(argv: string[]) {
      if (site === 'base-build' && (argv[2] === 'inspect' || argv[0] === 'bash')) { state.fired = true; return { code: 1 } }
      if (site === 'build' && argv[1] === 'build') { state.fired = true; return { code: 1 } }
      if (site === 'image-proof' && argv.includes('codex-probe')) { state.fired = true; return { code: 1 } }
      if (site === 'claude-job' && argv[1] === 'run' && !argv.includes('codex-probe')) { state.fired = true; throw fault }
      if (site === 'container-create' && argv[1] === 'create') { state.fired = true; throw fault }
      if (site === 'lease-postcheck' && argv[1] === 'rm' && argv.at(-1)?.endsWith('-uid')) {
        state.fired = true; writeFileSync(codex.auth, '{}')
      }
      if (site === 'container-cleanup' && argv[1] === 'rm') { state.fired = true; return { code: 1 } }
      if (site === 'job-results' && argv[1] === 'create') { state.fired = true; return { code: 1 } }
      if (site === 'image-cleanup' && argv[1] === 'image' && argv[2] === 'rm') { state.fired = true; return { code: 1 } }
      return undefined
    }
    response = argv => listFault(argv) ?? packFault(argv) ?? commandFault(argv) ?? {}
    return { state, reportFault, cleanup() {
      if (state.savedStage) {
        rmSync(state.savedStage, { recursive: true, force: true })
        rmSync(stage!, { recursive: true, force: true })
      }
    } }
  }

  test.each([...failureSites])('reports failure site %s once after cleanup, without runtime details', async site => {
    const io: MatrixLoginIO = {}
    let unrelatedSignals = 0
    const unrelated = () => { unrelatedSignals++ }
    if (site === 'interrupted') {
      process.on('SIGTERM', unrelated)
      restore.push(() => process.off('SIGTERM', unrelated))
    }
    const fixture = installFailureSite(site, io, process.listeners('SIGTERM'))
    let stageGoneAtReport: boolean | undefined, filesAtReport: string[] | undefined
    const full = ['options', 'inputs', 'runtime-latest', 'claude-job'].includes(site)
    io.onFailure = () => {
      stageGoneAtReport = stage ? !existsSync(stage) : undefined
      filesAtReport = existsSync(output) ? readdirSync(output) : undefined
    }
    try {
      const promise = run(false, !full, false, undefined, io)
      if (['options', 'output-claim', 'stage-changed', 'report'].includes(site)) {
        const error = await expectRejection(promise)
        assertNoLeak(error)
        if (site === 'report') expect(error).toBe(fixture.reportFault)
      } else expect(await promise).toBe(false)
      expect(failures).toHaveLength(1)
      expect(failures[0]!.site).toBe(site)
      if (stage && site !== 'stage-changed') expect(stageGoneAtReport).toBe(true)
      const login = site === 'lease-acquire' ? 'mode'
        : site === 'lease-postcheck' || site === 'lease-close' ? 'json-or-grant' : undefined
      if (site === 'trials') {
        expect(acks).toHaveLength(15)
        expect(failures).toEqual([{ site, withhold: 'discard-after-lease-close', trial: 'none', outcome: 'fail' }])
      } else expect(Object.keys(failures[0]!).sort()).toEqual(login ? ['login', 'site', 'withhold'] : ['site', 'withhold'])
      expect(failures[0]!.login).toBe(login)
      expect(MATRIX_WITHHOLD_PATHS).toContain(failures[0]!.withhold)
      expect(JSON.stringify(failures)).not.toContain(root)
      if (['lease-close', 'lease-retire', 'container-create'].includes(site)) expect(failures[0]!.withhold).toBe('discard-after-lease-close')
      if (site === 'lease-scan' || site === 'final-scan') expect(failures[0]!.withhold).toBe('final-scan-match')
      if (site === 'log-ownership') expect(failures[0]!.withhold).toBe('log-ownership')
      if (['lease-close', 'lease-retire', 'lease-scan', 'final-scan', 'log-ownership', 'container-create'].includes(site)) {
        expect(filesAtReport).toEqual([])
        expectWithheld()
      }
      if (site === 'lease-acquire') expect(calls).toEqual([])
      expect(unrelatedSignals).toBe(0)
      if (!['options', 'output-claim', 'lease-acquire', 'inputs', 'plan'].includes(site)) expect(fixture.state.fired).toBe(true)
    } finally { fixture.cleanup() }
  })

  test.each(['throw', 'reject'] as const)('first failure survives cleanup and a sink that will %s', async sink => {
    response = argv => argv[1] === 'build' || argv[1] === 'image' && argv[2] === 'rm' ? { code: 1 } : {}
    expect(await run(false, true, false, undefined, { onFailure() {
      if (sink === 'throw') throw new Error('sink failure')
      return Promise.reject(new Error('sink failure'))
    } })).toBe(false)
    expect(failures).toEqual([{ site: 'build', withhold: 'none' }])
  })

  test('a login failure in close keeps the independent earlier matrix step', async () => {
    let lists = 0
    response = argv => {
      if (argv[1] === 'build') return { code: 1 }
      if (argv.join(' ') === codexLoginContainerListArgs().join(' ') && ++lists === 2) {
        // The build has already failed; close now checks this host grant.
        writeFileSync(codex.auth, '{}')
      }
      return {}
    }
    expect(await run(false, true)).toBe(false)
    expect(lists).toBe(2)
    expect(failures).toEqual([{ site: 'build', withhold: 'discard-after-lease-close', login: 'json-or-grant' }])
    expectWithheld()
  })

  test.each([
    ['output-claim', false], ['output-claim withhold=none', false], ['"site":"output-claim"', false],
    [',"heavySite":{"site":"output-claim"', false], ['"exportHash":null,"heavySite":', false],
    ['login=json-or-grant; collab1 part missing or invalid', false], ['heavySite', false], ['site', false],
    ['%2C%22heavySite%22', false], ['boundaryControlNeverPresent7', true],
  ] as const)('prior-generation mask %j protects claim boundaries (keep=%s)', async (collision, keep) => {
    mkdirSync(output)
    const error = await expectRejection(run(true, true, false, undefined, { priorSecrets: new Set([collision]) }))
    assertNoLeak(error)
    expect(failures).toEqual(keep ? [{ site: 'output-claim', withhold: 'none' }] : [])
    expect(readdirSync(output)).toEqual([])
    expect(calls).toEqual([])
  })

  test.each(['json-or-grant', 'login=json-or-grant', 'lease-acquire withhold=none'])('rejected account ID collision %j cannot enter failure diagnostics', async collision => {
    writeFileSync(codex.auth, JSON.stringify({ tokens: { account_id: collision } }))
    expect(await run(false, true)).toBe(false)
    expect(retained.has(collision)).toBe(true)
    expect(failures).toEqual(collision === 'json-or-grant' ? [{ site: 'lease-acquire', withhold: 'none' }] : [])
    expect(JSON.stringify(failures)).not.toContain(collision)
    expect(calls).toEqual([])
  })

  test.each(['output-claim', 'output-claim withhold=none'])('CLI required-field collision %j uses the field-free fallback', collision => {
    mkdirSync(output)
    const child = runInFakeHome({ scriptPath: join(import.meta.dir, '../scripts/real-agent-matrix.ts'),
      args: ['--codex-only', '--plan', '--output', output], home: root,
      cwd: join(import.meta.dir, '..'), tools: ['bun'], timeoutMs: 3000, env: { CI_OPENAI_API_KEY: collision } })
    expect(child.observedHomedir).toBe(root)
    assertNoLeak(child)
    expect(child.status).toBe(1)
    expect(child.stderr.trim().split('\n').at(-1)).toBe('FAIL: real-agent-matrix')
    expect(child.stderr).not.toContain(collision)
    expect(readdirSync(output)).toEqual([])
  })

  test.each(['json-or-grant', 'lease-acquire withhold=none'])('CLI omits rejected-grant diagnostic collision %j', collision => {
    writeFileSync(codex.auth, JSON.stringify({ tokens: { account_id: collision } }))
    const child = runInFakeHome({ scriptPath: join(import.meta.dir, '../scripts/real-agent-matrix.ts'),
      args: ['--codex-only', '--output', output], home: root,
      cwd: join(import.meta.dir, '..'), tools: ['bun'], timeoutMs: 3000, env: { CODEX_HOME: codex.home } })
    expect(child.observedHomedir).toBe(root)
    assertNoLeak(child)
    expect(child.status).toBe(1)
    expect(child.stderr.trim()).toBe(collision === 'json-or-grant'
      ? 'FAIL: real-agent-matrix: site=lease-acquire withhold=none' : 'FAIL: real-agent-matrix')
    expect(child.stderr).not.toContain(collision)
  })

  test.each((['bad frame', 'EOF', 'read error'] as const).flatMap(damage => ['before', 'after'].map(when => [damage, when] as const)))(
    '%s on the first trial keeps its failure site %s connect', async (damage, when) => {
      let pipes: HeldTrial | undefined, releaseConnect!: () => void
      const connect = new Promise<void>(resolve => { releaseConnect = resolve })
      heldTrial = { index: 0, hold(held) { pipes = held } }
      const pending = run(false, true, false, undefined, { async serve(control) {
        driver = fakeLoginDriver(control, codex.auth, root)
        emitTrial(driver)
        await connect
        return { async close() {} }
      } })
      try {
        for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
        expect(pipes).toBeDefined()
        if (when === 'after') { releaseConnect(); for (let i = 0; i < 5; i++) await clock.flush() }
        if (damage === 'EOF') pipes!.eof()
        else if (damage === 'read error') pipes!.failStdout()
        else pipes!.stderr(Buffer.from('not-a-trial-frame\n'))
        for (let i = 0; i < 100 && !kills.includes('SIGKILL'); i++) await clock.flush()
        expect(kills).toContain('SIGKILL')
      } finally { releaseConnect(); await pending }
      expect(await pending).toBe(false)
      expect(failures).toEqual([damage === 'read error' && when === 'before'
        ? { site: 'container-start', withhold: 'discard-after-lease-close' }
        : { site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac11:1',
            outcome: damage === 'read error' ? 'fail' : 'frame-refused' }])
      expect(acks).toEqual([])
      expectWithheld()
    })

  test.each([
    ...(['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'] as const).map(word => ({ word, split: false })),
    { word: 'turn-failed', split: true } as const,
  ].flatMap(row => (['stdout-first', 'fence-first'] as const).map(order => ({ ...row, order }))))(
    'R1 actual reporter/parser preserves $word with $order EOF and split=$split', async ({ word, split, order }) => {
      let pipes!: HeldTrial
      heldTrial = { index: 7, hold(held) { pipes = held } }
      const pending = run(false, true, false, undefined, { async serve(control) {
        driver = fakeLoginDriver(control, codex.auth, root)
        emitTrial(driver)
        return { async close() { throw new Error('secondary cleanup failure') } }
      } })
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      expect(pipes).toBeDefined()
      const job = runTrial(root, '0', [trialNative, `recorded: codex-stop ${word}`], releaseLine, { auth: [], invocation: codexResults()[7]! })
      if (order === 'stdout-first') {
        pipes.closeStdout()
        await clock.flush()
        expect(kills).toEqual([])
      }
      const fence = Buffer.from(job.stderr)
      if (split) {
        pipes.stderr(fence.subarray(0, -1))
        await clock.flush()
        expect(kills).toEqual([])
        expect(acks).toHaveLength(7)
        pipes.stderr(fence.subarray(-1))
      } else pipes.stderr(fence)
      if (order === 'fence-first') pipes.closeStdout()
      expect(await pending).toBe(false)
      expect(acks).toHaveLength(7)
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2', outcome: word }])
      expect(matrixFailureLine(failures[0]!)).toBe(`FAIL: real-agent-matrix: site=trials withhold=discard-after-lease-close trial=ac15:2 outcome=${word}`)
      expectWithheld()
    })

  test.each(['stdout-first', 'stderr-first'] as const)(
    'R1 last successful frame still needs both pipes with %s EOF', async order => {
      let pipes!: HeldTrial
      heldTrial = { index: 14, hold(held) { pipes = held } }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      expect(pipes).toBeDefined()
      if (order === 'stdout-first') { pipes.result(); pipes.closeStdout() }
      else { pipes.stderr(); pipes.closeStderr() }
      await clock.flush()
      expect(acks).toHaveLength(14)
      expect(kills).toEqual([])
      if (order === 'stdout-first') pipes.stderr()
      else pipes.result()
      expect(await pending).toBe(true)
      expect(acks).toHaveLength(15)
      expect(failures).toEqual([])
    })

  test.each(['missing', 'incomplete', 'unknown', 'wrong trial', 'multiple', 'extra byte', 'unterminated stdout', 'stderr error'] as const)(
    'R1 stdout EOF then %s stays generic, withheld and unacknowledged', async damage => {
      let pipes!: HeldTrial
      heldTrial = { index: 7, hold(held) { pipes = held } }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      const row = codexResults()[7]!
      const fence = `cscb-trial-stop ${row.script}:${row.trial} turn-failed\ncscb-trial-end ${row.script}:${row.trial}\n`
      if (damage === 'unterminated stdout') pipes.result(Buffer.from('unfinished'))
      pipes.closeStdout()
      if (damage === 'stderr error') pipes.failStderr()
      else {
        const text = damage === 'incomplete' ? fence.slice(0, -1) : damage === 'unknown' ? fence.replace('turn-failed', 'unknown')
          : damage === 'wrong trial' ? fence.replaceAll(':2', ':3') : damage === 'multiple' ? fence + fence
          : damage === 'extra byte' ? fence + 'x' : ''
        if (text) pipes.stderr(Buffer.from(text))
        pipes.closeStderr()
      }
      expect(await pending).toBe(false)
      expect(acks).toHaveLength(7)
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2',
        outcome: damage === 'stderr error' ? 'fail' : 'frame-refused' }])
      expectWithheld()
    })

  test.each(['EOF before exit', 'exit before EOF', 'split fence after exit'] as const)(
    'R1 missing control %s exhausts the original drain bound without extending it', async order => {
      let pipes!: HeldTrial
      heldTrial = { index: 7, hold(held) { pipes = held } }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      if (order === 'EOF before exit') pipes.closeStdout()
      else pipes.exit()
      await clock.flush()
      expect(kills).toEqual([])
      await clock.advance(500)
      if (order === 'EOF before exit') pipes.exit()
      else pipes.closeStdout()
      await clock.advance(499)
      expect(kills).toEqual([])
      if (order === 'split fence after exit') pipes.stderr(Buffer.from('cscb-trial-stop '))
      await clock.advance(1)
      expect(await pending).toBe(false)
      expect(kills).toContain('SIGKILL')
      expect(acks).toHaveLength(7)
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2', outcome: 'frame-refused' }])
      expectWithheld()
    })

  test.each(['EOF first', 'exit first'] as const)(
    'R1 complete stop after 999 ms of drain still carries the word (%s)', async order => {
      let pipes!: HeldTrial
      heldTrial = { index: 7, hold(held) { pipes = held } }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      if (order === 'exit first') pipes.exit()
      else pipes.closeStdout()
      await clock.advance(999)
      expect(kills).toEqual([])
      const row = codexResults()[7]!
      pipes.stderr(Buffer.from(`cscb-trial-stop ${row.script}:${row.trial} turn-failed\ncscb-trial-end ${row.script}:${row.trial}\n`))
      expect(await pending).toBe(false)
      expect(acks).toHaveLength(7)
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2', outcome: 'turn-failed' }])
      expectWithheld()
    })

  test.each(['fence', 'stdout error', 'timeout'] as const)(
    'R1 a pending EOF does not override the earlier %s', async event => {
      let pipes!: HeldTrial
      heldTrial = { index: 7, hold(held) { pipes = held } }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      if (event === 'timeout') await clock.advance(MATRIX_TIMEOUT_MS)
      else if (event === 'stdout error') { pipes.failStdout(); pipes.closeStderr() }
      else { pipes.stderr(Buffer.from('bad-fence\n')); pipes.closeStdout() }
      expect(await pending).toBe(false)
      expect(acks).toHaveLength(7)
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2',
        outcome: event === 'timeout' ? 'timeout' : event === 'stdout error' ? 'fail' : 'frame-refused' }])
      expectWithheld()
    })

  test.each([
    [0, 'fence first', 'ac11:1'],
    [7, 'matching fence', 'ac15:2'],
    [7, 'bad fence', 'ac15:2'],
    [7, 'approval refusal', 'ac15:2'],
    [7, 'EOF', 'ac15:2'],
    [7, 'EOF first', 'ac15:2'],
    [14, 'fence first', 'ac106:3'],
  ] as const)(
    'trial read error after %i approvals racing %s keeps trial=%s', async (index, race, trial) => {
      let pipes!: HeldTrial
      heldTrial = { index, hold(held) { pipes = held } }
      if (race === 'approval refusal') {
        const rows = codexResults()
        rows[index]!.model = 'wrong-model'
        response = argv => argv[1] === 'create' ? { text: codexLog(rows) } : {}
      }
      const pending = run(false, true)
      for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
      await clock.flush()
      const before = pipes.reads.stdout
      pipes.result()
      await clock.flush()
      // Both readers are waiting. Deliver the two events in the same turn.
      const reads = pipes.reads.stdout, grants = acks.length
      if (race === 'EOF first') pipes.closeStderr()
      else if (race === 'fence first') pipes.stderr()
      pipes.failStdout()
      if (race === 'EOF') pipes.closeStderr()
      else if (race === 'bad fence') pipes.stderr(Buffer.from('bad fence\n'))
      else if (race === 'matching fence' || race === 'approval refusal') pipes.stderr()
      expect(await pending).toBe(false)
      expect(reads).toBe(before + 1)
      expect(grants).toBe(index)
      expect(acks).toHaveLength(race === 'matching fence' || race === 'fence first' ? index + 1 : index)
      expectWithheld()
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial,
        outcome: race === 'EOF first' ? 'frame-refused' : 'fail' }])
    })

  test.each([[0, 'none'], [7, 'ac15:2']] as const)('bridge abort after %i approvals keeps trial=%s through EOF and close', async (index, trial) => {
    let pipes: HeldTrial | undefined, abort!: () => void
    heldTrial = { index, hold(held) { pipes = held } }
    const pending = run(false, true, false, undefined, { async serve(control, _root, io) {
      driver = fakeLoginDriver(control, codex.auth, root)
      emitTrial(driver)
      abort = () => io.onAbort!('bridge-unclean-close')
      return { async close() { throw new Error('secondary close fault') } }
    } })
    for (let i = 0; i < 100 && !pipes; i++) await clock.flush()
    await clock.flush()
    abort()
    pipes!.eof()
    expect(await pending).toBe(false)
    expect(acks).toHaveLength(index)
    expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial, outcome: 'fail' }])
    expectWithheld()
  })

  test.each(['different planned row', 'foreign script', 'masked outcome'] as const)(
    'approval refusal uses the eighth planned invocation despite a %s', async kind => {
      const rows = codexResults(), planned = rows[7]!
      const forged = kind === 'foreign script' ? { ...planned, script: fakeToken('', 'untrusted-script') } : rows[14]!
      const text = codexLog(rows).replace(resultLine(planned), resultLine(forged))
      response = argv => argv[1] === 'create' ? { text } : {}
      const masked = kind === 'masked outcome'
      expect(await run(false, true, false, undefined, { priorSecrets: new Set(masked ? ['approve-refused'] : []) })).toBe(false)
      expect(acks).toHaveLength(7)
      expectWithheld()
      expect(failures).toEqual(masked ? [] : [
        { site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2', outcome: 'approve-refused' },
      ])
      expect(matrixFailureLine(failures[0] ?? null)).toBe(masked ? 'FAIL: real-agent-matrix'
        : 'FAIL: real-agent-matrix: site=trials withhold=discard-after-lease-close trial=ac15:2 outcome=approve-refused')
    })

  test('a failed Claude debug copy and throwing fallback writer report before successful removal', async () => {
    response = argv => argv[1] === 'cp' ? { code: 1 } : {}
    let refusedReports = 0
    expect(await run(false, false, false, line => {
      if (line === 'recorded: evidence incomplete (Claude debug)') {
        refusedReports++
        throw new Error('synthetic fallback report failure')
      }
    })).toBe(false)
    expect(refusedReports).toBe(2)
    expect(failures).toEqual([{ site: 'report', withhold: 'none' }])
    expect(calls.filter(call => call.argv[1] === 'rm')).toHaveLength(1)
    expect(calls.some(call => call.argv[1] === 'image' && call.argv[2] === 'rm')).toBe(true)
    expect(jobsRun()).toHaveLength(1)
  })

  test.each([true, false])('passing matrix (planOnly=%s) never calls the failure sink', async planOnly => {
    expect(await run(planOnly, true)).toBe(true)
    expect(failures).toEqual([])
  })

  test.each(['options', 'output-claim', 'login', 'pass'] as const)('standalone matrix CLI reports %s outside its output directory', kind => {
    if (kind === 'output-claim') mkdirSync(output)
    const child = runInFakeHome({
      scriptPath: join(import.meta.dir, '../scripts/real-agent-matrix.ts'),
      args: ['--codex-only', ...(kind === 'login' ? [] : ['--plan']), '--output', output, ...(kind === 'options' ? ['--invalid-option'] : [])],
      home: root, cwd: join(import.meta.dir, '..'), tools: ['bun'], timeoutMs: 3000,
    })
    expect(child.observedHomedir).toBe(root)
    assertNoLeak(child)
    expect(child.status).toBe(kind === 'pass' ? 0 : 1)
    const lines = child.stderr.split('\n').filter(line => line.startsWith('FAIL: real-agent-matrix: site='))
    expect(lines).toEqual(kind === 'pass' ? [] : [kind === 'login'
      ? 'FAIL: real-agent-matrix: site=lease-acquire withhold=none login=config'
      : `FAIL: real-agent-matrix: site=${kind} withhold=none`])
    if (kind === 'pass') expect(child.payloadStdout).toMatch(/REAL-AGENT-CODEX-PLAN /)
    else if (kind === 'login') {
      expect(readFileSync(join(output, 'run.log'), 'utf8')).not.toContain(' login=')
      expect(readdirSync(output)).toEqual(['run.log'])
    }
    else expect(existsSync(join(output, 'run.log'))).toBe(false)
  })

  test.each(['equal', 'ancestor', 'descendant', 'linked', 'link-parent', 'traversal', 'existing'] as const)(
    'refuses %s matrix output before login admission, preserving seeded data', async kind => {
      const seed = join(root, 'seed'), alias = join(root, 'alias')
      mkdirSync(seed)
      const original = readFileSync(codex.auth)
      writeFileSync(join(seed, 'keep'), original)
      mkdirSync(join(codex.home, 'nested'))
      symlinkSync(kind === 'traversal' ? join(codex.home, 'nested') : kind === 'link-parent' ? codex.home : seed, alias)
      const requested = { equal: codex.home, ancestor: root, descendant: join(codex.home, 'new'),
        linked: alias, 'link-parent': join(alias, 'new'), traversal: alias + '/../new', existing: seed }[kind]
      const options = matrixOptions(['--output', requested], repo)
      const error = await expectRejection(runMatrix(options, { async serve() { throw new Error('unexpected admission') } }))
      expectMatrixRefusal(error, kind === 'existing' || kind === 'linked'
        ? 'Matrix output must be a new private directory' : 'Codex login home must be separate from all build inputs.')
      expect(calls).toEqual([])
      expect(stdout).toEqual([])
      expect(existsSync(join(requested, 'run.log'))).toBe(false)
      expect(existsSync(join(codex.home, 'codex-login.lock'))).toBe(false)
      expect(readdirSync(seed)).toEqual(['keep'])
      for (const path of [join(seed, 'keep'), codex.auth]) expect(readFileSync(path).equals(original)).toBe(true)
    })

  test.each(['early', 'before-publish', 'closing', 'replaced-before-publish', 'replaced-closing', 'failed-removal-closing'] as const)(
    'owned matrix output scan at %s rejects leaks and never discards another directory', async kind => {
      const replaced = kind.startsWith('replaced'), closing = kind.endsWith('closing')
      const saved = join(root, 'owned'), planted = join(output, 'diagnostic')
      const token = kind === 'early' ? codex.tokens.refresh : fakeCodexGrant('rotated').json.tokens.access_token
      let lists = 0, inserted = false
      let failedRemoval = false
      if (kind === 'failed-removal-closing') {
        const unlink = matrixFs.unlinkSync
        const fault = spyOn(matrixFs, 'unlinkSync').mockImplementation(path => {
          if (path !== planted) return unlink(path)
          failedRemoval = true
          throw new Error('synthetic removal failure')
        })
        restore.push(() => fault.mockRestore())
      }
      refresh = 'rotated'
      response = argv => {
        if (argv.join(' ') === codexLoginContainerListArgs().join(' ')) {
          lists++
          if (lists === (kind === 'early' ? 1 : closing ? 3 : 2)) {
            expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
            expect(existsSync(join(output, 'codex-docker.log'))).toBe(closing)
            expect(statSync(output).mode & 0o777).toBe(0o700)
            if (replaced) { renameSync(output, saved); mkdirSync(output) }
            writeFileSync(planted, token)
            inserted = true
            if (kind === 'early') return { code: 1 }
          }
        }
        return {}
      }
      expect(await run(false, true)).toBe(false)
      expect(inserted).toBe(true)
      expect(acks).toHaveLength(kind === 'early' ? 0 : 15)
      expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
      expect(stdout.at(-1)).toMatch(/^REAL-AGENT-CODEX-VERDICT FAIL /)
      if (kind === 'failed-removal-closing') {
        expect(failedRemoval).toBe(true)
        expectWithheld()
        expect(readFileSync(codex.auth).equals(fakeCodexGrant(refresh).bytes)).toBe(true)
        return
      }
      if (replaced) {
        expect(readdirSync(output)).toEqual(['diagnostic'])
        expect(readFileSync(planted, 'utf8') === token).toBe(true)
        output = saved // Only the directory the runner created is evidence.
      } else expect(existsSync(planted)).toBe(false)
      expect(existsSync(join(output, 'codex-docker.log'))).toBe(closing)
    })

  test.each(['source-link', 'hardlink', 'normalized', 'destination', 'release checkout with ambient kit'] as const)(
    'Claude-only admission and heavy staging refuse %s before pack, login or copy', async kind => {
      const place = join(root, 'stage')
      mkdirSync(place)
      if (kind === 'source-link') symlinkSync(join(repo, 'tests'), join(root, 'link'))
      if (kind === 'hardlink') linkSync(codex.auth, join(repo, 'tests/other'))
      if (kind === 'normalized') {
        mkdirSync(join(root, 'away/deep'), { recursive: true })
        symlinkSync(join(root, 'away/deep'), join(root, 'jump'))
        symlinkSync(join(repo, 'tests'), join(root, 'inputs'))
      }
      if (kind === 'release checkout with ambient kit') {
        process.env.CSCB_AD_KIT_DIR = join(root, 'kit')
        mkdirSync(process.env.CSCB_AD_KIT_DIR)
        process.env.CSCB_AD_SRC_DIR = codex.home
      } else {
        process.env.CODEX_HOME = { 'source-link': join(root, 'link'), hardlink: codex.home,
          normalized: root + '/jump/../inputs', destination: join(place, 'login') }[kind]
      }
      let error: unknown
      try { stageMatrixInputs(repo, place, process.env) } catch (caught) { error = caught }
      const reason = 'Codex login home must be separate from all build inputs.'
      expectMatrixRefusal(error, reason)
      expect(readdirSync(place)).toEqual([])
      expectMatrixRefusal(await expectRejection(runMatrix({ repo, output: kind === 'destination' ? place : output,
        planOnly: false, claudeVersions: ['2.1.304'] })), reason)
      expect(calls).toEqual([])
      expect(existsSync(join(codex.home, 'codex-login.lock'))).toBe(false)
      expect(existsSync(join(output, 'run.log'))).toBe(false)
    })

  test.each((['before-publish', 'closing'] as const).flatMap(phase =>
    (['symlink', 'hardlink', 'regular', 'unreadable'] as const).map(kind => [phase, kind] as const)))(
    'matrix log at %s refuses %s without redirecting diagnostics or releasing the lease', async (phase, kind) => {
      refresh = 'rotated'
      const log = join(output, 'run.log'), saved = join(root, 'original.log'), external = join(root, 'outside')
      const sibling = join(output, 'unreadable'), lock = join(codex.home, 'codex-login.lock')
      const closing = phase === 'closing'
      let lists = 0, snapshot: Buffer | undefined, socket: { stop(closeActive: boolean): void } | undefined
      response = argv => {
        if (argv.join(' ') === codexLoginContainerListArgs().join(' ') && ++lists === (closing ? 3 : 2)) {
          expect(probeFlock(lock)).toBe('held')
          expect(existsSync(join(output, 'job-codex.json'))).toBe(closing)
          if (kind !== 'unreadable') {
            renameSync(log, saved)
            snapshot = readFileSync(saved)
            if (kind === 'symlink') symlinkSync(codex.auth, log)
            if (kind === 'regular') writeFileSync(log, 'replacement', { mode: 0o600 })
            if (kind === 'hardlink') {
              // A separate target lets the host login postcheck reach the scan.
              writeFileSync(external, 'outside', { mode: 0o600 })
              linkSync(external, log)
            }
          }
          // An unreadable sibling forces the diagnostic path even for a
          // skipped log. The clean regular replacement must fail on identity alone.
          if (kind !== 'regular') socket = Bun.listen({ unix: sibling, socket: { data() {} } })
        }
        return {}
      }
      try {
        expect(await run(false, true)).toBe(false)
        expect(acks).toHaveLength(15)
        expect(lists).toBe(3)
        expectWithheld()
        expect(stdout.at(-1)).toMatch(/^REAL-AGENT-CODEX-VERDICT FAIL /)
        expect(readFileSync(codex.auth).equals(fakeCodexGrant(refresh).bytes)).toBe(true)
        if (kind !== 'regular') expect(socket).toBeDefined()
        if (kind !== 'unreadable') {
          expect(readFileSync(saved).equals(snapshot!)).toBe(true)
          assertNoLeak(writtenFile(saved))
        }
        if (kind === 'hardlink') expect(readFileSync(external, 'utf8')).toBe('outside')
      } finally {
        socket?.stop(true)
        rmSync(sibling, { force: true })
      }
    })

  test('a replaced pack stage is refused before hashing, staging or building and is never adopted', async () => {
    const owned = join(root, 'pack-original')
    let swapped = ''
    response = argv => {
      if (argv[0] === 'bun') {
        swapped = dirname(argv[argv.indexOf('--filename') + 1]!)
        renameSync(swapped, owned)
        mkdirSync(swapped)
        writeFileSync(join(swapped, 'package.tgz'), codex.tokens.access)
      }
      return {}
    }
    try {
      expectMatrixRefusal(await expectRejection(run(false, true)), 'Matrix staging directory changed')
      expect(swapped).not.toBe('')
      expect(readdirSync(swapped)).toEqual(['package.tgz'])
      expect(readFileSync(join(swapped, 'package.tgz'), 'utf8') === codex.tokens.access).toBe(true)
      expect(calls.some(c => c.argv[1] === 'build')).toBe(false)
      expect(stdout.join('')).not.toContain('packed production sha256=')
      expect(handoffs).toBe(0)
    } finally {
      if (swapped) rmSync(swapped, { recursive: true, force: true })
    }
  })

  test('heavy staging pins the executable inputs and excludes the login and unrelated files', () => {
    const place = join(root, 'stage')
    mkdirSync(place)
    writeFileSync(join(repo, 'docker/unlisted'), codex.tokens.refresh)
    stageMatrixInputs(repo, place, process.env)
    for (const file of ['ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts', 'ci-live/lib/credential-text.ts', 'scripts/codex-auth-evidence.ts',
      'docker/Dockerfile.real-agent.dockerignore', 'docker/real-agent-codex-job.sh']) {
      const source = join(repo, file), target = join(place, file)
      const bytes = readFileSync(source)
      writeFileSync(source, 'changed after staging')
      expect(readFileSync(target).equals(bytes)).toBe(true)
    }
    expect(existsSync(join(place, 'docker/unlisted'))).toBe(false)
    assertNoLeak(writtenFile(place))
  })

  test('a failed trial can hand off a stopped, persisted login without concealing the failure', async () => {
    const rows = codexResults()
    rows[0]!.exit = 1
    refresh = 'failed-trial'
    response = argv => argv.includes('/opt/cscb-ci/real-agent-codex-job.sh') ? { code: 1, text: codexLog(rows) } : {}
    expect(await run(false, true)).toBe(false)
    expect(acks).toEqual(Array(15).fill('next\n'))
    expect(activations).toEqual(Array(75).fill(true))
    expect(readFileSync(codex.auth).equals(fakeCodexGrant(refresh).bytes)).toBe(true)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
    expect(existsSync(join(output, 'job-codex.json'))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-CODEX-VERDICT FAIL /)
  })

  test('every heavy handoff uses the persisted private rename and starts after cleanup', async () => {
    refresh = 'rotated'
    const before = statSync(codex.auth)
    expect(await run(false, true)).toBe(true)
    expect(handoffs).toBe(75)
    expect(activations).toEqual(Array(75).fill(true))
    const exported = readdirSync(output).map(file => readFileSync(join(output, file), 'utf8')).join('\n')
    for (const grant of [fakeCodexGrant(), fakeCodexGrant(refresh)]) {
      const hash = createHash('sha256').update(grant.bytes).digest('hex')
      expect([hash, ...Object.values(grant.json.tokens)].some(secret => exported.includes(secret))).toBe(false)
    }
    expect(existsSync(driver!.auth)).toBe(false)
    expect(readFileSync(codex.auth).equals(fakeCodexGrant(refresh).bytes)).toBe(true)
    expect(statSync(codex.auth).ino).toBe(before.ino)
    for (const token of [...Object.values(codex.tokens), ...Object.values(fakeCodexGrant(refresh).json.tokens)]) expect(retained.has(token)).toBe(true)
    const args = codexRuns()[0]!.argv
    expect(args.slice(0, 6)).toEqual(['docker', 'create', '--interactive', '--init', '--log-driver', 'none'])
    expect(args.filter(arg => arg === '--tmpfs')).toHaveLength(1)
    expect(args[args.indexOf('--tmpfs') + 1]).toBe(ciRunner.CODEX_TMPFS)
    expect(args[args.indexOf('--ulimit') + 1]).toBe('core=0')
    expect(calls.find(c => c.argv[1] === 'start')!.argv).toEqual(['docker', 'start', '--attach', '--interactive', containerId])
  })

  test.each(['no-tmpfs', 'wrong-tmpfs', 'extra-tmpfs', 'extra-bind', 'scratch-file', 'readonly', 'core', 'logging', 'label', 'caps'] as const)(
    'heavy %s inspection blocks the first writer and all trial grants', async fault => {
      inspectionFault = row => {
        const host = row.HostConfig, mount = row.Mounts[0]!
        if (fault === 'no-tmpfs') host.Tmpfs = {}
        if (fault === 'wrong-tmpfs') host.Tmpfs['/tmp'] = 'ro'
        if (fault === 'extra-tmpfs') host.Tmpfs['/other'] = 'rw'
        if (fault === 'extra-bind' || fault === 'scratch-file') row.Mounts.push({ ...mount, Source: fault === 'extra-bind' ? codex.home : codex.auth,
          Destination: fault === 'extra-bind' ? '/home/testuser/.codex' : '/tmp/auth.json' })
        if (fault === 'readonly') mount.RW = false
        if (fault === 'core') host.Ulimits[0]!.Hard = -1
        if (fault === 'logging') host.LogConfig.Type = 'json-file'
        if (fault === 'label') row.Config.Labels['cscb.codex-login'] = 'false'
        if (fault === 'caps') host.MemorySwap++
      }
      expect(await run(false, true)).toBe(false)
      expect(driver).toBeUndefined()
      expect(acks).toEqual([])
      expect(calls.some(call => call.argv[1] === 'rm' && call.argv.at(-1) === containerId)).toBe(true)
      expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
    })

  test('b.61y keeps Claude debug/pane evidence before removing a failed job container', async () => {
    response = argv => argv[1] === 'run' && !argv.includes('codex-probe') ? { code: 1 } : {}
    expect(await run()).toBe(false)
    const copy = calls.findIndex(c => c.argv[0] === 'docker' && c.argv[1] === 'cp')
    const removal = calls.findIndex(c => c.argv[0] === 'docker' && c.argv[1] === 'rm')
    expect(copy).toBeGreaterThan(-1)
    expect(copy).toBeLessThan(removal)
    expect(calls[copy]!.argv[2]).toMatch(/:\/tmp\/cscb-real-evidence\/\.$/)
    expect(calls[copy]!.argv[3]).toBe(join(output, 'evidence-job-1'))
    const job = readFileSync(join(import.meta.dir, '../docker/real-agent-job.sh'), 'utf8')
    expect(job).toContain('REAL_AGENT_EVIDENCE_DIR=')
    const helper = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
    expect(helper).toContain('--debug-to-stderr')
  })
  test('b.yqh failed job retains redacted server, AD shim and receipt journals after scenario teardown', async () => {
    const scenario = join(root, 'scenario'), evidence = join(root, 'container-evidence')
    const invocation = 'test-32-fmk-real-order.sh-trial-1'
    const directory = join(evidence, invocation)
    const stateDirs = ['thread-strict-state', 'thread-open-state'].map(name => join(scenario, name))
    const shimLog = join(scenario, 'ad/bin/agent-director-shim.log')
    const secret = fakeToken('', 'retained-evidence'), token = fakeToken('xoxb-', 'retained-pattern')
    const expected: Record<string, string> = { 'claude-debug-1.log': 'existing Claude debug\n' }
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'claude-debug-1.log'), expected['claude-debug-1.log']!)
    for (const stateDir of stateDirs) {
      for (const path of ['server.log', 'queue/p_alpha.jsonl', 'receipt-history/p_alpha.jsonl']) {
        const relative = `${stateDir.split('/').at(-1)}/${path}`
        mkdirSync(dirname(join(stateDir, path)), { recursive: true })
        if (path.endsWith('.jsonl')) {
          writeFileSync(join(stateDir, path), JSON.stringify({ kind: 'refused', seq: 1, reason: `${secret} ${token}` }) + '\n')
          expected[relative] = JSON.stringify({ kind: 'refused', seq: 1, reason: '[redacted] [redacted]' }) + '\n'
        } else {
          writeFileSync(join(stateDir, path), `retained ${relative}: ${secret} ${token}\nAuthorization: Bearer hidden\n`)
          expected[relative] = `retained ${relative}: [redacted] [redacted]\n[credential header withheld]\n`
        }
      }
    }
    mkdirSync(dirname(shimLog), { recursive: true })
    writeFileSync(shimLog, `send-keys outcome=not_started ${secret} ${token}\n`)
    expected['agent-director-shim.log'] = 'send-keys outcome=not_started [redacted] [redacted]\n'

    // Required seam: run this real collector from the scenario's EXIT hook,
    // before scenario.sh removes HOME and every registered state directory.
    // Namespace lookup keeps the pre-fix missing export local to this test.
    const capture = Reflect.get(realDebugLog, 'captureScenarioEvidence') as undefined | ((
      options: { directory: string; stateDirs: readonly string[]; shimLog: string },
      env: Record<string, string | undefined>,
    ) => void | Promise<void>)
    expect(typeof capture).toBe('function')
    await capture!({ directory, stateDirs, shimLog }, { EVIDENCE_TEST_SECRET: secret })
    rmSync(scenario, { recursive: true, force: true })
    response = argv => {
      if (argv[0] === 'docker' && argv[1] === 'run' && !argv.includes('codex-probe')) return { code: 1 }
      if (argv[0] === 'docker' && argv[1] === 'cp' && argv[2]?.endsWith(':/tmp/cscb-real-evidence/.')) {
        cpSync(evidence, argv[3]!, { recursive: true })
      }
      return {}
    }
    expect(await run()).toBe(false)
    const kept = join(output, 'evidence-job-1', invocation)
    const files = [...new Bun.Glob('**/*').scanSync({ cwd: kept, onlyFiles: true })]
    expect(files).toEqual(expect.arrayContaining(Object.keys(expected)))
    assertNoLeak({ stdout, stderr, evidence: writtenFile(kept) })
    for (const [path, content] of Object.entries(expected)) expect(readFileSync(join(kept, path), 'utf8')).toBe(content)
  })
  test.each(['complete', 'missing', 'failed', 'copy failure'] as const)('b.61y %s debug evidence is reported without changing a passing matrix verdict', async mode => {
    response = argv => {
      if (argv[0] !== 'docker' || argv[1] !== 'cp') return {}
      if (mode === 'copy failure') return { code: 1 }
      if (mode !== 'missing') {
        const directory = join(argv[3]!, 'script-trial-1')
        mkdirSync(directory)
        writeFileSync(join(directory, 'native.log'), 'opaque debug evidence\n')
        writeFileSync(join(directory, 'native.log.status.json'), JSON.stringify({
          opened: true, complete: mode === 'complete', failed: mode === 'failed', drained: true,
          drained_bytes: 100, dropped_lines: 0, dropped_bytes: 0,
        }))
      }
      return {}
    }
    expect(await run()).toBe(true)
    expect(stdout.join('').includes('recorded: evidence incomplete (Claude debug)')).toBe(mode !== 'complete')
    expect(calls.filter(c => c.argv[0] === 'docker' && c.argv[1] === 'rm').length).toBeGreaterThanOrEqual(3)
  })
  test.each([[false, false, undefined], [true, false, undefined], [false, true, undefined], [true, true, undefined], [false, true, [15]], [true, true, [15]]] as [boolean, boolean, number[] | undefined][])('explicit Claude execution skips Codex login and latest lookup, failed=%s, aiOnly=%s, criteria=%j', (failed, aiOnly, aiCriteria) => {
    return (async () => {
      const versions = ['2.1.304', MIN_CLAUDE_CODE_VERSION]
      const jobs = selectedClaudePlan(versions, gates(), heavyNames(), aiOnly, aiCriteria)
      process.env.CODEX_HOME = join(root, 'absent-login')
      latestResponse = async () => { throw new Error('unexpected latest lookup') }
      response = argv => {
        if (argv[0] !== 'docker' || argv[1] !== 'run') return {}
        const job = jobs.find(j => argv.includes(j.version))!
        const results = resultsFor(job)
        if (failed && job.version === versions[0]) results[0]!.exit = 1
        return { code: results.some(r => r.exit) ? 1 : 0, text: results.map(resultLine).join('\n') + '\n' }
      }
      expect(await runMatrix({ repo, output, planOnly: false, keepGoing: true, claudeVersions: versions, aiOnly, aiCriteria })).toBe(!failed)
      if (aiOnly) for (const job of jobs) {
        expect(job.invocations).toEqual(AI_CRITERIA.filter(ac => !aiCriteria || aiCriteria.includes(ac)).flatMap(ac => [1, 2, 3].map(trial => ({
          script: `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial, model: 'opus',
        }))))
      }
      expect(jobsRun()).toHaveLength(2)
      expect(codexRuns()).toHaveLength(0)
      expect(calls.some(c => c.argv.includes(CODEX_LOGIN_TARGET))).toBe(false)
      expect(existsSync(join(root, 'absent-login'))).toBe(false)
      expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))).toMatchObject({
        selection: aiCriteria ? 'claude-ai-selected' : aiOnly ? 'claude-ai-only' : 'claude-only', totalInvocations: aiCriteria ? 6 : aiOnly ? 42 : 159, codexModel: null, localAgents: [], jobs,
      })
      expect(stdout.join('')).toContain(`REAL-AGENT-CLAUDE${aiCriteria ? '-AI-SELECTED' : aiOnly ? '-AI' : ''}-VERDICT ${failed ? 'FAIL' : 'PASS'}`)
      expect(calls.at(-1)!.argv.slice(0, 3)).toEqual(['docker', 'image', 'rm'])
    })()
  })

  test.each(['', 'latest', '2.1.304,', '2.1.304,2.1.304', '2.1.304\n'])('rejects invalid Claude selection %j', versions => {
    expect(() => matrixOptions(['--claude-versions', versions], repo)).toThrow('Usage')
  })

  test('Claude selection is exclusive with Codex and parsed without changing defaults', () => {
    expect(matrixOptions(['--claude-versions', `2.1.304,${MIN_CLAUDE_CODE_VERSION}`, '--output', output], repo))
      .toEqual({ repo, output, planOnly: false, claudeVersions: ['2.1.304', MIN_CLAUDE_CODE_VERSION] })
    expect(() => matrixOptions(['--codex-only', '--claude-versions', '2.1.304'], repo)).toThrow('Usage')
    expect(matrixOptions(['--claude-versions', '2.1.304', '--ai-only', '--output', output], repo))
      .toEqual({ repo, output, planOnly: false, claudeVersions: ['2.1.304'], aiOnly: true })
    for (const args of [['--ai-only'], ['--codex-only', '--ai-only']]) {
      expect(() => matrixOptions(args, repo)).toThrow('Usage')
    }
  })
  test.each(['', '14', '15,15', '15,', '015', '15.0', '15\n'])('rejects invalid AI criterion selection %j', criteria => {
    expect(() => matrixOptions(['--claude-versions', '2.1.304', '--ai-only', '--ai-criteria', criteria], repo)).toThrow('Usage')
  })
  test('selected AI criteria require explicit Claude AI mode and retain three trials each', async () => {
    expect(matrixOptions(['--claude-versions', '2.1.304', '--ai-only', '--ai-criteria', '15,23', '--output', output], repo))
      .toEqual({ repo, output, planOnly: false, claudeVersions: ['2.1.304'], aiOnly: true, aiCriteria: [15, 23] })
    expect(() => matrixOptions(['--claude-versions', '2.1.304', '--ai-criteria', '15'], repo)).toThrow('Usage')
    for (const aiCriteria of [[], [14], [15, 15]]) {
      expectMatrixRefusal(await expectRejection(runMatrix({ repo, output, planOnly: true, claudeVersions: ['2.1.304'], aiOnly: true, aiCriteria })), 'Invalid AI criteria selection')
    }
    expectMatrixRefusal(await expectRejection(runMatrix({ repo, output, planOnly: true, claudeVersions: ['2.1.304'], aiCriteria: [15] })), 'Invalid AI criteria selection')
    const [job] = selectedClaudePlan(['2.1.304'], gates(), heavyNames(), true, [23, 15])
    expect(job!.invocations.map(i => [i.script, i.trial])).toEqual([15, 23].flatMap(ac => [1, 2, 3].map(trial => [`real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial])))
  })
  test.each(['pass', 'missing', 'failed'] as const)('selected moved heavy legs retain all three trials and their own verdict: %s', async outcome => {
    const versions = [LIVE_CLAUDE_CODE_VERSION]
    const scripts = ['test-105-fmk-real-covered-current.sh', 'test-106-fmk-real-covered-abandon.sh', 'test-107-fmk-real-legacy-input.sh']
    const jobs = selectedClaudePlan(versions, gates(), heavyNames(), false, undefined, scripts)
    latestResponse = async () => { throw new Error('unexpected latest lookup') }
    response = argv => {
      if (argv[0] !== 'docker' || argv[1] !== 'run') return {}
      const rows = resultsFor(jobs[0]!)
      if (outcome === 'missing') rows.pop()
      if (outcome === 'failed') rows.at(-1)!.exit = 1
      return { code: outcome === 'failed' ? 1 : 0, text: rows.map(resultLine).join('\n') + '\n' }
    }
    expect(await runMatrix({ repo, output, planOnly: false, claudeVersions: versions, heavyScripts: scripts })).toBe(outcome === 'pass')
    expect(jobs[0]!.invocations.map(i => [i.script, i.trial])).toEqual(scripts.flatMap(s => [1, 2, 3].map(t => [`real-agent/${s}`, t])))
    expect(jobsRun()).toHaveLength(1); expect(codexRuns()).toHaveLength(0)
    expect(calls.some(c => c.argv.includes(CODEX_LOGIN_TARGET))).toBe(false)
    expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))).toMatchObject({ selection: 'claude-heavy-selected', totalInvocations: 9, jobs })
    expect(stdout.join('')).toContain(`REAL-AGENT-CLAUDE-HEAVY-SELECTED-VERDICT ${outcome === 'pass' ? 'PASS' : 'FAIL'}`)
  })

  const interruptMatrix = (before: ReturnType<typeof process.listeners>) => {
    // Invoke only this run's handler: emitting a process signal also reaches
    // unrelated listeners installed by other suites in a combined Bun run.
    const handlers = process.listeners('SIGTERM').filter(handler => !before.includes(handler))
    expect(handlers).toHaveLength(1)
    handlers[0]!('SIGTERM')
  }

  test('resolves latest once, packs one production archive, runs sequentially, aggregates every usage/duplicate and ends in one PASS', async () => {
    let fetches = 0
    latestResponse = async () => { fetches++; return new Response('2.1.999\n') }
    const passed = await run()
    expect(stdout.filter(line => line.startsWith('FAIL:'))).toEqual([])
    expect(passed).toBe(true)
    expect(fetches).toBe(1)
    expect(jobsRun()).toHaveLength(3)
    expect(maxJobs).toBe(1)
    expect(calls.filter(c => c.argv[0] === 'bun')).toHaveLength(1)
    expect(calls.filter(c => c.argv.slice(0, 3).join(' ') === 'docker rm -f')).toHaveLength(5)
    expect(codexRuns()).toHaveLength(1)
    expect(calls.at(-2)!.argv.slice(0, 3)).toEqual(['docker', 'image', 'rm'])
    expect(calls.at(-1)!.argv).toEqual(codexLoginContainerListArgs())
    const count = plan().reduce((sum, j) => sum + j.invocations.length, 0)
    const totals = JSON.parse(stdout.find(l => l.startsWith('tokens: '))!.slice('tokens: '.length))
    expect(totals).toEqual({ input: (count + 15) * 7, output: (count + 15) * 3, cache_read: (count + 15) * 5, cache_creation: count + 15, duplicates: count * 2 })
    expect(stdout.filter(l => /^REAL-AGENT-VERDICT /.test(l))).toHaveLength(1)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT PASS /)
    const reports = readdirSync(output).filter(n => n.startsWith('job-'))
    expect(reports).toHaveLength(4)
    for (const name of reports) {
      expect(statSync(join(output, name)).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(join(output, name), 'utf8')).packageSha256).toMatch(/^[a-f0-9]{64}$/)
    }
    expect(jobsRun().every(c => c.hasExpectedKey)).toBe(true)
    expect(calls.every(c => c.detached === true)).toBe(true)
  })

  const modelFields = ['CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_AI_MODEL'] as const
  const claudeFields = ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', ...modelFields] as const
  const backupKey = fakeToken('', 'secondary-provider')
  const otherGrant = JSON.stringify({ OPENAI_API_KEY: backupKey })
  const { known: mixedKey, form: mixedForm } = formEncodedJsonToken()
  const conflicts: [string, () => {
    inputs: NodeJS.ProcessEnv; apiKey?: string; prior?: string; claudeOnly?: boolean; planOnly?: boolean
  }][] = [
    ['key already in the general masks', () => ({ inputs: { CI_ANTHROPIC_API_KEY: codex.tokens.access } })],
    ['trimmed key', () => ({ apiKey: `  ${codex.tokens.access}  `, inputs: { CI_ANTHROPIC_API_KEY: codex.tokens.access } })],
    // Break the literal match in each encoded form without escaping the leak sentinel.
    ['JSON string', () => {
      const apiKey = fakeToken('', 'codex-access-quoted-"key"')
      return { apiKey, inputs: { CI_ANTHROPIC_API_KEY: JSON.stringify(apiKey) } }
    }],
    ['Unicode escape', () => ({ inputs: { CI_ANTHROPIC_API_KEY: codex.tokens.access.replace('-', '\\u002d') } })],
    ['embedded refresh token', () => ({ inputs: { CI_ANTHROPIC_BASE_URL: `https://model.invalid/${codex.tokens.refresh}/v1` } })],
    ['percent escape', () => ({ inputs: { CI_ANTHROPIC_BASE_URL: `https://model.invalid/${codex.tokens.access.replace('-', '%2D')}` } })],
    ['ordinary model', () => ({ inputs: { CI_ANTHROPIC_MODEL: codex.tokens.access } })],
    ['AI model', () => ({ inputs: { CI_ANTHROPIC_AI_MODEL: codex.tokens.access } })],
    ['prior grant', () => {
      const prior = fakeCodexGrant('prior').json.tokens.refresh_token
      return { prior, inputs: { CI_ANTHROPIC_API_KEY: prior } }
    }],
    ['ambient key in gateway', () => {
      const key = fakeToken('', 'ambient-codex-key')
      return { inputs: { CI_CODEX_API_KEY: key, CI_ANTHROPIC_BASE_URL: `https://model.invalid/${key}` } }
    }],
    ['ambient token in Claude-only run', () => {
      const token = fakeToken('', 'ambient-openai-access')
      return { claudeOnly: true, inputs: { OPENAI_ACCESS_TOKEN: token, CI_ANTHROPIC_API_KEY: token } }
    }],
    ['clipped admitted key', () => ({ inputs: { CI_ANTHROPIC_API_KEY: codex.tokens.access.slice(0, -3) } })],
    ['padded clipped key', () => ({ apiKey: `before-${backupKey}-after`, inputs: { CI_ANTHROPIC_API_KEY: `  ${backupKey}  ` } })],
    ['JSON credential in ambient value', () => ({ inputs: { CODEX_AUTH_JSON: otherGrant, CI_ANTHROPIC_API_KEY: backupKey } })],
    ['direct grant', () => ({ inputs: { CI_ANTHROPIC_API_KEY: otherGrant } })],
    ['wrapped grant without admission', () => ({ claudeOnly: true, inputs: { CI_ANTHROPIC_API_KEY: JSON.stringify({ message: otherGrant }) } })],
    ['query grant', () => ({ inputs: { CI_ANTHROPIC_BASE_URL: 'https://model.invalid/?' + new URLSearchParams({ data: otherGrant }) } })],
    ['form-encoded admitted key', () => {
      const apiKey = fakeToken('', 'provider+key with spaces/+end')
      return { apiKey, inputs: { CI_ANTHROPIC_BASE_URL: 'https://model.invalid/?' + new URLSearchParams({ credential: apiKey }) } }
    }],
    ['folded spaces in another field', () => {
      const apiKey = fakeToken('', 'provider   value')
      return { apiKey, inputs: { CI_ANTHROPIC_API_KEY: 'prefix=' + apiKey.replace('   ', '+') } }
    }],
    ['literal plus after percent decoding', () => {
      const apiKey = fakeToken('', 'provider+value')
      return { apiKey, inputs: { CI_ANTHROPIC_API_KEY: 'prefix=' + encodeURIComponent(apiKey) } }
    }],
    ['JSON in form, admitted key', () => ({ apiKey: mixedKey, inputs: { CI_ANTHROPIC_API_KEY: mixedForm } })],
    ['JSON in form, ambient key', () => ({ inputs: { keyFORopenai_BACKUP: mixedKey, CI_ANTHROPIC_API_KEY: mixedForm } })],
    ['JSON in form, ambient Claude-only', () => ({
      claudeOnly: true, inputs: { BACKUP_ACCESS_TOKEN: mixedKey, CI_ANTHROPIC_API_KEY: mixedForm },
    })],
    ['unregistered token shape', () => ({ claudeOnly: true, inputs: { CI_ANTHROPIC_MODEL: fakeToken('sk-', 'model') } })],
    ['Claude key in AI model', () => ({ inputs: { CI_ANTHROPIC_AI_MODEL: process.env.CI_ANTHROPIC_API_KEY } })],
  ]
  for (const claudeOnly of [false, true]) {
    for (const field of claudeFields) {
      conflicts.push([`backup key in ${field}, ${claudeOnly ? 'Claude-only' : 'full'}`, () => ({
        claudeOnly, inputs: { OPENAI_API_KEY_BACKUP: backupKey,
          [field]: field === 'CI_ANTHROPIC_BASE_URL' ? `https://model.invalid/${backupKey}` : backupKey },
      })])
    }
    conflicts.push([`backup key in ${claudeOnly ? 'Claude-only' : 'full'} plan only`, () => ({
      claudeOnly, planOnly: true, inputs: { OPENAI_API_KEY_BACKUP: backupKey, CI_ANTHROPIC_MODEL: backupKey },
    })])
  }
  for (const alias of ['BACKUP_OPENAI_API_KEY', 'OTHER_keyOPENAI_foo', 'ACCESS_TOKEN_BACKUP', 'REFRESHtoken1']) {
    conflicts.push([alias, () => ({ inputs: { [alias]: backupKey, CI_ANTHROPIC_API_KEY: backupKey } })])
  }
  for (const url of [
    'http://user@host', 'https://@host', 'https://host?', 'https://host#', 'https://host/v1?k=1', 'https://host/v1#ab',
    'https://host/a/../b', 'https://host/%20', 'file:///tmp', 'https://host/a+b', 'https://host/path path', 'https://host:70000',
    'https://host/a//b', 'https://host/a\\b',
  ]) conflicts.push([`gateway ${url}`, () => ({ inputs: { CI_ANTHROPIC_BASE_URL: url } })])
  conflicts.push(['oversize gateway', () => ({ inputs: { CI_ANTHROPIC_BASE_URL: 'https://host/'.padEnd(4097, 'a') } })])
  test.each(conflicts)('keep-going refuses a Codex conflict before planning or dispatch (%s)', async (_, setup) => {
    const { inputs, apiKey, prior, claudeOnly, planOnly = false } = setup()
    const needsLogin = !claudeOnly && !planOnly
    if (apiKey) writeFileSync(codex.auth, JSON.stringify({ OPENAI_API_KEY: apiKey }))
    const original = readFileSync(codex.auth)
    let fetches = 0, admitted = false, survivorEnvMismatch = false
    // Check against the scratch directory created by the run, independently of the child's TMPDIR.
    const scratch = spyOn(matrixFs, 'mkdtempSync')
    restore.push(() => scratch.mockRestore())
    response = (_argv, env) => {
      const tmp = scratch.mock.results[0]?.value
      if (typeof tmp !== 'string' || !isDeepStrictEqual(env, { PATH: process.env.PATH, HOME: root, TMPDIR: tmp })) {
        survivorEnvMismatch = true
      }
      return {}
    }
    latestResponse = async () => { fetches++; return new Response('2.1.999\n') }
    const outcome = await runMatrix({ repo, output, planOnly, keepGoing: true,
      claudeVersions: claudeOnly ? [LIVE_CLAUDE_CODE_VERSION] : undefined }, {
      env: { HOME: root, PATH: process.env.PATH, ...codex.env, CI_ANTHROPIC_API_KEY: process.env.CI_ANTHROPIC_API_KEY,
        CI_ANTHROPIC_MODEL: model, CI_ANTHROPIC_BASE_URL: 'https://model.invalid', ...inputs },
      priorSecrets: prior ? new Set([prior]) : undefined,
      retainSecrets(values) { admitted ||= values.includes(apiKey ?? codex.tokens.access) },
      async serve() { throw new Error('unexpected Codex dispatch') },
    }).catch((error: unknown) => ({ error }))
    assertNoLeak({ outcome, stdout, stderr, calls, files: existsSync(output) ? writtenFile(output) : undefined })
    expect(outcome).toBe(false)
    expect(stdout.filter(line => line.startsWith('FAIL:'))).toEqual(['FAIL: real-agent-matrix: Conflicting matrix credentials\n'])
    expect(stdout.some(line => line.startsWith('recorded: matrix'))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT(?:-CLAUDE)?-VERDICT FAIL /)
    expect(readdirSync(output)).toEqual(['run.log'])
    expect(readFileSync(join(output, 'run.log'), 'utf8')).toBe(stdout.join(''))
    expect(fetches).toBe(0)
    expect(admitted).toBe(needsLogin)
    expect(calls.map(call => call.argv)).toEqual(needsLogin ? [codexLoginContainerListArgs()] : [])
    expect(survivorEnvMismatch).toBe(false)
    // A Claude-only refusal has no child whose TMPDIR would reveal a leftover stage.
    const tmp = scratch.mock.results[0]?.value
    if (typeof tmp === 'string') expect(existsSync(tmp)).toBe(false)
    expect(readFileSync(codex.auth).equals(original)).toBe(true)
    const lock = join(codex.home, 'codex-login.lock')
    if (needsLogin) expect(probeFlock(lock)).toBe('free')
    else expect(existsSync(lock)).toBe(false)
  })

  test.each(modelFields.flatMap(field => ['a'.repeat(129), 'org//model', 'abc?query'].map(value => [field, value] as const)))(
    'malformed %s (%s) rejects before output or admission', async (field, value) => {
      process.env[field] = value
      expectMatrixRefusal(await expectRejection(run()), 'Invalid matrix model identifier')
      assertNoLeak({ stdout, stderr, calls })
      expect({ stdout, stderr, calls }).toEqual({ stdout: [], stderr: [], calls: [] })
      expect(existsSync(output)).toBe(false)
      expect(existsSync(join(codex.home, 'codex-login.lock'))).toBe(false)
    })

  // Rotate the list once so each exact identifier crosses both fields, always with a distinct peer.
  const cleanModels = [
    'aws/anthropic/bedrock-claude-opus-5-5', 'claude-opus-5-5', 'claude-opus-4-8', 'org/model:version@pin',
    'fixture/model', 'fixture/ai', 'test/base', 'test/ai', 'test/model', 'test/model:1', 'ai/selected', 'model-x',
    'fixture-model', 'm', 'gpt-6.1-sol', 'claude-selected', 'other-model', 'local-model', 'a'.repeat(128),
  ]
  const gateways = ['https://gateway.invalid', 'http://gateway.invalid:8080/foo-bar/v1.6/', 'http://[::1]:8080/api_v1',
    'http://127.0.0.1', 'https://host/'.padEnd(4096, 'a'), undefined]
  test.each(cleanModels.map((ordinary, i) => [ordinary, cleanModels[(i + 1) % cleanModels.length]!, gateways[i % gateways.length]] as const))(
    'Claude-only forwards exact model %s and AI override %s', async (ordinary, ai, gateway) => {
      const inputs = { CI_ANTHROPIC_MODEL: ordinary, CI_ANTHROPIC_AI_MODEL: ai,
        CI_ANTHROPIC_BASE_URL: gateway, CI_ANTHROPIC_API_KEY: gateway ? process.env.CI_ANTHROPIC_API_KEY : fakeToken('sk-ant-', 'native') }
      const claudeVersions = [LIVE_CLAUDE_CODE_VERSION]
      const [job] = selectedClaudePlan(claudeVersions, gates(), heavyNames())
      let forwarded = false
      response = (argv, env) => {
        if (argv[1] !== 'run') return {}
        forwarded = isDeepStrictEqual(env, { PATH: process.env.PATH, HOME: root, TMPDIR: env.TMPDIR,
          ...inputs, CI_ANTHROPIC_BASE_URL: gateway ?? '' })
        return { text: resultsFor(job!, ordinary, ai).map(resultLine).join('\n') + '\n' }
      }
      const outcome = await runMatrix({ repo, output, planOnly: false, claudeVersions },
        { env: { HOME: root, PATH: process.env.PATH, ...codex.env, ...inputs } })
      assertNoLeak({ outcome, stdout, stderr, calls, files: writtenFile(output) })
      expect(outcome).toBe(true)
      expect(jobsRun()).toHaveLength(1)
      expect(jobsRun()[0]!.argv.filter((_, i, args) => args[i - 1] === '--env')).toEqual([...claudeFields])
      expect(forwarded).toBe(true)
      expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))).toMatchObject({ model: ordinary, aiModel: ai })
    })

  test.each([
    ['explicit AI', 'unset'], ['default AI', 'unset'], ['Codex only', 'unset'],
    ['explicit AI', 'overlapping'], ['explicit AI', 'dangling'],
    ['Codex only', 'overlapping'], ['Codex only', 'dangling'],
  ] as const)('only the intended child gets each matrix input (%s, %s kit)', async (routing, kit) => {
    const codexOnly = routing === 'Codex only'
    const aiModel = routing === 'default AI' ? undefined : 'ai/selected'
    process.env.CSCB_AD_SRC_DIR = join(root, 'ad')
    // Only the release checkout is forwarded. An unused kit must not block it.
    if (kit === 'overlapping') process.env.CSCB_AD_KIT_DIR = codex.home
    if (kit === 'dangling') {
      process.env.CSCB_AD_KIT_DIR = join(root, 'stale-kit')
      symlinkSync(join(root, 'missing'), process.env.CSCB_AD_KIT_DIR)
    }
    if (aiModel) process.env.CI_ANTHROPIC_AI_MODEL = aiModel
    const keys = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CI_OPENAI_API_KEY'].map(key => process.env[key] = fakeToken('', key))
    const mismatches: string[] = []
    response = (argv, env) => {
      const expected: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: env.TMPDIR }
      if (argv[0] === 'bash' && argv[1] === 'scripts/ci-base-build.sh') expected.CSCB_AD_SRC_DIR = process.env.CSCB_AD_SRC_DIR
      if (argv[1] === 'create') Object.assign(expected, { CODEX_TEST_MODEL: codexModel, CODEX_HOST_CONFIG_KEYS: env.CODEX_HOST_CONFIG_KEYS })
      if (!codexOnly && argv[1] === 'run' && !argv.includes('codex-probe')) {
        for (const key of ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL']) expected[key] = process.env[key]
        expected.CI_ANTHROPIC_AI_MODEL = aiModel ?? model
      }
      if (!isDeepStrictEqual(env, expected)) mismatches.push(argv.slice(0, 2).join(' '))
      if (argv[1] === 'image' && argv[2] === 'inspect') return { code: 1 }
      return argv[0] === 'bash' ? { text: 'builder diagnostic ' + keys.join(' ') } : {}
    }
    expect(await run(false, codexOnly)).toBe(true)
    expect(mismatches).toEqual([])
    expect(calls.filter(c => c.argv[0] === 'bash')).toHaveLength(1)
    const pack = calls.find(c => c.argv[0] === 'bun')!.argv
    const staging = dirname(pack[pack.indexOf('--filename') + 1]!)
    expect(calls.every(c => c.tmpdir === staging)).toBe(true)
    expect(jobsRun()).toHaveLength(codexOnly ? 0 : 3)
    const recorded = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))
    expect([recorded.model, recorded.aiModel]).toEqual(codexOnly ? [null, null] : [model, aiModel ?? model])
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
    expect(codexRuns()).toHaveLength(1)
    expect(decodeCodexHostConfigKeys(codexRuns()[0]!.hostConfigKeys)).toEqual([['model'], ['model_reasoning_effort']])
    expect(calls.filter(c => c.argv[1] === 'run' && c.argv.includes('codex-probe'))).toHaveLength(1)
    expect(calls.some(c => c.argv[1] === 'start')).toBe(true)
    expect(calls.some(c => c.argv[1] === 'rm')).toBe(true)
    expect(stdout.some(line => line.startsWith('builder diagnostic '))).toBe(true)
    assertNoLeak({ calls, stdout, stderr, files: writtenFile(output) })
  })

  test('plan-only discovers required files and records no execution verdict or child process', async () => {
    delete process.env.CI_ANTHROPIC_API_KEY
    expect(await run(true)).toBe(true)
    expect(calls).toEqual([])
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-PLAN /)
    expect(stdout.some(l => l.startsWith('REAL-AGENT-VERDICT'))).toBe(false)
    expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8')).jobs).toHaveLength(3)
    expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))).toMatchObject({ selection: 'full', totalInvocations: plan().reduce((sum, job) => sum + job.invocations.length, 0) + codexExtension().invocations.length })
  })

  test.each(['claude', 'codex'])('failed %s job retains scrubbed scenario records after container and context cleanup', async agent => {
    response = argv => (agent === 'codex' ? argv.includes('/opt/cscb-ci/real-agent-codex-job.sh') : argv[1] === 'run' && !argv.includes('codex-probe')) ? { code: 1,
      text: AI_FAILURE_PREFIX + JSON.stringify({ agent, scenario: 'test-101-native', trial: '1', event: 'transcript',
        record: { type: 'assistant', agentId: agent === 'codex' ? 'synthetic-agent' : process.env.CI_ANTHROPIC_API_KEY, message: { stop_reason: 'refusal' } } }) + '\n' + (agent === 'codex' ? codexLog() : '') } : {}
    expect(await run()).toBe(false)
    expect(jobsRun()).toHaveLength(agent === 'claude' ? 1 : 3)
    const file = join(output, 'real-agent-failures.jsonl'), record = JSON.parse(readFileSync(file, 'utf8'))
    expect(record).toMatchObject({ scenario: 'test-101-native', record: { message: { stop_reason: 'refusal' } } })
    expect(record.record.agentId).not.toContain(process.env.CI_ANTHROPIC_API_KEY)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(calls.some(c => c.argv.slice(0, 3).join(' ') === 'docker rm -f')).toBe(true)
    expect(stdout.join('')).not.toContain('real-agent-failure-evidence:')
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['clean', 'linked JSONL', 'changed run.log'])('matrix diagnostic dispatch after one valid record: %s', async kind => {
    const file = join(output, 'real-agent-failures.jsonl'), log = join(output, 'run.log'), saved = join(root, 'saved')
    const record = (trial: number) => AI_FAILURE_PREFIX + JSON.stringify({ event: 'ad-state', trial })
    response = argv => argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')
      ? { text: [record(1), record(2), 'checkpoint', record(3), codexLog()].join('\n') } : {}
    // Change the sink only after the first real append. No timing dependency.
    const append = diagnostics.retainFailureLine
    let firstTrial: number | undefined, original: Buffer | undefined, restored = false
    const hook = spyOn(diagnostics, 'retainFailureLine').mockImplementationOnce((...args) => {
      const kept = append(...args)
      assertNoLeak(writtenFile(file))
      firstTrial = JSON.parse(readFileSync(file, 'utf8')).trial
      if (kind === 'linked JSONL') { renameSync(file, saved); linkSync(codex.auth, file) }
      if (kind === 'changed run.log') {
        original = readFileSync(log)
        renameSync(log, saved)
        symlinkSync(codex.auth, log)
      }
      return kept
    })
    try {
      const passed = await run(false, true, false, line => {
        stdout.push(line + '\n')
        // Only the second diagnostic sees the bad log. The third must still be withheld.
        if (kind === 'changed run.log' && line === 'checkpoint') {
          assertNoLeak(writtenFile(saved))
          expect(readFileSync(saved).equals(original!)).toBe(true)
          renameSync(saved, log)
          restored = true
        }
      })
      expect(firstTrial).toBe(1)
      expect(acks).toHaveLength(15)
      expect(readFileSync(codex.auth).equals(fakeCodexGrant().bytes)).toBe(true)
      expect(passed).toBe(kind === 'clean')
      expect(stdout.at(-1)).toMatch(kind === 'clean' ? /^REAL-AGENT-CODEX-VERDICT PASS / : /^REAL-AGENT-CODEX-VERDICT FAIL /)
      expect(stdout.join('')).not.toContain(AI_FAILURE_PREFIX)
      if (kind === 'changed run.log') {
        expect(restored).toBe(true)
        expect(hook).toHaveBeenCalledTimes(1)
        expectWithheld()
        return
      }
      const retained = kind === 'linked JSONL' ? saved : file
      assertNoLeak({ stdout, stderr, retained: writtenFile(retained) })
      expect(readFileSync(retained, 'utf8').trim().split('\n').map(line => JSON.parse(line).trial))
        .toEqual(kind === 'clean' ? [1, 2, 3] : [1])
      if (kind === 'linked JSONL') {
        expect(stdout).toContain('FAIL: real-agent-matrix: Unsafe or unreadable output entry\n')
        expectWithheld()
      }
    } finally {
      hook.mockRestore()
    }
  })

  test.each(['delayed fence', 'unterminated before result', 'delayed secret', 'split secret'] as const)(
    'Codex first trial waits for both pipes: %s', async kind => {
      refresh = 'private'
      const secret = Buffer.from(fakeCodexGrant(refresh).json.tokens.id_token)
      let first: HeldTrial | undefined, settled = false
      heldTrial = { index: 0, hold(pipes) { first = pipes } }
      const pending = run(false, true).finally(() => { settled = true })
      for (let i = 0; i < 100 && !first; i++) await clock.flush()
      const { script, trial } = codexExtension().invocations[0]!
      const count = codexConsumers(script, trial).length
      const pipes = first!
      const snapshot = () => ({ reads: { ...pipes.reads }, grants: acks.length, activations: [...activations], settled })
      const initial = snapshot()
      let waiting: ReturnType<typeof snapshot> | undefined
      const valid = kind === 'delayed fence'
      if (kind === 'unterminated before result') {
        pipes.stderr(secret)
        pipes.result()
      } else {
        pipes.result()
        await clock.flush()
        waiting = snapshot()
        if (valid) pipes.stderr()
        else if (kind === 'split secret') {
          const split = Math.floor(secret.length / 2)
          pipes.stderr(secret.subarray(0, split))
          pipes.stderr(secret.subarray(split))
        } else pipes.stderr(secret)
      }
      // Invalid bytes must stop the attachment without EOF, LF or a timeout.
      for (let i = 0; i < 100 && !settled; i++) await clock.flush()
      const finishedWithoutTimeout = settled
      if (!settled) await clock.advance(MATRIX_TIMEOUT_MS + 1000)
      expect(await pending).toBe(valid)
      expect(initial).toEqual({ reads: { stdout: 1, stderr: 1 }, grants: 0, activations: Array(count).fill(true), settled: false })
      if (kind !== 'unterminated before result') expect(waiting).toEqual({ ...initial, reads: { stdout: 2, stderr: 1 } })
      expect(finishedWithoutTimeout).toBe(true)
      expect(acks).toEqual(valid ? Array(15).fill('next\n') : [])
      expect(activations).toEqual(Array(valid ? 75 : count).fill(true))
      expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe(valid ? 'free' : 'held')
      for (const file of ['codex-docker.log', 'codex-final.json', 'job-codex.json']) expect(existsSync(join(output, file))).toBe(valid)
      expect(existsSync(join(output, 'real-agent-failures.jsonl'))).toBe(false)
    })

  test.each(['stderr', 'failure-record', 'tracking'] as const)('Codex %s leak withholds diagnostics before the next trial', async kind => {
    refresh = 'private'
    const secret = fakeCodexGrant(refresh).json.tokens.access_token
    response = argv => {
      if (!argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      if (kind === 'stderr') return { stderr: secret + '\n' }
      const agentId = kind === 'tracking' ? process.env.CI_ANTHROPIC_API_KEY : secret
      return { code: 1, text: AI_FAILURE_PREFIX + JSON.stringify({ agent: 'codex', scenario: 'test-101-native', trial: '1',
        event: 'transcript', record: { type: 'assistant', agentId, message: { stop_reason: 'refusal' } } }) + '\n' + codexLog() }
    }
    expect(await run()).toBe(false)
    expect(acks).toEqual([])
    expect(retained.has(secret)).toBe(true)
    for (const file of ['codex-docker.log', 'job-codex.json', 'real-agent-failures.jsonl']) expect(existsSync(join(output, file))).toBe(false)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
  })

  test('Codex-only plan needs no auth, Claude credential, Claude script or runtime-latest request', async () => {
    for (const name of envNames.filter(name => name.startsWith('CI_ANTHROPIC'))) delete process.env[name]
    rmSync(codex.home, { recursive: true, force: true })
    rmSync(join(repo, 'tests/integration'), { recursive: true, force: true })
    for (const name of heavyNames()) rmSync(join(repo, 'tests/real-agent', name))
    let fetches = 0
    latestResponse = async () => { fetches++; throw new Error('must not fetch') }
    expect(await run(true, true)).toBe(true)
    expect(fetches).toBe(0); expect(calls).toEqual([])
    expect(existsSync(codex.home)).toBe(false)
    const p = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))
    expect(p).toMatchObject({ selection: 'codex-only', totalInvocations: 15, model: null, aiModel: null, codexModel: null, jobs: [], scheduler: null, localAgents: [codexExtension()] })
    expect(stdout.at(-1)).toBe(`REAL-AGENT-CODEX-PLAN ${p.runId}\n`)
    expect(stdout.some(line => line.includes('-VERDICT'))).toBe(false)
  })

  test('Codex-only execution runs exactly fifteen trials with the common local safety lifecycle and a distinct verdict', async () => {
    for (const name of envNames.filter(name => name.startsWith('CI_ANTHROPIC'))) delete process.env[name]
    // Malformed Claude routing settings must also be irrelevant to this leg.
    process.env.CI_ANTHROPIC_MODEL = 'unused invalid model'
    process.env.CI_ANTHROPIC_AI_MODEL = 'unused invalid model'
    let fetches = 0, lockHeld = false
    latestResponse = async () => { fetches++; throw new Error('must not fetch') }
    response = argv => {
      if (argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) lockHeld = probeFlock(join(codex.home, 'codex-login.lock')) === 'held'
      return {}
    }
    expect(await run(false, true)).toBe(true)
    expect(fetches).toBe(0); expect(jobsRun()).toEqual([]); expect(codexRuns()).toHaveLength(1)
    const args = codexRuns()[0]!.argv, ext = codexExtension()
    expect(args.slice(args.indexOf('/opt/cscb-ci/real-agent-codex-job.sh') + 1)).toEqual([codexNative.imageId, releaseLine, ...ext.invocations.map(i => `${i.script}:${i.trial}`)])
    expect(args.filter((_, i) => args[i - 1] === '--mount')).toEqual([`type=bind,source=${codex.auth},target=${CODEX_LOGIN_TARGET}`])
    expect(args.filter((_, i) => args[i - 1] === '--env')).toEqual(['CODEX_TEST_MODEL', 'CODEX_HOST_CONFIG_KEYS'])
    expect(lockHeld).toBe(true); expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
    const probes = calls.filter(c => c.argv.includes('codex-probe'))
    expect(probes).toHaveLength(1)
    const probe = probes[0]!.argv
    const digest = createHash('sha256').update(readFileSync(join(repo, 'docker/install-real-codex.sh'))).digest('hex')
    expect(probe.slice(-3)).toEqual(['codex-probe', digest, `/opt/codex/${CODEX_VERSION}/codex`])
    expect(probe).toContain(codexNative.imageId)
    expect(probe).not.toContain('--mount')
    expect(probe).not.toContain('--env')
    expect(args[args.indexOf('/opt/cscb-ci/real-agent-codex-job.sh') - 1]).toBe(codexNative.imageId)
    expect(() => codexMatrixDockerArgs('test', 'mutable:latest', ext, codex.auth)).toThrow('Invalid local Codex job')
    expect(stdout).toContain(`recorded: codex-image ${JSON.stringify(codexNative)}
`)
    expect(calls.filter(c => c.argv[1] === 'container' && c.argv[2] === 'inspect')).toHaveLength(2)
    expect(calls.filter(c => c.argv[1] === 'rm')).toHaveLength(2)
    expect(calls.at(-2)!.argv.slice(0, 3)).toEqual(['docker', 'image', 'rm'])
    expect(calls.at(-1)!.argv).toEqual(codexLoginContainerListArgs())
    expect(acks).toEqual(Array(15).fill('next\n'))
    const p = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))
    expect(p).toMatchObject({ selection: 'codex-only', totalInvocations: 15, model: null, aiModel: null, codexModel, jobs: [], scheduler: null, localAgents: [ext] })
    expect(JSON.parse(readFileSync(join(output, 'job-codex.json'), 'utf8'))).toMatchObject({ selection: 'codex-only', version: CODEX_VERSION, codexNative, codexModel, results: codexResults() })
    expect(stdout.at(-1)).toBe(`REAL-AGENT-CODEX-VERDICT PASS ${p.runId}\n`)
    expect(stdout.some(line => /^REAL-AGENT-VERDICT /.test(line))).toBe(false)
    expect(calls.every(call => ['bun', 'bash', 'docker'].includes(call.argv[0]!))).toBe(true)
  })

  test.each([['--codex-only', '--codex-only'], ['--codex-only=true'], ['--codex-only', 'true'], ['--plan', '--plan', '--codex-only']].map(args => [args] as const))('focused option refuses malformed or duplicate argv %j', args => {
    expect(() => matrixOptions(args, repo)).toThrow('Usage')
    expect(calls).toEqual([]); expect(existsSync(output)).toBe(false)
  })

  test('focused options preserve explicit output and plan selection', () => {
    expect(matrixOptions(['--codex-only', '--plan', '--output', output], repo)).toEqual({ repo, output, planOnly: true, codexOnly: true })
  })

  test('routes image inspection through private full JSON capture before any child line can stream', async () => {
    // These inspection-only values are absent from the coordinator environment;
    // ordinary log masking cannot protect them if inspect reaches the streaming runner.
    const inspectedValues = ['api-key', 'auth-token', 'gateway', 'model', 'future'].map(label => fakeToken('', `inspect-${label}`))
    response = argv => argv[1] === 'image' && argv[2] === 'inspect' ? {
      text: JSON.stringify([{ Id: 'a'.repeat(64), Config: { Env: inspectedValues.map((value, i) => `ANTHROPIC_TEST_${i}=${value}`),
        Labels: { copied: inspectedValues.join(' '), [`copied-${inspectedValues[1]}`]: inspectedValues[2] } },
        Nested: { Env: [`ANTHROPIC_NESTED=${fakeToken('', 'inspect-nested')}`] } }]),
      stderr: `private inspect diagnostic ${inspectedValues.join(' ')}\n`,
    } : {}
    expect(await run()).toBe(true)
    assertNoLeak({ stdout, stderr, artifacts: readdirSync(output).map(n => writtenFile(join(output, n))) })
    expect(stderr).toEqual([])
    expect(stdout).toContain('a'.repeat(64) + '\n')
    expect(stdout.some(line => line.includes('private inspect diagnostic'))).toBe(false)
    expect(calls.find(c => c.argv[1] === 'image' && c.argv[2] === 'inspect')!.argv)
      .toEqual(['docker', 'image', 'inspect', 'cscb-ci-base:v21'])
    expect(calls.filter(c => c.argv[0] === 'bash')).toEqual([])
  })

  test.each(['malformed JSON', 'nonzero exit'] as const)('inspect %s discards both pipes before the existing base-build fallback', async kind => {
    response = argv => {
      if (argv[1] === 'image' && argv[2] === 'inspect') return {
        text: kind === 'malformed JSON' ? `[{"note":"${fakeToken('', 'partial-inspect')}"` : JSON.stringify([{ Id: 'a'.repeat(64), Config: { Env: [] } }]),
        stderr: fakeToken('', 'inspect-failure-stderr'), code: kind === 'nonzero exit' ? 7 : 0,
      }
      return argv[0] === 'bash' ? { code: 1 } : {}
    }
    expect(await run()).toBe(false)
    assertNoLeak({ stdout, stderr })
    expect(stderr).toEqual([])
    expect(calls.map(c => c.argv.slice(0, 3))).toEqual([
      ['docker', 'container', 'ls'], ['docker', 'image', 'inspect'], ['bash', 'scripts/ci-base-build.sh'], ['docker', 'container', 'ls'],
    ])
    expect(jobsRun()).toEqual([])
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['HTTP error', 'malformed version', 'network error'] as const)('latest resolution %s blocks all execution and emits FAIL', async kind => {
    latestResponse = async () => {
      if (kind === 'network error') throw new Error('offline')
      return kind === 'HTTP error' ? new Response('', { status: 503 }) : new Response('latest')
    }
    expect(await run()).toBe(false)
    expect(calls.map(call => call.argv)).toEqual([codexLoginContainerListArgs()])
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['nonzero exit', 'missing result', 'failed AI trial', 'unreported usage', 'malformed result'] as const)('job %s stops without a retry, removes container and image, and never writes a success report', async kind => {
    response = argv => {
      if (argv[1] !== 'run' || argv.includes('codex-probe') || argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const job = jobForArgv(argv), rows = resultsFor(job)
      if (kind === 'failed AI trial' && !job.invocations.some(i => i.model === 'opus')) return {}
      if (kind === 'nonzero exit') return { code: 1 }
      if (kind === 'missing result') rows.pop()
      if (kind === 'failed AI trial') rows.at(-1)!.exit = 1
      if (kind === 'unreported usage') rows[0]!.reported = false
      return { text: kind === 'malformed result' ? 'real-agent-result: {\n' : rows.map(resultLine).join('\n') }
    }
    expect(await run()).toBe(false)
    const failedJob = kind === 'failed AI trial' ? plan().findIndex(j => j.invocations.some(i => i.model === 'opus')) : 0
    expect(jobsRun()).toHaveLength(failedJob + 1)
    expect(calls.at(-3)!.argv.slice(0, 3)).toEqual(['docker', 'rm', '-f'])
    expect(calls.at(-2)!.argv.slice(0, 3)).toEqual(['docker', 'image', 'rm'])
    expect(calls.at(-1)!.argv).toEqual(codexLoginContainerListArgs())
    expect(existsSync(join(output, `job-${failedJob + 1}.json`))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['nonzero exit', 'missing result', 'failed AI trial', 'malformed result'] as const)('keep-going retains %s failures, executes subsequent versions and Codex once, and cannot pass', async kind => {
    response = argv => {
      if (argv[1] !== 'run' || argv.includes('codex-probe') || argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const job = jobForArgv(argv)
      if (job.runtimeLatest) return {}
      const rows = resultsFor(job)
      if (kind === 'missing result') rows.pop()
      if (kind === 'failed AI trial') rows.at(-1)!.exit = 1
      const evidence = AI_FAILURE_PREFIX + JSON.stringify({ scenario: 'same-scenario', trial: 1, event: 'transcript', record: { agentId: 'child', type: 'assistant' } })
      return { code: kind === 'nonzero exit' ? 1 : 0,
        text: evidence + '\n' + (kind === 'malformed result' ? 'real-agent-result: {\n' : rows.map(resultLine).join('\n')) }
    }
    expect(await run(false, false, true)).toBe(false)
    expect(jobsRun()).toHaveLength(3); expect(codexRuns()).toHaveLength(1); expect(maxJobs).toBe(1)
    expect(jobsRun().every(c => c.argv.includes('--keep-going'))).toBe(true)
    const retained = readFileSync(join(output, 'real-agent-failures.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(retained.map(r => [r.job, r.version, r.scenario])).toEqual([[1, MIN_CLAUDE_CODE_VERSION, 'same-scenario'], [2, LIVE_CLAUDE_CODE_VERSION, 'same-scenario']])
    expect(JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))).toMatchObject({ keepGoing: true, totalInvocations: plan().reduce((sum, job) => sum + job.invocations.length, 0) + codexExtension().invocations.length })
    for (const index of [1, 2]) {
      expect(existsSync(join(output, `job-${index}.json`))).toBe(false)
      expect(JSON.parse(readFileSync(join(output, `failed-job-${index}.json`), 'utf8')).error).toBeTruthy()
    }
    expect(existsSync(join(output, 'job-3.json'))).toBe(true)
    expect(existsSync(join(output, 'job-codex.json'))).toBe(true)
    expect(stdout.filter(l => /^REAL-AGENT-VERDICT /.test(l))).toHaveLength(1)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
    assertNoLeak(retained)
  })

  test('keep-going passes only when the entire unchanged matrix passes', async () => {
    expect(matrixOptions(['--keep-going', '--output', output], repo)).toEqual({ repo, output, planOnly: false, keepGoing: true })
    expect(() => matrixOptions(['--keep-going', '--keep-going'], repo)).toThrow('Usage')
    expect(await run(false, false, true)).toBe(true)
    expect(jobsRun()).toHaveLength(3); expect(codexRuns()).toHaveLength(1)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT PASS /)
  })

  test('keep-going still stops after a container cleanup failure', async () => {
    response = argv => argv[1] === 'rm' ? { code: 1 } : {}
    expect(await run(false, false, true)).toBe(false)
    expect(jobsRun()).toHaveLength(1); expect(codexRuns()).toHaveLength(0)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['base build', 'pack', 'image build'] as const)('%s failure has no scenario retry and cleans its context', async kind => {
    response = argv => {
      if (kind === 'base build' && (argv[2] === 'inspect' || argv[0] === 'bash')) return { code: 1 }
      if (kind === 'pack' && argv[0] === 'bun') return { code: 1 }
      if (kind === 'image build' && argv[1] === 'build') return { code: 1 }
      return {}
    }
    expect(await run()).toBe(false)
    expect(jobsRun()).toEqual([])
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each([['timeout', false], ['SIGTERM', false], ['SIGTERM', true]] as const)('%s (keep-going=%s) kills the active child and cleans up without starting the next version', async (kind, keepGoing) => {
    let unrelatedSignals = 0
    const unrelated = () => { unrelatedSignals++ }
    process.on('SIGTERM', unrelated)
    restore.push(() => { process.off('SIGTERM', unrelated) })
    const before = process.listenerCount('SIGTERM')
    const signalHandlers = process.listeners('SIGTERM')
    response = argv => argv[1] === 'run' ? { hang: true } : {}
    const pending = run(false, false, keepGoing)
    for (let i = 0; i < 10 && jobsRun().length === 0; i++) await clock.flush()
    expect(jobsRun()).toHaveLength(1)
    if (kind === 'timeout') {
      expect(clock.pending().map(p => p.delayMs)).toContain(MATRIX_TIMEOUT_MS)
      await clock.advance(MATRIX_TIMEOUT_MS)
    } else interruptMatrix(signalHandlers)
    expect(await pending).toBe(false)
    expect(unrelatedSignals).toBe(0)
    expect(kills).toContain(kind === 'timeout' ? 'SIGKILL' : 'SIGTERM')
    const pid = jobsRun()[0]!.pid
    expect(groupKills).toContainEqual({ pid: -pid, signal: kind === 'timeout' ? 'SIGKILL' : 'SIGTERM' })
    expect(jobsRun()).toHaveLength(1)
    expect(process.listenerCount('SIGTERM')).toBe(before)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each([
    ['timeout', 'job'], ['SIGTERM', 'job'], ['timeout', 'base build'], ['SIGTERM', 'base build'],
  ] as const)('%s bounds a %s descendant-held pipe drain and removes all owned contexts', async (kind, step) => {
    let nestedContext: string | undefined
    response = argv => {
      if (step === 'base build' && argv[1] === 'image' && argv[2] === 'inspect') return { code: 1 }
      if (step === 'job' ? argv[1] === 'run' : argv[0] === 'bash') {
        nestedContext = join(stage!, 'base-install-context')
        mkdirSync(nestedContext)
        writeFileSync(join(nestedContext, 'install-real-agents.sh'), 'fake nested build context')
        // Neither exit nor inherited output descriptors settle on a signal.
        return { hang: true, retainPipes: true, ignoreKill: true }
      }
      return {}
    }
    const listeners = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal))
    const signalHandlers = process.listeners('SIGTERM')
    let settled = false
    const pending = run().then(result => { settled = true; return result })
    for (let i = 0; i < 20 && !nestedContext; i++) await clock.flush()
    expect(nestedContext).toBeDefined()
    expect(existsSync(nestedContext!)).toBe(true)
    const active = calls.at(-1)!, ownedStage = stage!
    // A refused private inspect is killed before falling back to the base build.
    const inspectionKills = step === 'base build' ? [{ pid: -calls.find(call => call.argv[1] === 'image' && call.argv[2] === 'inspect')!.pid, signal: 'SIGKILL' }] : []
    expect(groupKills).toEqual(inspectionKills)
    expect(active.detached).toBe(true)
    expect(active.tmpdir).toBe(ownedStage)
    if (kind === 'timeout') await clock.advance(step === 'job' ? MATRIX_TIMEOUT_MS : 30 * 60_000)
    else interruptMatrix(signalHandlers)
    await clock.flush()
    expect(settled).toBe(false)
    expect(groupKills).toEqual([...inspectionKills, { pid: -active.pid, signal: kind === 'timeout' ? 'SIGKILL' : 'SIGTERM' }])
    await clock.advance(999)
    expect(settled).toBe(false)
    await clock.advance(1)
    expect(settled).toBe(true)
    expect(await pending).toBe(false)
    expect(groupKills).toEqual([
      ...inspectionKills,
      { pid: -active.pid, signal: kind === 'timeout' ? 'SIGKILL' : 'SIGTERM' },
      { pid: -active.pid, signal: 'SIGKILL' },
    ])
    expect(cancelledPipes.filter(pid => pid === active.pid)).toHaveLength(2)
    expect(existsSync(ownedStage)).toBe(false)
    expect(existsSync(nestedContext!)).toBe(false)
    expect(jobsRun()).toHaveLength(step === 'job' ? 1 : 0)
    expect(calls.filter(c => c.argv[0] === 'bash')).toHaveLength(step === 'base build' ? 1 : 0)
    if (step === 'job') {
      expect(calls.at(-3)!.argv.slice(0, 3)).toEqual(['docker', 'rm', '-f'])
      expect(calls.at(-2)!.argv.slice(0, 3)).toEqual(['docker', 'image', 'rm'])
      expect(calls.at(-1)!.argv).toEqual(codexLoginContainerListArgs())
    }
    expect(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal))).toEqual(listeners)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['tokens', 'duplicates', 'both'] as const)('missing %s keeps partial run accounting, explains incompleteness and fails without retry', async missing => {
    response = argv => {
      if (argv[1] !== 'run' || argv.includes('codex-probe') || argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const rows = resultsFor(jobForArgv(argv))
      rows[1] = { ...rows[1]!, reported: false,
        ...(missing !== 'duplicates' ? { tokens: null } : {}),
        ...(missing !== 'tokens' ? { duplicates: null } : {}) }
      return { text: rows.map(resultLine).join('\n') }
    }
    expect(await run()).toBe(false)
    const count = plan()[0]!.invocations.length
    const usages = count - (missing === 'duplicates' ? 0 : 1)
    const duplicates = count - (missing === 'tokens' ? 0 : 1)
    const totals = JSON.parse(stdout.find(l => l.startsWith('tokens: '))!.slice('tokens: '.length))
    expect(totals).toEqual({ input: usages * 7, output: usages * 3, cache_read: usages * 5, cache_creation: usages, duplicates: duplicates * 2 })
    expect(stdout.filter(l => l.includes('matrix usage report incomplete; totals include observed reports only'))).toHaveLength(1)
    expect(jobsRun()).toHaveLength(1)
    expect(existsSync(join(output, 'job-1.json'))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test('redacts the runtime key even when a failed child echoes it, including a final unterminated line', async () => {
    response = argv => argv[1] === 'run' ? { code: 1, text: `diagnostic ${process.env.CI_ANTHROPIC_API_KEY}` } : {}
    expect(await run()).toBe(false)
    expect(stdout.join('')).toContain('diagnostic <redacted>')
  })

  test('rejects a child-injected credential field before writing result artifacts', async () => {
    response = argv => argv[1] === 'run' ? {
      text: resultsFor(plan()[0]!).map(r => resultLine({ ...r, credential: process.env.CI_ANTHROPIC_API_KEY })).join('\n'),
    } : {}
    expect(await run()).toBe(false)
    expect(jobsRun()).toHaveLength(1)
    expect(existsSync(join(output, 'job-1.json'))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['container', 'image'] as const)('failed %s cleanup blocks PASS rather than leaving a successful verdict', async kind => {
    response = argv => (kind === 'container' ? argv[1] === 'rm' : argv[1] === 'image' && argv[2] === 'rm') ? { code: 1 } : {}
    expect(await run()).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test('a failing scenario still contributes its reported token use and duplicates to the run total', async () => {
    response = argv => {
      if (argv[1] !== 'run' || argv.includes('codex-probe') || argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const rows = resultsFor(jobForArgv(argv)).slice(0, 2)
      rows[1]!.exit = 1
      return { code: 1, text: rows.map(resultLine).join('\n') }
    }
    expect(await run()).toBe(false)
    expect(jobsRun()).toHaveLength(1)
    const totals = JSON.parse(stdout.find(l => l.startsWith('tokens: '))!.slice('tokens: '.length))
    expect(totals).toEqual({ input: 14, output: 6, cache_read: 10, cache_creation: 2, duplicates: 4 })
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test.each(['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_MODEL'] as const)('missing %s refuses before filesystem or child effects', async key => {
    delete process.env[key]
    expectMatrixRefusal(await expectRejection(run()), 'CI_ANTHROPIC_API_KEY, CI_ANTHROPIC_MODEL and gateway base URL are required')
    expect(calls).toEqual([])
    expect(existsSync(output)).toBe(false)
  })

  test('defaults AI routing to the selected CI model and ignores the legacy Opus override', async () => {
    process.env.CI_ANTHROPIC_OPUS_MODEL = 'claude-opus-4-8'
    expect(await run()).toBe(true)
    expect(jobsRun().map(c => [c.model, c.aiModel])).toEqual(Array(3).fill([model, model]))
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT PASS /)
  })

  test('accepts an explicitly selected AI model other than the CI model while keeping ordinary routing separate', async () => {
    const selected = 'aws/anthropic/bedrock-claude-opus-5-5'
    process.env.CI_ANTHROPIC_AI_MODEL = selected
    process.env.CI_ANTHROPIC_OPUS_MODEL = 'ignored-legacy-model'
    expect(await run()).toBe(true)
    expect(jobsRun().map(c => [c.model, c.aiModel])).toEqual(Array(3).fill([model, selected]))
    const recorded = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))
    expect([recorded.model, recorded.aiModel]).toEqual([model, selected])
    const rows = readdirSync(output).filter(n => n.startsWith('job-')).flatMap(n => JSON.parse(readFileSync(join(output, n), 'utf8')).results)
    expect(rows.filter(r => r.script.includes('-ai-ac') && r.agent !== 'codex').every(r => r.model === selected)).toBe(true)
    expect(rows.filter(r => !r.script.includes('-ai-ac')).every(r => r.model === model)).toBe(true)
  })

  test('defaults AI to a non-Opus CI model without imposing a family restriction', async () => {
    process.env.CI_ANTHROPIC_MODEL = 'org/model:version@pin'
    expect(await run()).toBe(true)
    expect(jobsRun().map(c => [c.model, c.aiModel])).toEqual(Array(3).fill(['org/model:version@pin', 'org/model:version@pin']))
  })

  test.each(['', 'model with spaces', 'model\n', 'model\r', '-model', 'a'.repeat(257), 'model$(command)'])('invalid AI override %j refuses before filesystem or child effects', async value => {
    process.env.CI_ANTHROPIC_AI_MODEL = value
    expectMatrixRefusal(await expectRejection(run()), 'Invalid matrix model identifier')
    expect(calls).toEqual([])
    expect(existsSync(output)).toBe(false)
  })

  test.each(['AI', 'ordinary'])('a result using the other routing model fails its %s invocation', async kind => {
    const selected = 'aws/anthropic/bedrock-claude-opus-5-5'
    process.env.CI_ANTHROPIC_AI_MODEL = selected
    response = argv => {
      if (argv[1] !== 'run' || argv.includes('codex-probe') || argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const job = jobForArgv(argv), rows = resultsFor(job, model, selected)
      const at = job.invocations.findIndex(i => (i.model === 'opus') === (kind === 'AI'))
      if (at < 0) return { text: rows.map(resultLine).join('\n') }
      rows[at]!.model = kind === 'AI' ? model : selected
      return { text: rows.map(resultLine).join('\n') }
    }
    expect(await run()).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test('Codex runs once locally after Claude with only its one login mount and recorded model', async () => {
    const privateValue = fakeToken('', 'host-config-value')
    writeFileSync(codex.config, `model="${codexModel}"\nmodel_reasoning_effort="${privateValue}"\n[profiles.private]\nendpoint="${privateValue}"\n`)
    let lockHeld = false
    response = argv => {
      if (argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) lockHeld = probeFlock(join(codex.home, 'codex-login.lock')) === 'held'
      return {}
    }
    expect(await run()).toBe(true)
    expect(lockHeld).toBe(true)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
    const call = codexRuns()[0]!, args = call.argv
    expect(call.codexModel).toBe(codexModel)
    expect(decodeCodexHostConfigKeys(call.hostConfigKeys)).toEqual([
      ['model'], ['model_reasoning_effort'], ['profiles', 'private', 'endpoint'], ['profiles', 'private'], ['profiles'],
    ])
    expect(args.filter((_, i) => args[i - 1] === '--env')).toEqual(['CODEX_TEST_MODEL', 'CODEX_HOST_CONFIG_KEYS'])
    expect(args.some(arg => arg.includes(call.hostConfigKeys!) || arg.includes('inherited-untrusted-projection'))).toBe(false)
    expect(jobsRun().every(call => !call.argv.includes('CODEX_HOST_CONFIG_KEYS'))).toBe(true)
    assertNoLeak(call.hostConfigKeys)
    expect(args.filter((_, i) => args[i - 1] === '--mount')).toEqual([`type=bind,source=${codex.auth},target=${CODEX_LOGIN_TARGET}`])
    expect(args[args.indexOf('--ulimit') + 1]).toBe('core=0')
    expect(args[args.indexOf('--memory') + 1]).toBe(String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES))
    expect(args[args.indexOf('--memory-swap') + 1]).toBe(String(Number(MATRIX_MEMORY) + CODEX_EXTRA_MEMORY_BYTES))
    expect(args).not.toContain('--rm')
    expect(jobsRun().every(call => !call.argv.includes('--mount') && !call.argv.includes(codex.auth))).toBe(true)
    expect(calls.every(call => ['bun', 'bash', 'docker'].includes(call.argv[0]!))).toBe(true)
    const report = JSON.parse(readFileSync(join(output, 'job-codex.json'), 'utf8'))
    expect(report.codexModel).toBe(codexModel)
    expect(report.results).toEqual(codexResults())
    expect(stdout).toContain(`recorded: codex-model ${codexModel}\n`)
  })

  test.each(['failure', 'missing', 'malformed', 'banner', 'stale', 'digest', 'selected'] as const)(
    'Codex probe refuses %s before any mounted job', async kind => {
      response = argv => {
        if (!argv.includes('codex-probe')) return {}
        const record = kind === 'missing' ? '' : kind === 'malformed' ? '{' : kind === 'banner' ? `codex-cli ${CODEX_VERSION}`
          : JSON.stringify({ ...CODEX_RELEASE, ...(
            kind === 'stale' ? { version: '0.0.1' } : kind === 'digest' ? { archiveSha256: '0'.repeat(64) }
              : kind === 'selected' ? { executable: '/other/codex' } : {}) })
        return { code: kind === 'failure' ? 1 : 0, text: `${process.getuid!()}\n${record}\n` }
      }
      expect(await run(false, true)).toBe(false)
      expect(stdout.join('')).toContain('native install verification failed')
      expect(codexRuns()).toHaveLength(0)
      expect(calls.some(c => c.argv.includes('--mount'))).toBe(false)
      expect(calls.some(c => c.argv[1] === 'rm' && c.argv.at(-1)?.endsWith('-uid'))).toBe(true)
      expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
    })

  test.each(['absent', 'duplicate', 'foreign', 'unbound'] as const)(
    'successful Codex trials with %s install evidence cannot establish PASS', async kind => {
      const rows = codexResults()
      if (kind === 'unbound') for (const row of rows) row.codexNative = { ...codexNative, imageId: 'sha256:' + 'f'.repeat(64) }
      const log = codexLog(rows)
      const text = kind === 'absent' ? log.replace(jobNative, '') : kind === 'duplicate' ? log.replace(trialNative, `${trialNative}\n${trialNative}`)
        : kind === 'foreign' ? log.replace(trialNative, trialNative + 'x') : log
      response = argv => argv.includes('/opt/cscb-ci/real-agent-codex-job.sh') ? { text } : {}
      expect(await run(false, true)).toBe(false)
      expect(codexRuns()).toHaveLength(1)
      expect(existsSync(join(output, 'job-codex.json'))).toBe(false)
      expect(stdout.join('')).toContain('Codex login verification failed')
      expect(acks).toHaveLength(0)
      expect(existsSync(join(output, 'codex-docker.log'))).toBe(false)
    })

  test('invalid host-key projection refuses the heavy run before build, lock or launch', async () => {
    writeFileSync(codex.config, `model="${codexModel}"\nmodel="duplicate"\n`)
    expect(await run()).toBe(false)
    expect(calls).toEqual([])
    expect(existsSync(join(codex.home, 'codex-login.lock'))).toBe(false)
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT FAIL /)
  })

  test('Codex positive message-copy counts survive reports and contribute to totals without failing the matrix', async () => {
    const rows = codexResults().map((row, i) => ({ ...row, duplicates: i + 1 }))
    response = argv => argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')
      ? { text: codexLog(rows) } : {}
    expect(await run()).toBe(true)
    expect(codexRuns()).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(output, 'job-codex.json'), 'utf8')).results).toEqual(rows)
    const claudeCopies = plan().reduce((sum, job) => sum + job.invocations.length * 2, 0)
    const totals = JSON.parse(stdout.find(line => line.startsWith('tokens: '))!.slice('tokens: '.length))
    expect(totals.duplicates).toBe(claudeCopies + rows.reduce((sum, row) => sum + row.duplicates, 0))
    expect(stdout.at(-1)).toMatch(/^REAL-AGENT-VERDICT PASS /)
  })

  test.each((['missing', 'duplicate-result-row', 'wrong-version', 'wrong-model', 'failed', 'unreported', 'unfinished', 'wrong-agent', 'missing-copy-count', 'negative-copy-count', 'fractional-copy-count', 'unsafe-copy-count', 'missing-usage', 'malformed-usage', 'zero-usage'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('Codex %s (codexOnly=%s) evidence blocks PASS and retires without retry', async (kind, codexOnly) => {
    response = argv => {
      if (!argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      const rows = codexResults()
      const row = rows[rows.length - 1]!
      if (kind === 'missing') rows.pop()
      if (kind === 'duplicate-result-row') rows[rows.length - 1] = rows[0]!
      if (kind === 'wrong-version') row.version = '0.159.1'
      if (kind === 'wrong-model') row.model = 'other-model'
      if (kind === 'failed') row.exit = 1
      if (kind === 'unreported') row.reported = false
      if (kind === 'unfinished') row.completed = false
      if (kind === 'wrong-agent') delete row.agent
      if (kind === 'missing-copy-count') row.duplicates = null
      if (kind === 'negative-copy-count') row.duplicates = -1
      if (kind === 'fractional-copy-count') row.duplicates = 0.5
      if (kind === 'unsafe-copy-count') row.duplicates = Number.MAX_SAFE_INTEGER + 1
      if (kind === 'missing-usage') row.tokens = null
      if (kind === 'malformed-usage') row.tokens!.input = -1
      if (kind === 'zero-usage') row.tokens = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
      return { text: codexLog(rows) }
    }
    expect(await run(false, codexOnly)).toBe(false)
    if (kind === 'missing' || kind === 'duplicate-result-row') {
      expect(failures).toEqual([{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac106:3',
        outcome: kind === 'missing' ? 'frame-refused' : 'approve-refused' }])
    }
    if (kind === 'failed') expect(failures).toEqual([{ site: 'job-results', withhold: 'none' }])
    expect(jobsRun()).toHaveLength(codexOnly ? 0 : 3)
    expect(codexRuns()).toHaveLength(1)
    expect(existsSync(join(output, 'job-codex.json'))).toBe(false)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe(
      ['failed', 'unreported', 'unfinished', 'zero-usage'].includes(kind) ? 'free' : 'held')
    expect(calls.some(call => call.argv[1] === 'rm' && call.argv.at(-1) === containerId)).toBe(true)
    expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
  })

  test.each((['original', 'rotated'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('rejects a leaked %s (codexOnly=%s) Codex token while masking every artifact', async (generation, codexOnly) => {
    response = argv => {
      if (!argv.includes('/opt/cscb-ci/real-agent-codex-job.sh')) return {}
      refresh = 'rotated'
      const secret = generation === 'original' ? codex.tokens.access : fakeCodexGrant(refresh).json.tokens.access_token
      return { text: `private diagnostic ${secret}\n` + codexLog() }
    }
    expect(await run(false, codexOnly)).toBe(false)
    expect(existsSync(join(output, 'codex-docker.log'))).toBe(false)
    expect(acks).toHaveLength(0)
    expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
  })

  test.each((['invalid-json', 'replacement', 'mode'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('post-run login %s (codexOnly=%s) corruption blocks PASS and retains the lock', async (kind, codexOnly) => {
    response = argv => {
      if (argv[1] !== 'rm' || argv.at(-1) !== containerId) return {}
      if (kind === 'invalid-json') writeFileSync(codex.auth, fakeToken('', 'broken-login'))
      if (kind === 'replacement') { renameSync(codex.auth, join(codex.home, 'old-auth')); codex.writeLogin('replacement') }
      if (kind === 'mode') chmodSync(codex.auth, 0o644)
      return {}
    }
    expect(await run(false, codexOnly)).toBe(false)
    expect(stdout.join('')).toContain('codex login --device-auth')
    expectWithheld()
  })

  test.each((['uid', 'uid-cleanup', 'codex-cleanup', 'inspect', 'inspect-image', 'inspect-exit', 'inspect-running', 'inspect-memory'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('Codex %s (codexOnly=%s) failure prevents PASS', async (kind, codexOnly) => {
    let cleanupFailures = 0
    inspectionFault = row => {
      if (kind === 'inspect-image') row.Image = 'sha256:' + 'f'.repeat(64)
      if (kind === 'inspect-exit' && driver) row.State.ExitCode = 7
      if (kind === 'inspect-running' && driver) row.State.Running = true
      if (kind === 'inspect-memory') row.HostConfig.Memory = 1
    }
    response = argv => {
      if (kind === 'uid' && argv.includes('codex-probe')) return { text: String(process.getuid!() + 1) + '\n' + releaseLine + '\n' }
      if (kind === 'uid-cleanup' && argv[1] === 'rm' && argv.at(-1)?.endsWith('-uid')) return { code: 1 }
      if (kind === 'codex-cleanup' && argv[1] === 'rm' && argv.at(-1) === containerId && cleanupFailures++ === 0) return { code: 1 }
      if (kind === 'inspect' && argv[1] === 'container' && argv[2] === 'inspect') return { text: 'not JSON' }
      return {}
    }
    expect(await run(false, codexOnly)).toBe(false)
    expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
  })

  test.each((['timeout', 'SIGTERM'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('Codex %s (codexOnly=%s) retires its local job, postchecks the login and retains the lock', async (kind, codexOnly) => {
    const before = process.listeners('SIGTERM')
    refresh = 'interrupted'
    response = argv => argv.includes('/opt/cscb-ci/real-agent-codex-job.sh') ? { hang: true } : {}
    const pending = run(false, codexOnly)
    for (let i = 0; i < 100 && !driver; i++) await clock.flush()
    expect(codexRuns()).toHaveLength(1)
    if (kind === 'timeout') await clock.advance(MATRIX_TIMEOUT_MS)
    else interruptMatrix(before)
    expect(await pending).toBe(false)
    expect(failures).toEqual(kind === 'timeout'
      ? [{ site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac11:1', outcome: 'timeout' }]
      : [{ site: 'interrupted', withhold: 'discard-after-lease-close' }])
    expect(jobsRun()).toHaveLength(codexOnly ? 0 : 3)
    expect(codexRuns()).toHaveLength(1)
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
    expect(acks).toEqual([])
    expect(retained.has(fakeCodexGrant(refresh).json.tokens.access_token)).toBe(true)
    expect(readFileSync(codex.auth).equals(fakeCodexGrant().bytes)).toBe(true)
    expect(existsSync(join(output, 'codex-docker.log'))).toBe(false)
    expect(calls.some(call => call.argv[1] === 'rm' && call.argv.at(-1) === containerId)).toBe(true)
    expect(existsSync(join(output, 'job-codex.json'))).toBe(false)
    expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
  })

  test.each((['survivor', 'unreadable'] as const).flatMap(kind => [false, true].map(codexOnly => [kind, codexOnly] as const)))('Codex %s (codexOnly=%s) retirement proof refuses the heavy run before building or launching', async (kind, codexOnly) => {
    response = argv => argv.join(' ') === codexLoginContainerListArgs().join(' ')
      ? kind === 'survivor' ? { text: 'earlier-container-id\n' } : { code: 1 } : {}
    expect(await run(false, codexOnly)).toBe(false)
    expect(calls.map(call => call.argv)).toEqual([codexLoginContainerListArgs(), codexLoginContainerListArgs()])
    expect(jobsRun()).toEqual([])
    expect(codexRuns()).toEqual([])
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
    expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
  })

  test.each([false, true])('unresolved retirement preserves the login lease until runner exit (codexOnly=%s)', async codexOnly => {
    response = argv => argv[1] === 'rm' && argv.at(-1) === containerId ? { code: 1 } : {}
    try {
      expect(await run(false, codexOnly)).toBe(false)
      expect(codexRuns()).toHaveLength(1)
      expect(jobsRun()).toHaveLength(codexOnly ? 0 : 3)
      expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('held')
      expect(stdout.join('')).toContain('Codex login verification failed')
      expect(stdout.at(-1)).toMatch(codexOnly ? /^REAL-AGENT-CODEX-VERDICT FAIL / : /^REAL-AGENT-VERDICT FAIL /)
    } finally { release() }
    expect(probeFlock(join(codex.home, 'codex-login.lock'))).toBe('free')
  })

  test('output options forbid checkout and test-results paths and reject unknown or incomplete arguments', () => {
    expect(matrixOptions(['--plan', '--output', output], repo)).toEqual({ repo, output, planOnly: true })
    for (const path of [repo, join(repo, 'results'), '/test-results', '/test-results/run'])
      expect(() => matrixOptions(['--output', path], repo)).toThrow('outside')
    for (const args of [['--output'], ['--unknown']]) expect(() => matrixOptions(args, repo)).toThrow('Usage')
  })

  test('output refusal follows symlinked checkout paths before creating a result directory', () => {
    const alias = join(root, 'checkout-alias')
    symlinkSync(repo, alias, 'dir')
    expect(() => matrixOptions(['--output', join(alias, 'results')], repo)).toThrow('outside')
    expect(existsSync(join(repo, 'results'))).toBe(false)
  })
})
