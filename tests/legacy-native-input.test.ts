/** Pure transcript/plan controls; no AD, model, tmux, Docker or network. */
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { AssertionError } from 'node:assert'
import { fakeToken, BOT_TOKEN_PREFIX, assertNoLeak } from './test-helpers/credentials.ts'
import { legacyNativeProof, LEGACY_NATIVE_ACK, LEGACY_NATIVE_INPUT } from './real-agent/legacy-native-proof.ts'
import { parseDeliveryTranscriptRecord, receiptTextMatches } from '../src/delivery-receipt.ts'
import type { TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { cannedGetResult, cannedStatusResult, cannedFindMissing, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { nativeDriverControl } from './real-agent/native-driver-control.ts'
import { AI_CRITERIA, GATE_SLUGS, HEAVY_SCRIPTS, assertJobComplete, discoverGateScripts, matrixOptions, matrixPlan, parseResultLine, selectedClaudePlan } from '../scripts/real-agent-matrix.ts'

const adapters = { parseDeliveryTranscriptRecord, receiptTextMatches }
function fixture() {
  const before = { instance_id: 'cscb_native', agent: 'claude', state: 'waiting', session_id: 'session',
    cwd: '/scenario/work', jsonl_path: '/scenario/home/.claude/projects/work/session.jsonl', fixture_observed_at_ms: 1000 }
  const user = { type: 'user', uuid: 'input-uuid', sessionId: 'session', message: { role: 'user', content: LEGACY_NATIVE_INPUT } }
  const entries: TranscriptEntry[] = [
    { path: before.jsonl_path, offset: 1, at: 1001, value: user, ...parseDeliveryTranscriptRecord('claude', user) },
    { path: before.jsonl_path, offset: 2, at: 1002, kind: 'other', value: { type: 'assistant', sessionId: 'session',
      message: { stop_reason: 'end_turn', content: [{ type: 'text', text: LEGACY_NATIVE_ACK }] } } },
  ]
  return { before, after: { ...before }, entries }
}
const proof = (f: ReturnType<typeof fixture>) => legacyNativeProof(f.before, f.after, f.entries, adapters)

test.each(['fresh', 'known-path', 'foreign-before-send', 'foreign-after-send', 'missing-transcript', 'changed-known-path',
  'foreign-cwd', 'missing-answer', 'duplicate-input', 'uncertain-send', 'wrong-binary', 'client-error', 'client-assertion', 'client-proof-reason', 'normalized-get', 'normalized-status', 'normalized-identity'])(
  'actual legacy driver admission/send/completion flow: %s', async mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'legacy-native-flow-'))
    const home = join(root, 'home'), work = join(root, 'work'), projects = join(home, '.claude/projects/work')
    mkdirSync(projects, { recursive: true }); mkdirSync(work)
    const path = join(projects, 'session.jsonl'), instance = 'cscb_native'
    // A fresh native row can have null here despite the legacy client type.
    let current: any = { ...cannedGetResult({ instance_id: instance, agent: 'claude', state: 'waiting', session_id: 'session', cwd: work }),
      jsonl_path: ['known-path', 'changed-known-path'].includes(mode) ? path : null }
    let sends = 0, reads = 0
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'legacy-client-body')
    const raw = makeStubClient({ binaryVersion: mode === 'wrong-binary' ? secret : '0.17.0', getFn: () => {
      reads++
      if (mode === 'client-proof-reason') throw new Error('native input changed session')
      if (mode === 'normalized-get' && reads === 4) return { ...current, state: secret }
      if (mode === 'normalized-identity' && reads === 4) return { ...current, labels: { private: secret } }
      if (mode === 'client-error') throw new TypeError(secret)
      if (mode === 'client-assertion') throw new AssertionError({ message: secret })
      return structuredClone(current)
    },
      statusResult: cannedStatusResult({ state: mode === 'normalized-status' ? secret as any : 'waiting' }),
      sendKeysFn: params => {
        sends++
        expect(params).toEqual({ instance_id: instance, text: LEGACY_NATIVE_INPUT })
        const at = Date.now(), values = [
          { type: 'user', uuid: 'input-uuid', timestamp: at, sessionId: 'session', message: { role: 'user', content: LEGACY_NATIVE_INPUT } },
          { type: 'assistant', timestamp: at, sessionId: 'session', message: { role: 'assistant', stop_reason: 'end_turn',
            content: [{ type: 'text', text: LEGACY_NATIVE_ACK }] } },
        ]
        if (mode === 'missing-answer') values.pop()
        if (mode === 'duplicate-input') values.push(values[0]!)
        writeFileSync(path, values.map(v => JSON.stringify(v)).join('\n') + '\n')
        current = { ...current, jsonl_path: mode === 'missing-transcript' ? null : mode === 'changed-known-path' ? path + '.other' : path,
          session_id: mode === 'foreign-after-send' ? 'foreign' : 'session' }
        if (mode === 'uncertain-send') throw new Error('inert uncertain send')
        return { instance_id: instance, sent: true }
      } })
    try {
      const run = await nativeDriverControl(root, 'legacy')
      const context = { root, home, work, instance, raw, pkg: join(import.meta.dir, '..'), evidenceDirectory: root }
      if (['wrong-binary', 'client-error', 'client-assertion', 'client-proof-reason'].includes(mode)) {
        let failure
        try { await run('ready', context) } catch (error) { failure = run.failure(error, 'ready') }
        const reason = mode === 'wrong-binary' ? 'binary: legacy native consumer selected the wrong AD binary'
          : mode === 'client-error' ? 'row: TypeError' : mode === 'client-assertion' ? 'row: AssertionError' : 'row: Error'
        expect(failure).toEqual({ lines: ['FAIL: legacy native input phase lacks its required evidence: ready:' + reason], exitCode: 1 })
        expect(JSON.stringify(failure)).not.toContain(secret); assertNoLeak(failure)
        expect(sends).toBe(0)
        return
      }
      await run('ready', context)
      expect(existsSync(path)).toBe(false)
      expect(sends).toBe(0)
      if (mode === 'foreign-before-send') current.session_id = 'foreign'
      if (mode === 'foreign-cwd') current.cwd = join(root, 'foreign')
      if (['foreign-before-send', 'foreign-cwd'].includes(mode)) {
        await expect(run('send', context)).rejects.toThrow()
        expect(sends).toBe(0)
        expect(existsSync(join(root, 'legacy-native-send-attempted'))).toBe(false)
        return
      }
      if (mode === 'uncertain-send') await expect(run('send', context)).rejects.toThrow('inert uncertain send')
      else await run('send', context)
      expect(sends).toBe(1)
      expect(readFileSync(join(root, 'legacy-native-send-attempted'), 'utf8')).toBe('once\n')
      if (mode.startsWith('normalized-')) {
        let failure
        try { await run('complete', context) } catch (error) { failure = run.failure(error) }
        const reason = mode === 'normalized-get' ? 'normalize: normalized get state is not waiting'
          : mode === 'normalized-status' ? 'normalize: normalized status state is not waiting' : 'identity: legacy consumer changed identity field labels'
        expect(failure).toEqual({ lines: ['FAIL: legacy native input phase lacks its required evidence: complete:' + reason], exitCode: 1 })
        expect(JSON.stringify(failure)).not.toContain(secret); assertNoLeak(failure)
      } else if (['fresh', 'known-path'].includes(mode)) {
        await run('complete', context)
        const result = JSON.parse(readFileSync(join(root, 'legacy-native-input.json'), 'utf8'))
        expect(result).toMatchObject({ session_id: 'session', receipt_uuid: 'input-uuid', inputs: 1, completed_answers: 1, binary_version: '0.17.0' })
      } else if (mode !== 'uncertain-send') {
        const reason = mode === 'foreign-after-send' ? 'native input changed session'
          : mode === 'missing-transcript' ? 'native input has no post-input transcript'
          : mode === 'changed-known-path' ? 'native input changed known transcript'
          : mode === 'missing-answer' ? 'legacy native acknowledgement missing or duplicated' : 'legacy native input missing or duplicated'
        let failure
        try { await run('complete', context) } catch (error) {
          expect((error as Error).message).toContain(reason)
          failure = run.failure(error)
        }
        expect(failure).toEqual({ lines: ['FAIL: legacy native input phase lacks its required evidence: complete:'
          + (['missing-answer', 'duplicate-input'].includes(mode) ? 'proof' : 'observe') + ': ' + reason], exitCode: 1 })
        assertNoLeak(failure)
        expect(existsSync(join(root, 'legacy-native-input.json'))).toBe(false)
      }
      // Return to the admitted identity so this specifically exercises wx,
      // rather than failing a preceding readiness/continuity predicate.
      current = { ...current, session_id: 'session', jsonl_path: path }
      await expect(run('send', context)).rejects.toThrow('EEXIST')
      expect(sends).toBe(1)
    } finally { raw.close(); rmSync(root, { recursive: true, force: true }) }
  })

