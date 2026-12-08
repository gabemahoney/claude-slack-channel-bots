/** Pure transcript/plan controls; no AD, model, tmux, Docker or network. */
import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { AssertionError } from 'node:assert'
import { fakeToken, BOT_TOKEN_PREFIX, assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { legacyNativeReady, legacyNativeReadinessWindow, legacyNativeProof, LEGACY_NATIVE_ACK, LEGACY_NATIVE_INPUT } from './real-agent/legacy-native-proof.ts'
import { parseDeliveryTranscriptRecord, receiptTextMatches } from '../src/delivery-receipt.ts'
import type { TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { cannedGetResult, cannedStatusResult, cannedFindMissing, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { nativeDriverControl } from './real-agent/native-driver-control.ts'
import { retainPaneEvidence } from './real-agent/pane-evidence.ts'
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

// Existing completion controls start with synthetic, already-observed readiness.
// The driver window controls below exercise the real first/second-read path.
function primeLegacyReadiness(root: string, row: any) {
  const at = Date.now()
  writeFileSync(join(root, 'legacy-native-spawn-returned-at-ms'), String(at - 7000))
  writeFileSync(join(root, 'legacy-native-readiness-first.json'), JSON.stringify({ row, at: at - 4000 }))
}

const readinessMutations: [string, (w: any) => void, string][] = [
  ['job-1 442 ms timeline', w => { w.first_observed_at_ms = 1376; w.ready_observed_at_ms = 1442; w.checked_at_ms = 1442 }, 'legacy native readiness first observation precedes spawn window'],
  ['first before 3 s', w => { w.first_observed_at_ms = 3999 }, 'legacy native readiness first observation precedes spawn window'],
  ['gap below 3 s', w => { w.ready_observed_at_ms = 6999 }, 'legacy native readiness observation gap is incomplete'],
  ['missing spawn', w => { delete w.spawn_returned_at_ms }, 'legacy native readiness has no valid spawn time'],
  ['empty spawn', w => { w.spawn_returned_at_ms = 0 }, 'legacy native readiness has no valid spawn time'],
  ['missing first time', w => { delete w.first_observed_at_ms }, 'legacy native readiness has no valid first observation time'],
  ['missing second time', w => { delete w.ready_observed_at_ms }, 'legacy native readiness has no valid second observation time'],
  ['future second time', w => { w.checked_at_ms = 6999 }, 'legacy native readiness observation is in the future'],
]
test.each(readinessMutations)('legacy readiness window rejects %s', (_name, mutate, reason) => {
  const window = { spawn_returned_at_ms: 1000, first_observed_at_ms: 4000, ready_observed_at_ms: 7000, checked_at_ms: 7000 }
  mutate(window)
  expect(() => legacyNativeReadinessWindow(window)).toThrow(reason)
})

test.each(['stable', 'session', 'cwd', 'state', 'first-state', 'path', 'path-published'])(
  'legacy readiness window admits only continuous full observations: %s', mode => {
    const { before } = fixture(), row = structuredClone(before), first = structuredClone(before)
    if (mode === 'session') row.session_id = 'other'
    if (mode === 'cwd') row.cwd = '/other'
    if (mode === 'state') row.state = 'working'
    if (mode === 'first-state') first.state = 'working'
    if (mode === 'path') row.jsonl_path += '.other'
    if (mode === 'path-published') (first as any).jsonl_path = null
    const run = () => legacyNativeReady(row, before.instance_id, before.cwd, first, {
      spawn_returned_at_ms: 1000, first_observed_at_ms: 4000, ready_observed_at_ms: 7000, checked_at_ms: 7000, first_row: first })
    if (['stable', 'path-published'].includes(mode)) expect(run).not.toThrow()
    else expect(run).toThrow(mode === 'session' ? 'native input changed session' : mode === 'cwd'
      ? 'native input has foreign identity/session/cwd' : mode === 'path' ? 'native input changed known transcript' : 'native input agent is not waiting')
  })

test.each(['stable', 'session-ready', 'cwd-ready', 'state-ready', 'path-ready', 'session-send', 'cwd-send', 'state-send', 'path-send',
  'missing-spawn', 'missing-first', 'missing-second', 'short-gap', 'forged-first-only'])(
  'actual legacy readiness records two spaced gets and guards the one send: %s', async mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'legacy-native-window-'))
    const home = join(root, 'home'), work = join(root, 'work'), instance = 'cscb_native'
    mkdirSync(home); mkdirSync(work)
    const row: any = { ...cannedGetResult({ instance_id: instance, agent: 'claude', state: 'waiting', session_id: 'session', cwd: work }), jsonl_path: '/scenario/native.jsonl' }
    const gets: number[] = [], sent: any[] = []
    const raw = makeStubClient({ binaryVersion: '0.17.0', getFn: () => { gets.push(Date.now()); return structuredClone(row) },
      sendKeysFn: params => { sent.push(params); return { instance_id: instance, sent: true } } })
    const clock = spyOn(Date, 'now').mockReturnValue(3999)
    const spawnPath = join(root, 'legacy-native-spawn-returned-at-ms'), beforePath = join(root, 'legacy-native-before.json')
    writeFileSync(spawnPath, '1000')
    try {
      const run = await nativeDriverControl(root, 'legacy')
      const context = { root, home, work, instance, raw, pkg: join(import.meta.dir, '..') }
      await expect(run('ready', context)).rejects.toThrow('legacy native readiness first observation precedes spawn window')
      expect(existsSync(join(root, 'legacy-native-readiness-first.json'))).toBe(false)
      clock.mockReturnValue(4000)
      await expect(run('ready', context)).rejects.toThrow('legacy native readiness observation gap is incomplete')
      const first = JSON.parse(readFileSync(join(root, 'legacy-native-readiness-first.json'), 'utf8'))
      expect(first).toEqual({ row, at: 4000 })
      clock.mockReturnValue(6999)
      await expect(run('ready', context)).rejects.toThrow('legacy native readiness observation gap is incomplete')
      const changeRow = () => {
        if (mode.startsWith('session-')) row.session_id = 'foreign'
        if (mode.startsWith('cwd-')) row.cwd = '/other'
        if (mode.startsWith('state-')) row.state = 'working'
        if (mode.startsWith('path-')) row.jsonl_path += '.changed'
      }
      clock.mockReturnValue(7000)
      if (mode.endsWith('-ready')) {
        changeRow()
        await expect(run('ready', context)).rejects.toThrow()
        expect(existsSync(beforePath)).toBe(false)
      } else {
        await run('ready', context)
        const before = JSON.parse(readFileSync(beforePath, 'utf8'))
        expect(before.fixture_readiness).toEqual({ spawn_returned_at_ms: 1000, first_observed_at_ms: 4000,
          ready_observed_at_ms: 7000, checked_at_ms: 7000, first_row: first.row })
        expect(before.session_id).toBe('session')
        if (mode.endsWith('-send')) changeRow()
        if (mode === 'missing-spawn') rmSync(spawnPath)
        if (mode === 'missing-first') delete before.fixture_readiness.first_observed_at_ms
        if (mode === 'missing-second') delete before.fixture_readiness.ready_observed_at_ms
        if (['short-gap', 'forged-first-only'].includes(mode)) before.fixture_readiness.ready_observed_at_ms = 6999
        if (mode === 'forged-first-only') before.fixture_readiness.first_only = true
        if (['missing-first', 'missing-second', 'short-gap', 'forged-first-only'].includes(mode)) writeFileSync(beforePath, JSON.stringify(before))
        clock.mockReturnValue(7001)
        if (mode === 'stable') {
          await run('send', context)
          expect(JSON.parse(readFileSync(beforePath, 'utf8')).fixture_readiness).toEqual(before.fixture_readiness)
        } else await expect(run('send', context)).rejects.toThrow()
      }
      expect(gets.slice(0, 4)).toEqual([3999, 4000, 6999, 7000])
      expect(sent).toEqual(mode === 'stable' ? [{ instance_id: instance, text: LEGACY_NATIVE_INPUT }] : [])
      expect(existsSync(join(root, 'legacy-native-send-attempted'))).toBe(mode === 'stable')
    } finally { clock.mockRestore(); raw.close(); rmSync(root, { recursive: true, force: true }) }
  })