test.each(['heal-null', 'heal-empty', 'heal-undefined', 'recorded', 'unhealed', 'sweep-error', 'reread-error',
  'foreign-session', 'missing-session', 'foreign-instance', 'foreign-agent', 'known-path-heal-same', 'known-path-heal-changed',
  'healed-outside-projects', 'healed-session-changed'])
('actual legacy complete heals only its own missing transcript through find-missing: %s', async mode => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-heal-'))
  const home = join(root, 'home'), work = join(root, 'work'), projects = join(home, '.claude/projects/work')
  mkdirSync(projects, { recursive: true }); mkdirSync(work)
  const path = join(projects, 'session.jsonl'), instance = 'cscb_native', secret = fakeToken(BOT_TOKEN_PREFIX, 'find-missing-body')
  let current: any = { ...cannedGetResult({ instance_id: instance, agent: 'claude', state: 'waiting', session_id: 'session', cwd: work }),
    jsonl_path: mode.startsWith('known-path-') ? path : null }
  const calls: string[] = [], findMissingCalls: {}[] = []
  let swept = false
  const raw = makeStubClient({ binaryVersion: '0.17.0', getFn: () => {
    calls.push('get')
    if (mode === 'reread-error' && swept) throw new RangeError(secret)
    return structuredClone(current)
  }, statusResult: cannedStatusResult({ state: 'waiting' }), findMissingCalls,
  findMissingFn: () => {
    calls.push('findMissing'); swept = true
    if (mode === 'sweep-error') throw new TypeError(secret)
    if (mode !== 'unhealed') current.jsonl_path = mode === 'known-path-heal-changed' ? path + '.changed'
      : mode === 'healed-outside-projects' ? join(root, 'outside.jsonl') : path
    if (mode === 'healed-session-changed') current.session_id = 'foreign'
    return cannedFindMissing()
  }, sendKeysFn: () => {
    const at = Date.now()
    writeFileSync(path, [
      { type: 'user', uuid: 'input-uuid', timestamp: at, sessionId: 'session', message: { role: 'user', content: LEGACY_NATIVE_INPUT } },
      { type: 'assistant', timestamp: at, sessionId: 'session', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: LEGACY_NATIVE_ACK }] } },
    ].map(v => JSON.stringify(v)).join('\n') + '\n')
    current.jsonl_path = mode === 'recorded' ? path : mode === 'heal-empty' ? '' : mode === 'heal-undefined' ? undefined : null
    if (mode === 'foreign-session') current.session_id = 'foreign'
    if (mode === 'missing-session') current.session_id = ''
    if (mode === 'foreign-instance') current.instance_id = 'other'
    if (mode === 'foreign-agent') current.agent = 'codex'
    return { instance_id: instance, sent: true }
  } })
  try {
    const run = await nativeDriverControl(root, 'legacy')
    const context = { root, home, work, instance, raw, pkg: join(import.meta.dir, '..'), evidenceDirectory: root }
    await run('ready', context); await run('send', context)
    calls.length = 0
    const bypass = ['recorded', 'foreign-session', 'missing-session', 'foreign-instance', 'foreign-agent'].includes(mode)
    const positive = ['heal-null', 'heal-empty', 'heal-undefined', 'recorded', 'known-path-heal-same'].includes(mode)
    let failure
    try { await run('complete', context) } catch (error) { failure = run.failure(error) }
    expect(findMissingCalls).toEqual(bypass ? [] : [{}])
    if (!bypass) expect(calls.slice(0, mode === 'sweep-error' ? 2 : 3)).toEqual(mode === 'sweep-error' ? ['get', 'findMissing'] : ['get', 'findMissing', 'get'])
    else expect(calls).not.toContain('findMissing')
    if (positive) {
      expect(failure).toBeUndefined()
      const result = JSON.parse(readFileSync(join(root, 'legacy-native-input.json'), 'utf8'))
      expect(result).toMatchObject({ inputs: 1, completed_answers: 1, session_id: 'session',
        transcript_reference: mode === 'recorded' ? 'recorded' : 'healed-by-find-missing' })
    } else {
      const reason = mode === 'sweep-error' ? 'TypeError' : mode === 'reread-error' ? 'RangeError'
        : mode === 'foreign-session' || mode === 'healed-session-changed' ? 'native input changed session'
        : ['missing-session', 'foreign-instance', 'foreign-agent'].includes(mode) ? 'native input has foreign identity/session/cwd'
        : mode === 'known-path-heal-changed' ? 'native input changed known transcript'
        : mode === 'healed-outside-projects' ? 'legacy native transcript escaped scenario projects' : 'native input has no post-input transcript'
      expect(failure).toEqual({ lines: ['FAIL: legacy native input phase lacks its required evidence: complete:observe: ' + reason], exitCode: 1 })
      expect(existsSync(join(root, 'legacy-native-input.json'))).toBe(false)
      expect(JSON.stringify(failure)).not.toContain(secret); assertNoLeak(failure)
    }
  } finally { raw.close(); rmSync(root, { recursive: true, force: true }) }
})

test('legacy input requires exact native intake and its completed answer in the admitted conversation', () => {
  expect(proof(fixture())).toEqual({ instance_id: 'cscb_native', session_id: 'session', receipt_uuid: 'input-uuid', inputs: 1, completed_answers: 1 })
})

const mutations: [string, (f: ReturnType<typeof fixture>) => void][] = [
  ['wrong target', f => { f.after.instance_id = 'foreign' }],
  ['unidentified target', f => { f.before.instance_id = ''; f.after.instance_id = '' }],
  ['still working', f => { f.after.state = 'working' }],
  ['different conversation', f => { f.after.session_id = 'other' }],
  ['different transcript', f => { f.after.jsonl_path += '.other' }],
  ['no admission time', f => { f.before.fixture_observed_at_ms = NaN }],
  ['missing input', f => { f.entries.shift() }],
  ['duplicate input', f => { f.entries.push(structuredClone(f.entries[0]!)) }],
  ['stale input', f => { f.entries[0]!.at = 999 }],
  ['substring input', f => { f.entries[0]!.text += ' extra' }],
  ['foreign input session', f => { f.entries[0]!.value.sessionId = 'other' }],
  ['sidechain input', f => { f.entries[0]!.value.isSidechain = true }],
  ['meta input', f => { f.entries[0]!.value.isMeta = true }],
  ['missing receipt identity', f => { f.entries[0]!.uuid = '' }],
  ['hook context instead of typed input', f => { f.entries[0]!.kind = 'covered-take-in' }],
  ['missing answer', f => { f.entries.pop() }],
  ['duplicate answer', f => { f.entries.push(structuredClone(f.entries[1]!)) }],
  ['incomplete answer', f => { f.entries[1]!.value.message.stop_reason = null }],
  ['wrong acknowledgement', f => { f.entries[1]!.value.message.content[0].text = 'other' }],
  ['API error answer', f => { f.entries[1]!.value.isApiErrorMessage = true }],
  ['answer before input', f => { f.entries[1]!.offset = 0 }],
  ['sidechain answer', f => { f.entries[1]!.value.isSidechain = true }],
]
test.each(mutations)('legacy input rejects %s', (_label, mutate) => {
  const f = fixture(); mutate(f)
  expect(() => proof(f)).toThrow()
})