test('job-1 pre-session timeline cannot authorize legacy input', async () => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-native-job1-'))
  const home = join(root, 'home'), work = join(root, 'work'), instance = 'cscb_native', spawn = 1_796_750_752_000
  mkdirSync(home); mkdirSync(work)
  const row: any = { ...cannedGetResult({ instance_id: instance, agent: 'claude', state: 'waiting', session_id: 'session', cwd: work }), jsonl_path: null }
  writeFileSync(join(root, 'legacy-native-spawn-returned-at-ms'), String(spawn))
  writeFileSync(join(root, 'legacy-native-readiness-first.json'), JSON.stringify({ row, at: spawn + 376 }))
  let sends = 0
  const raw = makeStubClient({ binaryVersion: '0.17.0', getResult: row, sendKeysFn: () => { sends++; throw new Error('unexpected input') } })
  const clock = spyOn(Date, 'now').mockReturnValue(spawn + 442)
  try {
    const run = await nativeDriverControl(root, 'legacy')
    await expect(run('ready', { root, home, work, instance, raw, pkg: join(import.meta.dir, '..') }))
      .rejects.toThrow('legacy native readiness first observation precedes spawn window')
    expect(sends).toBe(0)
    expect(existsSync(join(root, 'legacy-native-before.json'))).toBe(false)
    expect(existsSync(join(root, 'legacy-native-send-attempted'))).toBe(false)
  } finally { clock.mockRestore(); raw.close(); rmSync(root, { recursive: true, force: true }) }
})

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
    primeLegacyReadiness(root, current)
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
  primeLegacyReadiness(root, current)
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
function legacyRendererSeed(source: string) {
  const match = source.match(/^python3 - "\$\{HOME\}\/\.claude\/settings\.json" <<'RENDERER' \|\| fail '[^'\n]+'\n[\s\S]*?^RENDERER$/m)
  if (!match) throw new Error('test-107 lacks the renderer settings seed')
  return match[0]
}
function legacySendFailure(source: string) {
  const match = source.match(/^if ! cscb_run bun "\$\{DRIVER\}" send "\$\{INSTANCE\}" "\$\{REAL_WORK\}"; then\n[\s\S]*?^fi$/m)
  if (!match) throw new Error('test-107 lacks the failure-only pane evidence branch')
  return match[0]
}