const script = 'test-107-fmk-real-legacy-input.sh'
const gates = discoverGateScripts(GATE_SLUGS.map((slug, index) => `test-${32 + index}-fmk-real-${slug}.sh`))
const heavy = [...HEAVY_SCRIPTS, ...AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)]

test('new native leg participates in every full version job and can be selected alone at three fresh trials', () => {
  const full = matrixPlan('2.1.999', gates, heavy)
  expect(full.map(job => job.invocations.filter(i => i.script === `real-agent/${script}`).length)).toEqual([1, 1, 1])
  const jobs = selectedClaudePlan(['2.1.296'], gates, heavy, false, undefined, [script])
  expect(jobs).toEqual([{ version: '2.1.296', runtimeLatest: false,
    invocations: [1, 2, 3].map(trial => ({ script: `real-agent/${script}`, trial, model: 'default' })) }])
  const results = jobs[0]!.invocations.map(item => ({ ...item, version: jobs[0]!.version, model: 'test-model', exit: 0,
    reported: true, duplicates: 0, tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 } }))
  for (const result of results) expect(parseResultLine('real-agent-result: ' + JSON.stringify(result))).toEqual(result)
  expect(() => assertJobComplete(jobs[0]!, results, 'test-model', 'test-model')).not.toThrow()
  expect(() => assertJobComplete(jobs[0]!, results.slice(1), 'test-model', 'test-model')).toThrow()
  expect(() => selectedClaudePlan(['2.1.296'], gates, heavy.filter(name => name !== script), false, undefined, [script])).toThrow()
})