test.each(['renderer', 'failure-capture'])(
  'test-107 pins its renderer seed and opaque failed-send capture: %s', kind => {
    const source = readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8')
    if (kind === 'renderer') {
      const seed = legacyRendererSeed(source)
      expect(source.indexOf(seed)).toBeGreaterThan(source.indexOf('\nreal_prepare '))
      expect(source.indexOf(seed) + seed.length).toBeLessThan(source.indexOf('\nad_capture spawn '))
      expect(seed).toContain("settings['tui'] = 'default'")
      expect(readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')).not.toMatch(/\btui\b/)
    } else {
      const branch = legacySendFailure(source)
      expect(branch.match(/cscb_run bun .* send /g)).toHaveLength(1)
      expect(branch.match(/ad read-pane /g)).toHaveLength(1)
      expect(branch).toContain('if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then')
      expect(branch).toContain('ad read-pane --instance-id "${INSTANCE}" --n-lines 80 2>/dev/null')
      expect(branch).toContain('| bun "${SCENARIO_FIXTURES}/../../real-agent/pane-evidence.ts" "${REAL_AGENT_EVIDENCE_DIR}/legacy-native-send-pane.txt"')
      expect(branch).toContain('umask 077')
      expect(branch).toContain(') >/dev/null 2>&1 || true')
      expect(branch.trimEnd()).toEndWith("fail 'legacy native input failed; not retried'\nfi")
      expect(source.match(/legacy-native-send-pane\.txt/g)).toHaveLength(1)
    }
  })

// Renderer/capture runtime controls.

test.each([undefined, 'fullscreen'])('test-107 renderer seed merges prepared settings without dropping keys: %s', previous => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-renderer-seed-'))
  try {
    mkdirSync(join(root, '.claude'))
    const path = join(root, '.claude/settings.json')
    const settings = { permissions: { allow: ['inert tool'], defaultMode: 'dontAsk' }, autoUpdatesChannel: 'stable',
      enableAllProjectMcpServers: true, model: 'inert-model', availableModels: ['inert-model'],
      fallbackModel: [], opaque: { retained: true }, ...(previous ? { tui: previous } : {}) }
    writeFileSync(path, JSON.stringify(settings), { mode: 0o640 })
    const seed = legacyRendererSeed(readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8'))
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', "set -euo pipefail\nfail() { exit 1; }\n" + seed], {
      encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['python3'] }) })
    expect(result.status).toBe(0); expect(result.stdout).toBe(''); expect(result.stderr).toBe('')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ ...settings, tui: 'default' })
    expect(statSync(path).mode & 0o777).toBe(0o600)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([
  { send: 0, evidence: true, ad: 0, sink: 0 },
  { send: 7, evidence: true, ad: 0, sink: 0 },
  { send: 7, evidence: false, ad: 0, sink: 0 },
  { send: 7, evidence: true, ad: 8, sink: 0 },
  { send: 7, evidence: true, ad: 0, sink: 9 },
])('test-107 failure-only evidence never retries or replaces the original outcome: %j', scenario => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-pane-branch-'))
  try {
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'inert-pane-canary'), callsPath = join(root, 'calls')
    const branch = legacySendFailure(readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8'))
    // Inert boundaries only. The stand-in sink discards synthetic bytes; the
    // next control exercises the actual envelope sanitizer and private file retention.
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail
DRIVER=/fixture/legacy-native-input.ts
INSTANCE=legacy-inert
REAL_WORK=/fixture/work
cscb_run() { printf 'send\n' >> "$CALLS"; return "$SEND_STATUS"; }
ad() {
  printf 'capture:%s\n' "$*" >> "$CALLS"
  printf '%s\n' "$PANE_CANARY"
  printf '%s\n' "$PANE_CANARY" >&2
  return "$AD_STATUS"
}
bun() { printf 'sink:%s:%s\n' "$1" "$2" >> "$CALLS"; cat >/dev/null; return "$SINK_STATUS"; }
fail() { printf 'fail:%s\n' "$1" >> "$CALLS"; printf '%s\n' "$1" >&2; exit 1; }
${branch}
`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['cat'], extras: {
      CALLS: callsPath, SEND_STATUS: String(scenario.send), AD_STATUS: String(scenario.ad), SINK_STATUS: String(scenario.sink),
      PANE_CANARY: secret, SCENARIO_FIXTURES: join(root, 'fixtures'),
      ...(scenario.evidence ? { REAL_AGENT_EVIDENCE_DIR: join(root, 'evidence') } : {}),
    } }) })
    assertNoLeak({ result, calls: writtenFile(callsPath) })
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
    expect(result.status).toBe(scenario.send === 0 ? 0 : 1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(scenario.send === 0 ? '' : 'legacy native input failed; not retried\n')
    const calls = readFileSync(callsPath, 'utf8').trim().split('\n')
    expect(calls[0]).toBe('send')
    expect(calls.filter(line => line === 'send')).toHaveLength(1)
    if (scenario.send !== 0) expect(calls.at(-1)).toBe('fail:legacy native input failed; not retried')
    const captures = calls.filter(line => line.startsWith('capture:')), sinks = calls.filter(line => line.startsWith('sink:'))
    expect(captures).toEqual(scenario.send !== 0 && scenario.evidence ? ['capture:read-pane --instance-id legacy-inert --n-lines 80'] : [])
    expect(sinks).toEqual(scenario.send !== 0 && scenario.evidence
      ? ['sink:' + join(root, 'fixtures') + '/../../real-agent/pane-evidence.ts:' + join(root, 'evidence/legacy-native-send-pane.txt')] : [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function assertNoCredentialFragment(text: string, secrets: readonly string[]) {
  const compact = text.replace(/[\s\p{White_Space}]/gu, '')
  const leaked = secrets.some(secret => {
    const value = secret.replace(/[\s\p{White_Space}]/gu, '')
    for (let i = 0; i + 8 <= value.length; i++) if (compact.includes(value.slice(i, i + 8))) return true
    return false
  })
  // Report only a boolean on failure, never secret text or a fragment.
  expect(leaked).toBe(false)
}

test.each(['split-rows', 'short-wrapped-rows', 'capture-start', 'capture-end', 'wrapped-slack', 'unicode-whitespace', 'invalid-json', 'missing-pane', 'non-string-pane', 'clean', 'clean-with-env'])(
  'pane retention withholds unsafe AD envelopes and masks safe text: %s', async mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'legacy-pane-envelope-'))
    try {
      const path = join(root, 'legacy-native-send-pane.txt')
      const secret = fakeToken('', 'environment-key'), prefixed = fakeToken(BOT_TOKEN_PREFIX, 'wrapped-known'), unknown = fakeToken(BOT_TOKEN_PREFIX, 'mask-unknown')
      const cut = Math.floor(secret.length / 2), tokenCut = Math.floor(prefixed.length / 2)
      let pane = mode === 'clean-with-env' ? 'clean fixture\n' : 'clean fixture\n' + unknown + '\n'
      if (mode === 'split-rows') pane = secret.slice(0, cut) + '\n  ' + secret.slice(cut)
      if (mode === 'short-wrapped-rows') pane = secret.match(/.{1,4}/g)!.join('\n')
      if (mode === 'capture-start') pane = secret.slice(cut) + '\ncontinuation fixture'
      if (mode === 'capture-end') pane = 'fixture tail\n' + secret.slice(-12)
      if (mode === 'wrapped-slack') pane = prefixed.slice(0, tokenCut) + '\n' + prefixed.slice(tokenCut)
      if (mode === 'unicode-whitespace') pane = secret.slice(0, cut) + '\u0085\t\u00a0' + secret.slice(cut)
      const envelope = mode === 'invalid-json' ? '{not JSON' : mode === 'missing-pane' ? JSON.stringify({ message: secret.slice(-12) })
        : mode === 'non-string-pane' ? JSON.stringify({ pane: [pane] }) : JSON.stringify({ instance_id: 'legacy-inert', pane })
      await retainPaneEvidence(path, envelope, mode === 'clean' ? {} : { CI_TEST_API_KEY: secret, SLACK_BOT_TOKEN: prefixed })
      const text = readFileSync(path, 'utf8')
      assertNoCredentialFragment(text, [secret, prefixed, unknown])
      assertNoLeak({ file: writtenFile(path) })
      expect(text).toBe(mode === 'clean' ? 'clean fixture\n[redacted]\n' : mode === 'clean-with-env' ? 'clean fixture\n' : '[omit]\n')
      expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each(['KEY', 'TOKEN', 'SECRET', 'PASSWORD', 'AUTH', 'CREDENTIAL'])(
  'pane retention checks every credential-name class: %s', async name => {
    const root = mkdtempSync(join(process.env.HOME!, 'legacy-pane-secret-class-'))
    try {
      const path = join(root, 'pane.txt'), secret = fakeToken('', 'credential-class')
      await retainPaneEvidence(path, JSON.stringify({ pane: 'fixture ' + secret.slice(-12) }), { ['ci_test_' + name.toLowerCase()]: secret })
      const text = readFileSync(path, 'utf8')
      assertNoCredentialFragment(text, [secret]); assertNoLeak({ file: writtenFile(path) })
      expect(text).toBe('[omit]\n')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test('pane retention withholds masking-marker collisions with a credential fragment', async () => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-pane-marker-'))
  try {
    const path = join(root, 'pane.txt'), secret = fakeToken('', 'credential header withheld')
    await retainPaneEvidence(path, JSON.stringify({ pane: 'Authorization: inert fixture' }), { CI_TEST_SECRET: secret })
    const text = readFileSync(path, 'utf8')
    assertNoCredentialFragment(text, [secret]); assertNoLeak({ file: writtenFile(path) })
    expect(text).toBe('[omit]\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['existing', 'symlink'])('pane retention refuses %s destinations without changing existing bytes', async mode => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-pane-exclusive-'))
  try {
    const path = join(root, 'pane.txt'), target = join(root, 'target')
    writeFileSync(target, 'unchanged fixture')
    if (mode === 'symlink') symlinkSync(target, path)
    else writeFileSync(path, 'unchanged output')
    await expect(retainPaneEvidence(path, JSON.stringify({ pane: 'safe fixture' }), {})).rejects.toThrow()
    expect(readFileSync(target, 'utf8')).toBe('unchanged fixture')
    expect(readFileSync(path, 'utf8')).toBe(mode === 'symlink' ? 'unchanged fixture' : 'unchanged output')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test-107 stamps milliseconds immediately after spawn returns, before readiness polling', () => {
  const root = mkdtempSync(join(process.env.HOME!, 'legacy-spawn-stamp-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'real-agent/test-107-fmk-real-legacy-input.sh'), 'utf8')
    const stamp = source.split('\n').filter(line => line.includes('legacy-native-spawn-returned-at-ms'))
    expect(stamp).toHaveLength(1)
    const spawn = source.match(/^ad_capture spawn [\s\S]*?^    --label .*\n/m)![0]
    expect(source.slice(source.indexOf(spawn) + spawn.length).startsWith(stamp[0]! + '\n')).toBe(true)
    expect(source.indexOf(stamp[0]!)).toBeLessThan(source.indexOf('wait_until 180'))
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -euo pipefail
SCENARIO_ROOT="$HOME"
date() { [[ "$#" == 1 && "$1" == '+%s%3N' ]]; printf '%s\n' 1796750752442; }
${stamp[0]}
`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: [] }) })
    expect(result.status).toBe(0); expect(result.stderr).toBe('')
    expect(readFileSync(join(root, 'legacy-native-spawn-returned-at-ms'), 'utf8')).toBe('1796750752442\n')
  } finally { rmSync(root, { recursive: true, force: true }) }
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