test('selected heavy CLI and direct planner reject empty/unknown/repeated/conflicting selections', () => {
  const root = mkdtempSync(join(process.env.HOME!, 'native-heavy-options-'))
  try {
    const args = ['--output', join(root, 'output'), '--claude-versions', '2.1.296']
    expect(matrixOptions([...args, '--heavy-scripts', script]).heavyScripts).toEqual([script])
    for (const names of ['', 'missing.sh', `${script},${script}`, '../' + script]) {
      expect(() => matrixOptions([...args, '--heavy-scripts', names])).toThrow()
      expect(() => selectedClaudePlan(['2.1.296'], gates, heavy, false, undefined, names.split(','))).toThrow()
    }
    for (const extra of [['--ai-only'], ['--ai-criteria', '11'], ['--codex-only']]) {
      expect(() => matrixOptions([...args, '--heavy-scripts', script, ...extra])).toThrow()
    }
    expect(() => matrixOptions(['--output', join(root, 'output'), '--heavy-scripts', script])).toThrow()
    expect(() => selectedClaudePlan(['2.1.296'], gates, heavy, true, undefined, [script])).toThrow()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Source only scenario.sh's actual log/closing declarations, following the
// existing displayed-state harness. No image setup or native process runs.
function legacyClosing(testName: string, mode = 'stop', action: 'set' | 'closing' | 'legacy' = 'closing') {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-teardown-closing-'))
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const helper = (name: string) => {
    const match = scenario.match(new RegExp(`^${name}\\(\\) \\{\n[\\s\\S]*?^\\}`, 'm'))
    if (!match) throw new Error('missing real closing declaration: ' + name)
    return match[0]
  }
  const declarations = ['fail', '_scenario_add', '_scenario_to_us', '_scenario_record_load', '_scenario_role_at',
    '_scenario_split_line', '_scenario_eval_words', '_scenario_decode_words', '_scenario_ad_verb', '_scenario_finished_kill_words',
    '_scenario_shim_diagnostic', '_scenario_read_log', '_scenario_query_prep', '_scenario_offending', '_scenario_closing_ran',
    'assert_no_server_tmux', 'assert_no_cscb_include_finished', '_scenario_legacy_stop_parent',
    'assert_legacy_teardown_no_finished', 'assert_no_cscb_delete'].map(helper).join('\n')
  const closingList = scenario.slice(scenario.indexOf('SCENARIO_CLOSING_ASSERTIONS=('), scenario.indexOf("# agent-director's default stopping window"))
  const call = (pid: number, parentPid: number, parent: string, words: string) => `call\t2.000000\t${pid}\t${parentPid}\t${parent}\t${words}\n`
  try {
    mkdirSync(join(root, 'state'))
    writeFileSync(join(root, 'functions.sh'), declarations + '\n' + closingList)
    writeFileSync(join(root, 'ad.log'), mode === 'missing' ? '' : call(200, mode === 'foreign' ? 999 : 100,
      mode === 'server' ? 'bun server.js' : 'bun cli.ts', mode === 'finished' ? 'kill --include-finished'
        : mode === 'kill-finished' ? 'kill-finished' : mode === 'delete' ? 'delete' : 'version'))
    writeFileSync(join(root, 'tmux.log'), call(300, 200, 'agent-director', 'list-sessions'))
    writeFileSync(join(root, 'process.log'), `proc\t${mode === 'server' ? 'server' : 'run'}\t100\t1\t1.000000\t${mode === 'driver' ? 'bun driver.ts'
      : mode === 'server' ? 'bun server.js' : '/private/cli.ts stop --stop-bots'}\n${mode === 'late' ? 'gone\t100\t1\t1.500000\n' : ''}`)
    const child = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail
TEST_NAME="$1"
SCENARIO_CLI=/private/cli.ts
SCENARIO_AD_SHIM_LOG="$HOME/ad.log"
SCENARIO_TMUX_SHIM_LOG="$HOME/tmux.log"
SCENARIO_CSCB_RECORD="$HOME/process.log"
_SCENARIO_REAL_AD_SHIM_LOG="$SCENARIO_AD_SHIM_LOG"
_SCENARIO_REAL_TMUX_SHIM_LOG="$SCENARIO_TMUX_SHIM_LOG"
_SCENARIO_REAL_CSCB_RECORD="$SCENARIO_CSCB_RECORD"
SCENARIO_SHELL_CMDLINE='bash fixture.sh'
SCENARIO_FMK=1
_SCENARIO_CLOSED=()
_scenario_cscb_after() { :; }
source "$HOME/functions.sh"
if [[ "$2" == set ]]; then
    printf 'SET=%s\\n' "\${SCENARIO_CLOSING_ASSERTIONS[*]}"
elif [[ "$2" == legacy ]]; then
    assert_legacy_teardown_no_finished
else
    for closing in "\${SCENARIO_CLOSING_ASSERTIONS[@]}"; do "$closing"; done
fi
printf 'CLOSED=%s\\n' "\${_SCENARIO_CLOSED[*]}"
`, 'fixture.sh', testName, action], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(root, { tools: ['sed'], extras: { SLACK_STATE_DIR: join(root, 'state') } }) })
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
    return { status: child.status, output: child.stdout + child.stderr }
  } finally { rmSync(root, { recursive: true, force: true }) }
}
const legacyClosingSet = 'assert_no_server_tmux assert_legacy_teardown_no_finished assert_no_cscb_delete'
const serverClosingSet = 'assert_no_server_tmux assert_no_cscb_include_finished assert_no_cscb_delete'
const nativeLegacyName = 'test-107-fmk-real-legacy-input'

test.each([nativeLegacyName, 'test-43-fmk-displayed-legacy', 'test-42-fmk-displayed-current', 'test-105-fmk-real-covered-current',
  nativeLegacyName + '-extra', 'prefix-' + nativeLegacyName, 'test-43-fmk-displayed-legacy-extra'])
('legacy teardown closing set uses exact entrypoint names: %s', name => {
  const r = legacyClosing(name, 'stop', 'set')
  expect(r.status).toBe(0)
  expect(r.output.split('\n')[0]).toBe('SET=' + ([nativeLegacyName, 'test-43-fmk-displayed-legacy'].includes(name) ? legacyClosingSet : serverClosingSet))
})
test('legacy teardown closing passes all three calls for test-107 recorded stop parent', () => {
  const r = legacyClosing(nativeLegacyName)
  expect(r).toEqual({ status: 0, output: 'CLOSED=assert_no_server_tmux assert_no_cscb_include_finished assert_legacy_teardown_no_finished assert_no_cscb_delete\n' })
})
test.each(['missing', 'foreign', 'driver', 'late', 'server'] as const)('legacy teardown test-107 rejects %s parent', mode => {
  const r = legacyClosing(nativeLegacyName, mode, 'legacy')
  expect(r.status).toBe(1)
  expect(r.output).toContain('assert_no_cscb_include_finished: positive control: no invocation')
  expect(r.output).toContain('has the recorded CSCB stop --stop-bots process as its parent')
  expect(r.output).not.toContain('CLOSED=')
})
test.each(['test-42-fmk-displayed-current', 'test-105-fmk-real-covered-current', nativeLegacyName + '-extra',
  'prefix-' + nativeLegacyName, 'test-43-fmk-displayed-legacy-extra'])('legacy teardown guard refuses %s', name => {
  const r = legacyClosing(name, 'stop', 'legacy')
  expect(r.status).toBe(1)
  expect(r.output).toContain('legacy teardown control is only for test-43 and test-107')
})
test.each(['test-42-fmk-displayed-current', 'test-105-fmk-real-covered-current'])('default server closing still passes for %s', name => {
  expect(legacyClosing(name, 'server')).toEqual({ status: 0, output: 'CLOSED=' + serverClosingSet + '\n' })
})
test.each(['finished', 'kill-finished', 'delete'])('legacy teardown test-107 retains the negative %s check', mode => {
  const r = legacyClosing(nativeLegacyName, mode)
  expect(r.status).toBe(1)
  expect(r.output).toContain(mode === 'delete' ? 'run delete from a parent other than' : 'run a finished-row kill')
})
test('test-107 seeds trust and onboarding on both config paths before its no-pre-trust legacy spawn', () => {
  const script = readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8')
  const helper = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const persona = helper.match(/^real_persona\(\) \{\n[\s\S]*?^\}/m)![0]
  expect(persona).toContain('python3 - "${HOME}/.claude.json" "${REAL_WORK}"')
  expect(persona).toContain("d['projects'][work]={'hasTrustDialogAccepted':True,'hasCompletedProjectOnboarding':True}")
  expect(persona).toContain("with open(p,'w') as f: json.dump(d,f)")
  const seed = script.match(/^python3 - "\$\{HOME\}\/\.claude\.json" "\$\{HOME\}\/\.claude\/\.claude\.json" "\$\{REAL_WORK\}" <<'PY' \|\| fail '[^'\n]+'\n([\s\S]*?)^PY$/m)
  expect(seed).not.toBeNull()
  const body = seed![1]!
  const prepareAt = script.indexOf('\nreal_prepare '), personaAt = script.indexOf('\nreal_persona ')
  const spawnAt = script.indexOf('\nad_capture spawn ') + 1
  expect(prepareAt).toBeGreaterThan(0)
  expect(personaAt).toBeGreaterThan(prepareAt)
  expect(seed!.index!).toBeGreaterThan(personaAt)
  expect(spawnAt).toBeGreaterThan(seed!.index! + seed![0].length)
  expect(script.slice(spawnAt).match(/^ad_capture spawn [\s\S]*?^    --label .*$/m)![0]).toContain('--no-pre-trust')
  expect(body).toContain('source, target, work = sys.argv[1:]')
  expect(body).toContain('with open(source) as f:\n    prepared = json.load(f)')
  for (const key of ['numStartups', 'hasCompletedOnboarding', 'lastOnboardingVersion', 'customApiKeyResponses',
    'hasSeenAutoDefaultNudge', 'hasResetAutoModeOptInForDefaultOffer']) expect(body).toContain(`'${key}'`)
  expect(body).toContain('d = {key: prepared[key] for key in onboarding}')
  expect(body).toContain("d['projects'] = {work: {'hasTrustDialogAccepted': True, 'hasCompletedProjectOnboarding': True}}")
  expect(body).toContain("os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)")
  expect(body).toContain('os.fchmod(f.fileno(), 0o600)')
  expect(body).toContain('json.dump(d, f)')
  expect(body).not.toMatch(/os\.environ|print\(|prepared\.(?:copy|update)\(/)
})

test('test-107 closes with the three legacy assertions before its unchanged PASS marker', () => {
  const script = readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8')
  const lines = script.trim().split('\n')
  expect(lines.at(-1)).toBe('echo "PASS: ${TEST_NAME}"')
  expect(lines.slice(-4, -1)).toEqual(legacyClosingSet.split(' '))
  expect(script).not.toMatch(/^real_finish$/m)
})
