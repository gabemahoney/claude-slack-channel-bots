/** Synthetic controls of the actual native oracles; no native/model/AD runs. */
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { beforeAll, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { makeQueue, readQueue, seedQueue, slackInput } from './test-helpers/delivery-queue.ts'
import { cannedBusyResult, cannedDeliveryLookup, cannedGetResult, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
const parseDeliveryTranscriptRecord = (_agent: 'claude', value: unknown) => CLAUDE_PROFILE.deliveryTranscript.parseRecord(value)
import { buildMessageAbandonedNotice } from '../src/delivery-notices.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { claudeWakePrefix, claudeWakeSuffix, type TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { coveredCustodyProof, coveredAbandonmentProof, pendingToolProof, seedBindingProof, custodyHash,
  nativeCustodyTakes, noLegacyHeadReceipt, custodyQuiet, compactedSuccessorProof, abandonmentSurfaceProof, CUSTODY_TOOL, CustodyEvidenceError } from './real-agent/covered-custody-proof.ts'
import { gatePaths, holdGate, releaseGate, CUSTODY_GATE_TIMEOUT_MS, CUSTODY_GATE_RELEASE_WINDOW_MS } from './real-agent/custody-gate.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { nativeDriverControl } from './real-agent/native-driver-control.ts'
import { assertCustodyPrepare } from './real-agent/custody-prepare-control.ts'
import { AI_CRITERIA, GATE_SLUGS, HEAVY_SCRIPTS, discoverGateScripts, matrixPlan, selectedClaudePlan } from '../scripts/real-agent-matrix.ts'

const nonce = '11111111-2222-4333-8444-555555555555', launch = 'native-launch'
let held: any, issued: any, completed: any, abandoned: any
let restartFixture: any
const head = (f: any, final = false) => coveredCustodyProof(f.journal, f.calls, f.row, f.lookup, f.row.instance_id, f.seq, final, launch, f.barrier)
function nativeEntry(row: any, value: any, at: number, offset = at): TranscriptEntry {
  return { path: row.jsonl_path, at, offset, value: { sessionId: row.session_id, ...value },
    ...parseDeliveryTranscriptRecord('claude', value) }
}

/** Job-3 shape: ToolSearch is flushed, while the entered custody call is not. */
function unflushedBarrier() {
  const row = { ...cannedGetResult({ instance_id: 'cscb_native', agent: 'claude', state: 'working', busy_send: 'covered', session_id: 'session' }),
    cwd: '/scenario/work', jsonl_path: '/scenario/native.jsonl', started_at: new Date(990).toISOString() }
  return { before: { row: structuredClone(row), at: 999 }, after: { row: structuredClone(row), at: 1002 }, lookupAt: 1001,
    gate: 'seed' as const, nonce, entered: { gate: 'seed', nonce, at: 998 }, released: false, ended: false,
    entries: [nativeEntry(row, { type: 'assistant', uuid: 'search', message: { role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'search-id', name: 'ToolSearch', input: { query: 'select:' + CUSTODY_TOOL } }] } }, 996),
    nativeEntry(row, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'search-id',
      content: [{ type: 'tool_reference', tool_name: CUSTODY_TOOL }] }] } }, 997)] }
}

test('unflushed custody tool uses the exclusive gate entry after ToolSearch', () => {
  const b = unflushedBarrier()
  expect(pendingToolProof(b, b.after.row.instance_id)).toEqual({
    tool_id: null, tool_uuid: null, session_id: b.after.row.session_id, evidence: 'gate-entry',
  })
})

/** Test-105 steer_turn shape: seed completed, PostToolBatch intake, head unflushed. */
function unflushedHeadBarrier() {
  const b = unflushedBarrier(), row = b.after.row
  return { ...b, gate: 'head' as const, entered: { ...b.entered, gate: 'head' }, released_other: { seed: true },
    entries: [
      nativeEntry(row, { type: 'assistant', uuid: 'seed-use', message: { role: 'assistant', stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'seed-id', name: CUSTODY_TOOL, input: { gate: 'seed', nonce } }] } }, 992),
      nativeEntry(row, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'seed-id',
        content: [{ type: 'text', text: 'The requested gate was released. Acknowledge and end your turn.' }] }] } }, 994),
      nativeEntry(row, { type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PostToolBatch',
        hookName: 'PostToolBatch', toolUseID: 'seed-id', content: ['inert head intake'] } }, 995),
    ] }
}

test.each([['blocks', undefined], ['blocks', false], ['string', undefined], ['string', false]])(
  'unflushed head gate accepts the completed released seed before PostToolBatch intake: %s is_error=%s', (shape, isError) => {
  const b = unflushedHeadBarrier()
  const result = b.entries[1]!.value.message.content[0]
  if (shape === 'string') result.content = result.content[0].text
  if (isError !== undefined) result.is_error = isError
  expect(pendingToolProof(b, b.after.row.instance_id)).toEqual({
    tool_id: null, tool_uuid: null, session_id: b.after.row.session_id, evidence: 'gate-entry',
  })
})

const headEntryMutations: [string, (b: any) => void, string][] = [
  ['seed background acknowledgement', b => {
    b.entries[1].value.message.content[0].content = 'MCP tool "custody_gate/hold" was moved to the background as task inert.'
  }, 'native gate entry conflicts with a custody tool call'],
  ['seed cancelled error result', b => {
    Object.assign(b.entries[1].value.message.content[0], { content: 'native gate cancelled', is_error: true })
  }, 'native gate entry conflicts with a custody tool call'],
  ['seed success text marked error', b => { b.entries[1].value.message.content[0].is_error = true }, 'native gate entry conflicts with a custody tool call'],
  ['seed cancelled without error flag', b => { b.entries[1].value.message.content[0].content = 'native gate cancelled' }, 'native gate entry conflicts with a custody tool call'],
  ['seed arbitrary result text', b => { b.entries[1].value.message.content[0].content = 'inert unrelated response' }, 'native gate entry conflicts with a custody tool call'],
  ['seed result with extra content', b => { b.entries[1].value.message.content[0].content.push({ type: 'text', text: 'extra' }) }, 'native gate entry conflicts with a custody tool call'],
  ['cross-tool duplicate seed id', b => {
    b.entries.push(nativeEntry(b.after.row, { type: 'assistant', uuid: 'search-duplicate', message: { role: 'assistant',
      content: [{ type: 'tool_use', id: 'seed-id', name: 'ToolSearch', input: { query: 'inert' } }] } }, 993))
  }, 'native gate entry conflicts with a custody tool call'],
  ['seed result after entry', b => { b.entries[1].at = b.entered.at + 1 }, 'native gate entry conflicts with a custody tool call'],
  ['seed result at entry', b => { b.entries[1].at = b.entered.at }, 'native gate entry conflicts with a custody tool call'],
  ['untimed seed result', b => { b.entries[1].at = NaN }, 'native gate entry conflicts with a custody tool call'],
  ['seed not released', b => { b.released_other.seed = false }, 'native gate entry conflicts with a custody tool call'],
  ['missing release observation', b => { delete b.released_other }, 'native gate entry conflicts with a custody tool call'],
  ['seed without result', b => { b.entries.splice(1, 1) }, 'native gate entry conflicts with a custody tool call'],
  ['duplicate seed result', b => { b.entries.push(structuredClone(b.entries[1])) }, 'native gate entry conflicts with a custody tool call'],
  ['foreign seed result', b => { b.entries[1].value.sessionId = 'foreign' }, 'native gate entry conflicts with a custody tool call'],
  ['foreign-path seed result', b => { b.entries[1].path = '/other' }, 'native gate entry conflicts with a custody tool call'],
  ['unbound seed result', b => { b.entries[1].value.message.content[0].tool_use_id = 'other-id' }, 'native gate entry conflicts with a custody tool call'],
  ['missing seed id', b => { delete b.entries[0].value.message.content[0].id }, 'native gate entry conflicts with a custody tool call'],
  ['invalid seed gate', b => { b.entries[0].value.message.content[0].input.gate = 'invalid' }, 'native gate entry conflicts with a custody tool call'],
  ['duplicate seed call id', b => { b.entries.push(structuredClone(b.entries[0])) }, 'native gate entry conflicts with a custody tool call'],
  ['foreign-nonce call', b => {
    const entry = structuredClone(b.entries[0]); entry.value.message.content[0].input.nonce = 'foreign'
    entry.value.message.content[0].id = 'foreign-id'; b.entries.push(entry)
  }, 'native gate entry conflicts with a custody tool call'],
  ['pending other-gate call', b => {
    const entry = structuredClone(b.entries[0]); entry.value.message.content[0].id = 'pending-id'; b.entries.push(entry)
  }, 'native gate entry conflicts with a custody tool call'],
  ['second head call', b => {
    const entry = structuredClone(b.entries[0]); entry.value.message.content[0].input.gate = 'head'
    entry.value.message.content[0].id = 'head-id'; b.entries.push(entry, structuredClone(entry))
  }, 'native gate tool call missing or duplicated'],
  ['head-gate call with result', b => { b.entries[0].value.message.content[0].input.gate = 'head' }, 'native gate already has a tool result'],
  ['seed call for barrier own gate', b => { b.gate = b.entered.gate = 'seed' }, 'native gate already has a tool result'],
  ['unrelated custody outcome result', b => {
    const entry = structuredClone(b.entries[1]); entry.value.message.content[0].tool_use_id = 'unflushed-head-id'; b.entries.push(entry)
  }, 'native gate entry has a custody tool result'],
]
test.each(headEntryMutations)('unflushed head gate rejects %s', (_name, mutate, reason) => {
  const b = unflushedHeadBarrier(); mutate(b)
  expect(() => pendingToolProof(b, b.after.row.instance_id)).toThrow(reason)
})

test('seed gate fallback is unchanged by observed other-gate release flags', () => {
  const b = { ...unflushedBarrier(), released_other: { head: true } }
  expect(pendingToolProof(b, b.after.row.instance_id)).toEqual({
    tool_id: null, tool_uuid: null, session_id: b.after.row.session_id, evidence: 'gate-entry',
  })
  b.entries.push(...unflushedHeadBarrier().entries.slice(0, 2))
  expect(() => pendingToolProof(b, b.after.row.instance_id)).toThrow('native gate already has a tool result')
})

test('seed gate fallback rejects a completed released head call for the original reason', () => {
  const b = unflushedHeadBarrier()
  const seedBarrier = { ...b, gate: 'seed' as const, entered: { ...b.entered, gate: 'seed' }, released_other: { head: true } }
  seedBarrier.entries[0]!.value.message.content[0].input.gate = 'head'
  expect(() => pendingToolProof(seedBarrier, seedBarrier.after.row.instance_id)).toThrow('native gate entry conflicts with a custody tool call')
})

const entryMutations: [string, (b: any) => void, string][] = [
  ['missing entry', b => { delete b.entered }, 'native gate is absent, foreign or no longer pending'],
  ['foreign entry nonce', b => { b.entered.nonce = 'foreign' }, 'native gate is absent, foreign or no longer pending'],
  ['foreign entry gate', b => { b.entered.gate = 'head' }, 'native gate is absent, foreign or no longer pending'],
  ['late entry', b => { b.entered.at = 1000 }, 'native gate is absent, foreign or no longer pending'],
  ['untimed entry', b => { b.entered.at = NaN }, 'native gate is absent, foreign or no longer pending'],
  ['released', b => { b.released = true }, 'native gate is absent, foreign or no longer pending'],
  ['ended', b => { b.ended = true }, 'native gate is absent, foreign or no longer pending'],
  ['waiting row', b => { b.after.row.state = 'waiting' }, 'barrier lacks own authoritative working row'],
  ['changed session', b => { b.after.row.session_id = 'foreign' }, 'barrier changed native conversation'],
  ['changed path', b => { b.after.row.jsonl_path = '/other' }, 'barrier changed native conversation'],
  ['changed cwd', b => { b.after.row.cwd = '/other' }, 'barrier changed native conversation'],
  ['uncovered row', b => { b.after.row.busy_send = 'not_covered' }, 'barrier lacks own authoritative working row'],
  ['unbracketed lookup', b => { b.lookupAt = 1003 }, 'barrier observations do not bracket lookup'],
]
test.each(entryMutations)('gate entry still rejects %s', (_name, mutate, reason) => {
  const b = unflushedBarrier(); mutate(b)
  expect(() => pendingToolProof(b, b.before.row.instance_id)).toThrow(reason)
})

test.each(['end_turn', 'stop_sequence', 'untimed-end', 'api-error', 'synthetic', 'synthetic-model', 'untimed-error',
  'custody-result', 'custody-result-blocks', 'custody-error', 'background-result', 'mismatched-nonce', 'mismatched-gate', 'duplicate-use'])(
  'gate entry rejects conflicting or completed native evidence: %s', mode => {
    const b = unflushedBarrier(), row = b.after.row
    let value: any = { type: 'assistant', uuid: 'completion', message: { role: 'assistant', content: [] } }
    let reason = 'native gate entry turn already ended'
    if (['end_turn', 'stop_sequence', 'untimed-end'].includes(mode)) value.message.stop_reason = mode === 'untimed-end' ? 'end_turn' : mode
    else if (['api-error', 'untimed-error', 'synthetic', 'synthetic-model'].includes(mode)) {
      if (mode === 'synthetic') value.isSynthetic = true
      else if (mode === 'synthetic-model') value.message.model = '<synthetic>'
      else value.isApiErrorMessage = true
      reason = 'native gate entry has an API-error or synthetic assistant'
    } else if (['mismatched-nonce', 'mismatched-gate', 'duplicate-use'].includes(mode)) {
      value.message.content = [{ type: 'tool_use', id: 'custody-id', name: CUSTODY_TOOL,
        input: { gate: mode === 'mismatched-gate' ? 'head' : b.gate, nonce: mode === 'mismatched-nonce' ? 'foreign' : nonce } }]
      reason = mode === 'duplicate-use' ? 'native gate tool call missing or duplicated' : 'native gate entry conflicts with a custody tool call'
    } else {
      const text = mode === 'custody-error' ? 'native gate cancelled' : mode === 'background-result'
        ? 'MCP tool "custody_gate/hold" was moved to the background as task inert.'
        : 'The requested gate was released. Acknowledge and end your turn.'
      value = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'unflushed-id',
        content: mode === 'custody-result-blocks' ? [{ type: 'text', text }] : text }] } }
      reason = 'native gate entry has a custody tool result'
    }
    const at = mode.startsWith('untimed-') ? NaN : mode.includes('use') || mode.startsWith('mismatched-') ? 997 : b.entered.at
    b.entries.push(nativeEntry(row, value, at))
    if (mode === 'duplicate-use') b.entries.push(nativeEntry(row, { ...value, uuid: 'duplicate' }, at))
    expect(() => pendingToolProof(b, row.instance_id)).toThrow(reason)
  })

test.each(['older-end', 'older-error', 'ordinary-result', 'foreign-session', 'foreign-path', 'sidechain'])(
  'gate entry scopes native completion evidence: %s', mode => {
    const b = unflushedBarrier(), row = b.after.row
    const value: any = mode === 'ordinary-result'
      ? { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'search-id', content: 'unrelated result' }] } }
      : { type: 'assistant', isApiErrorMessage: mode === 'older-error', message: { stop_reason: 'end_turn', content: [] } }
    const entry = nativeEntry(row, value, mode.startsWith('older-') ? b.entered.at - 1 : b.entered.at)
    if (mode === 'foreign-session') entry.value.sessionId = 'foreign'
    if (mode === 'foreign-path') entry.path = '/other'
    if (mode === 'sidechain') entry.value.isSidechain = true
    b.entries.push(entry)
    if (mode === 'sidechain') expect(() => pendingToolProof(b, row.instance_id)).toThrow('native gate entry has a sidechain conversation')
    else expect(pendingToolProof(b, row.instance_id)).toEqual({ tool_id: null, tool_uuid: null, session_id: row.session_id, evidence: 'gate-entry' })
  })

test.each(['row-path', 'row-sidechain', 'sidechain-record'])(
  'gate entry rejects a sidechain conversation: %s', mode => {
    const b = unflushedBarrier()
    if (mode === 'row-path') for (const observation of [b.before, b.after]) observation.row.jsonl_path = '/scenario/subagents/native.jsonl'
    if (mode === 'row-sidechain') Object.assign(b.after.row, { isSidechain: true })
    if (mode === 'sidechain-record') b.entries[0]!.value.isSidechain = true
    expect(() => pendingToolProof(b, b.after.row.instance_id)).toThrow('native gate entry has a sidechain conversation')
  })

test.each(['session', 'path', 'sidechain', 'subagent', 'same-gate', 'same-nonce', 'unrelated'])(
  'job-3 gate entry checks competing foreign custody evidence: %s', mode => {
    const b = unflushedBarrier(), row = b.after.row
    const entry = nativeEntry(row, { type: 'assistant', message: { role: 'assistant',
      content: [{ type: 'tool_use', id: 'competing', name: CUSTODY_TOOL, input: {
        gate: ['same-nonce', 'unrelated'].includes(mode) ? 'head' : b.gate,
        nonce: ['same-gate', 'unrelated'].includes(mode) ? 'foreign' : nonce } }] } }, 997)
    if (mode === 'path') entry.path = '/other'
    else if (mode === 'sidechain') entry.value.isSidechain = true
    else if (mode === 'subagent') entry.path = '/scenario/subagents/native.jsonl'
    else entry.value.sessionId = 'foreign'
    b.entries.push(entry)
    if (mode === 'unrelated') expect(pendingToolProof(b, row.instance_id).evidence).toBe('gate-entry')
    else expect(() => pendingToolProof(b, row.instance_id)).toThrow(mode === 'sidechain'
      ? 'native gate entry has a sidechain conversation' : 'native gate entry has a foreign custody call')
  })

test.each(['Task', 'Agent'].flatMap(tool => ['in-bracket', 'untimed', 'before-seed', 'after-entry', 'unknown-start', 'launch-start'].map(mode => [tool, mode])))(
  'gate entry checks %s delegation %s', (tool, mode) => {
    const b = unflushedBarrier(), row = b.after.row
    // Row start is the available conservative seed/covered-row boundary.
    const at = mode === 'untimed' ? NaN : mode === 'before-seed' ? 989 : mode === 'after-entry' ? 999 : 995
    if (mode === 'unknown-start') { delete (row as any).started_at; delete (b.before.row as any).started_at }
    if (mode === 'launch-start') for (const observation of [b.before, b.after]) Object.assign(observation.row, { launch_started_at: new Date(996).toISOString() })
    b.entries.push(nativeEntry(row, { type: 'assistant', message: { role: 'assistant',
      content: [{ type: 'tool_use', id: 'delegate', name: tool, input: {} }] } }, at))
    if (['before-seed', 'after-entry', 'launch-start'].includes(mode)) expect(pendingToolProof(b, row.instance_id).evidence).toBe('gate-entry')
    else expect(() => pendingToolProof(b, row.instance_id)).toThrow('native gate entry has main-session delegation')
  })

test('own transcript custody identity still proves its call beside a foreign call', () => {
  const b = structuredClone(held.barrier), foreign = structuredClone(b.entries[0])
  foreign.value.sessionId = 'foreign'; b.entries.push(foreign)
  expect(pendingToolProof(b, held.row.instance_id).evidence).toBe('transcript')
})

test('flushed custody call retains its timed transcript identity', () => {
  const b = structuredClone(held.barrier)
  expect(pendingToolProof(b, held.row.instance_id)).toEqual({
    tool_id: 'tool-id', tool_uuid: 'tool-uuid', session_id: held.row.session_id, evidence: 'transcript',
  })
})

test.each(['fresh', 'other-released', 'known-path', 'foreign-before-send', 'foreign-after-send', 'missing-transcript', 'changed-known-path',
  'foreign-cwd', 'lost-coverage', 'missing-tool', 'uncertain-send', 'missing-gate', 'bad-gate', 'current-none', 'current-idle', 'current-needs', 'unavailable', 'unconfirmed', 'not-pane', 'stale-display', 'bad-display-time', 'invalid-display', 'bad-gate-time', 'abandon-unconfirmed'])(
  'actual custody driver seed-ready/seed/before flow: %s', async mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'custody-native-flow-'))
    const home = join(root, 'home'), work = join(root, 'work'), directory = join(root, 'custody'), projects = join(home, '.claude/projects/work')
    mkdirSync(projects, { recursive: true }); mkdirSync(work); mkdirSync(directory)
    const path = join(projects, 'session.jsonl'), instance = 'cscb_native'
    const pair = { caller_uuid: nonce, delivery_request_id: 'seed-control' }
    writeFileSync(join(directory, 'setup.json'), JSON.stringify({ pair, nonce, mode: ['current-none', 'current-idle', 'current-needs', 'unavailable', 'unconfirmed', 'not-pane', 'stale-display', 'bad-display-time', 'invalid-display', 'bad-gate-time'].includes(mode) ? 'current' : 'abandon', seed: 'inert seed' }))
    // A fresh native row can have null here despite the legacy client type.
    let current: any = { ...cannedGetResult({ instance_id: instance, agent: 'claude', state: 'waiting', busy_send: 'covered', session_id: 'session', cwd: work }),
      jsonl_path: ['known-path', 'changed-known-path'].includes(mode) ? path : null }
    let sends = 0
    const result = cannedBusyResult({ instance_id: instance, session_id: 'session', caller_uuid: pair.caller_uuid,
      request_id: pair.delivery_request_id, class: 'delivered_confirmed', final: true, launch_token: launch })
    const client = makeStubClient({ getFn: () => structuredClone(current), getDeliveryResult: cannedDeliveryLookup(result),
      sendKeysFn: params => {
        sends++
        expect(params).toEqual({ instance_id: instance, text: 'inert seed', send_mode: 'wait_turn', confirmed_delivery: true, ...pair })
        const at = Date.now()
        const value = { type: 'assistant', uuid: 'tool-uuid', timestamp: at, sessionId: 'session', message: { role: 'assistant', stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'tool-id', name: CUSTODY_TOOL, input: { gate: 'seed', nonce } }] } }
        writeFileSync(path, mode === 'missing-tool' ? '' : JSON.stringify(value) + '\n')
        if (mode !== 'missing-gate') writeFileSync(gatePaths(directory, 'seed').entered,
          mode === 'bad-gate' ? '{' : JSON.stringify({ gate: 'seed', nonce, at: mode === 'bad-gate-time' ? String(at) : at }))
        if (mode === 'other-released') {
          writeFileSync(gatePaths(directory, 'head').entered, JSON.stringify({ gate: 'head', nonce, at }))
          releaseGate(directory, 'head', nonce, at)
        }
        current = { ...current, state: 'working', jsonl_path: mode === 'missing-transcript' ? null : mode === 'changed-known-path' ? path + '.other' : path,
          session_id: mode === 'foreign-after-send' ? 'foreign' : 'session' }
        current.idle_screen_availability = ['unavailable', 'abandon-unconfirmed'].includes(mode) ? 'unavailable' : 'available'
        current.confirmations = { displayed_state: { status: ['unconfirmed', 'abandon-unconfirmed'].includes(mode) ? 'pending' : 'confirmed',
          source: mode === 'not-pane' ? 'hook' : 'pane', checked_at: mode === 'bad-display-time' ? 'invalid' : new Date(at - (mode === 'stale-display' ? 1 : 0)).toISOString() } }
        if (mode === 'current-idle') current.displayed_state = 'idle_screen'
        else if (mode === 'current-needs') current.displayed_state = 'needs_intelligence'
        else if (mode === 'invalid-display') current.displayed_state = 'working'
        else delete current.displayed_state
        if (mode === 'uncertain-send') throw new Error('inert uncertain send')
        return result
      } })
    try {
      const run = await nativeDriverControl(root, 'custody')
      const context = { root, home, work, directory, instance, client, pkg: join(import.meta.dir, '..') }
      await run('seed-ready', context)
      expect(existsSync(path)).toBe(false)
      expect(sends).toBe(0)
      if (mode === 'foreign-before-send') current.session_id = 'foreign'
      if (mode === 'foreign-cwd') current.cwd = join(root, 'foreign')
      if (mode === 'lost-coverage') current.busy_send = 'not_covered'
      if (['foreign-before-send', 'foreign-cwd', 'lost-coverage'].includes(mode)) {
        await expectRejectionToThrow(run('seed', context))
        expect(sends).toBe(0)
        expect(existsSync(join(directory, 'seed-attempt.json'))).toBe(false)
        return
      }
      if (mode === 'uncertain-send') await expectRejectionToThrow(run('seed', context), 'inert uncertain send')
      else await run('seed', context)
      expect(sends).toBe(1)
      expect(JSON.parse(readFileSync(join(directory, 'seed-attempt.json'), 'utf8'))).toMatchObject(pair)
      if (['fresh', 'other-released', 'known-path', 'missing-tool', 'current-none', 'current-idle', 'current-needs', 'abandon-unconfirmed'].includes(mode)) {
        await run('before', context)
        const result = JSON.parse(readFileSync(join(directory, 'before.json'), 'utf8'))
        expect(result).toMatchObject({ launch, row: { session_id: 'session', jsonl_path: path } })
        expect(result.barrier.released_other).toEqual({ head: mode === 'other-released' })
        expect(pendingToolProof(result.barrier, instance)).toMatchObject({ tool_id: mode === 'missing-tool' ? null : 'tool-id',
          evidence: mode === 'missing-tool' ? 'gate-entry' : 'transcript' })
        if (mode.startsWith('current-')) expect(result.display).toEqual({
          value: mode === 'current-idle' ? 'idle_screen' : mode === 'current-needs' ? 'needs_intelligence' : 'none',
          checked_at: current.confirmations.displayed_state.checked_at,
        })
        else expect(result.display).toBeUndefined()
      } else if (mode !== 'uncertain-send') {
        const reason = ['foreign-after-send', 'missing-transcript', 'changed-known-path'].includes(mode)
          ? 'row: setup, transport or observation incomplete' : ['missing-gate', 'bad-gate'].includes(mode)
          ? 'native gate entry record unreadable' : mode === 'unavailable' ? 'seed row lacks idle_screen availability'
          : mode === 'bad-gate-time' ? 'native gate is absent, foreign or no longer pending'
          : ['unconfirmed', 'not-pane', 'stale-display', 'bad-display-time'].includes(mode) ? 'seed display observation not confirmed from the pane'
          : mode === 'invalid-display' ? 'seed display observation has invalid value' : 'native gate tool call missing or duplicated'
        let failure
        try { await run('before', context) } catch (error) { failure = run.failure(error) }
        expect(failure).toEqual({ lines: ['FAIL: native custody phase lacks its required evidence: ' + reason], exitCode: 1 })
        expect(existsSync(join(directory, 'before.json'))).toBe(false)
      }
      current = { ...current, state: 'waiting', session_id: 'session', jsonl_path: path }
      let repeated
      try { await run('seed', context) } catch (error) { repeated = run.failure(error) }
      expect(repeated).toEqual({ lines: ['FAIL: native custody phase lacks its required evidence: gate-files: setup, transport or observation incomplete'], exitCode: 1 })
      expect(sends).toBe(1)
    } finally { client.close(); rmSync(root, { recursive: true, force: true }) }
  })

test.each(['original', 'changed-value', 'extra-value', 'both-modes', 'after-prepare'])(
  'actual custody_prepare display writer: %s', mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'custody-prepare-control-'))
    let source = readFileSync(join(import.meta.dir, 'real-agent/covered-custody.sh'), 'utf8')
    const writer = '        write_ad_settings --state idle_screen_timeout_seconds=2 --state needs_intelligence_timeout_seconds=30\n'
    if (mode === 'changed-value') source = source.replace('idle_screen_timeout_seconds=2', 'idle_screen_timeout_seconds=3')
    if (mode === 'extra-value') source = source.replace(writer, writer.trimEnd() + ' --state another_timeout_seconds=1\n')
    if (mode === 'both-modes') source = source.replace('[[ "$1" == current ]]', '[[ "$1" == current || "$1" == abandon ]]')
    if (mode === 'after-prepare') source = source.replace(writer, '').replace('    real_persona ',
      '    if [[ "$1" == current ]]; then\n' + writer + '    fi\n    real_persona ')
    try {
      if (mode === 'original') expect(() => assertCustodyPrepare(source, root)).not.toThrow()
      else expect(() => assertCustodyPrepare(source, root)).toThrow('custody display settings changed scope, values or preparation order')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

beforeAll(async () => {
  const h = await makeBusyHarness()
  try {
    let params: any
    h.script.sendKeysFn = input => { params = input; return cannedBusyResult({ instance_id: h.row.instance_id,
      session_id: h.row.session_id, caller_uuid: input.caller_uuid!, request_id: input.delivery_request_id! }) }
    await h.step()
    const words = ['send-keys', ...Object.entries(params).flatMap(([k, v]) => v === undefined ? [] :
      ['--' + k.replaceAll('_', '-') + (v === true ? '=true' : ''), ...(v === true ? [] : [String(v)])])]
    const row = { ...h.row, state: 'working', displayed_state: 'idle_screen', cwd: '/scenario/work', jsonl_path: '/scenario/native.jsonl' }
    const result = cannedBusyResult({ instance_id: row.instance_id, caller_uuid: params.caller_uuid,
      request_id: params.delivery_request_id, class: 'held', final: false, launch_token: null })
    delete result.session_id
    const entry = nativeEntry(row, { type: 'assistant', uuid: 'tool-uuid', message: { role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'tool-id', name: CUSTODY_TOOL, input: { gate: 'seed', nonce } }] } }, 997)
    held = { journal: h.records(), calls: [{ at: 1000, words }], row, lookup: cannedDeliveryLookup(result), seq: h.seq,
      barrier: { before: { row: structuredClone(row), at: 999 }, after: { row: structuredClone(row), at: 1002 }, lookupAt: 1001,
        gate: 'seed', nonce, entered: { gate: 'seed', nonce, at: 998 }, released: false, ended: false, entries: [entry] } }
    issued = structuredClone(held)
    issued.lookup.result = { ...result, class: 'sent_unconfirmed', session_id: row.session_id, launch_token: launch }
    const final = { ...issued.lookup.result, class: 'delivered_confirmed', final: true, reason: 'fixture', wait: null, evidence_kind: 'hook' }
    h.script.getDeliveryResult = cannedDeliveryLookup(final)
    await h.advance(1000); await h.step()
    completed = structuredClone({ ...held, journal: h.records(), lookup: cannedDeliveryLookup(final) })
  } finally { await h.cleanup() }
  abandoned = structuredClone(held)
  abandoned.history = structuredClone(held.journal)
  abandoned.journal.push({ v: 1, kind: 'abandoned', seq: held.seq, at: 2000 })
  const root = mkdtempSync(join(process.env.HOME!, 'custody-compaction-'))
  const successor = completed.seq + 1, text = 'inert distinct successor', key = { chat_id: 'C0TEST001', ts: '1700000000.000002' }
  const history = completed.journal.filter((r: any) => r.kind !== 'reply-reminder').map((r: any) => {
    const next = { ...r, seq: successor }
    if (r.kind === 'accepted') Object.assign(next, slackInput({ text, key, ts: key.ts }))
    if (r.kind === 'fixed') next.parts = [text]
    if (r.kind === 'submitted') next.delivery_request_id = 'successor-control'
    return next
  })
  const headRows = structuredClone(abandoned.journal)
  const headKey = { chat_id: key.chat_id, ts: '1700000000.000001' }
  Object.assign(headRows.find((r: any) => r.kind === 'accepted'), slackInput({ text: headRows.find((r: any) => r.kind === 'fixed').parts[0], key: headKey, ts: headKey.ts }))
  const prior = [...headRows, ...history,
    { v: 1, kind: 'reply-reminder', seq: successor, at: 2100, state: 'nudged' }]
  const row = { ...completed.row, state: 'waiting', delivery: { held_count: 0, handover_count: 0, awaiting_turn_start: 0, startup_wait: null } }
  const value = { type: 'user', uuid: 'successor-take', timestamp: 2001, version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
    origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user',
      content: claudeWakePrefix + '[agent-director: message 1 of 1]\n' + text + claudeWakeSuffix } }
  const entries = [nativeEntry(row, value, 2001)]
  const saved = { seq: successor, hash: custodyHash(text), received_at: history.find((r: any) => r.kind === 'accepted').received_at,
    delivered_at: history.find((r: any) => r.kind === 'delivered').at }
  let queue
  try {
    seedQueue(root, prior)
    queue = await makeQueue(root, { now: () => 3000 }) // actual start() -> compactOne
    const compacted = readQueue(root)
    restartFixture = { prior, compacted, row, entries, saved, key, text, headKey, headHistory: headRows.filter((r: any) => r.kind !== 'abandoned'),
      quiet: { row: { row }, journal: prior, takes: nativeCustodyTakes(row, entries, prior) } }
  } finally { await queue?.stop(); rmSync(root, { recursive: true, force: true }) }
})

test.each(['held', 'queued'])('unissued %s with omitted session needs actual pending native tool evidence', kind => {
  const f = structuredClone(held); f.lookup.result.class = kind
  expect(head(f).intent.session_id).toBe(f.row.session_id)
  delete f.barrier
  expect(() => head(f)).toThrow('non-Final custody needs a live seed barrier')
})
test.each([false, true])('issued/Final=%s binds exact independently observed session and launch', final => {
  const f = structuredClone(final ? completed : issued)
  expect(head(f, final).intent.delivery_request_id).toBe(f.lookup.result.request_id)
  for (const field of ['session_id', 'launch_token']) {
    for (const value of [undefined, null, '', 'foreign']) {
      const bad = structuredClone(f); bad.lookup.result[field] = value
      expect(() => head(bad, final)).toThrow()
    }
  }
})
const barrierMutations: [string, (f: any) => void][] = [
  ['missing barrier', f => { delete f.barrier }],
  ['wrong checkpoint gate', f => { f.barrier.gate = 'head' }],
  ['changed session', f => { f.barrier.after.row.session_id = 'other' }],
  ['changed path', f => { f.barrier.after.row.jsonl_path = '/other' }],
  ['changed cwd', f => { f.barrier.after.row.cwd = '/other' }],
  ['foreign row', f => { f.barrier.before.row.instance_id = 'other' }],
  ['display alone', f => { f.barrier.before.row.state = 'waiting' }],
  ['duplicate use', f => { f.barrier.entries.push(f.barrier.entries[0]) }],
  ['missing tool id', f => { f.barrier.entries[0].value.message.content[0].id = '' }],
  ['foreign nonce', f => { f.barrier.entered.nonce = 'other' }],
  ['release already present', f => { f.barrier.released = true }],
  ['tool cancelled', f => { f.barrier.ended = true }],
  ['tool timed out', f => { f.barrier.ended = true }], // Timeout and cancellation both publish the ended file.
  ['lookup before barrier', f => { f.barrier.lookupAt = 998 }],
  ['lookup after row', f => { f.barrier.lookupAt = 1003 }],
  ['intent before barrier', f => { f.barrier.before.at = 1000.5 }],
  ['acceptance after intent', f => { f.journal.find((r: any) => r.kind === 'accepted').received_at = 1001 }],
  ['intent after lookup', f => { f.journal.find((r: any) => r.kind === 'submitted').at = 1002 }],
  ['gate entered after observation', f => { f.barrier.entered.at = 1000 }],
  ['native use after observation', f => { f.barrier.entries[0].at = 1000 }],
  ['tool already answered', f => { f.barrier.entries.push(nativeEntry(f.row, { type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-id', content: 'done' }] } }, 1001)) }],
  ['native turn ended', f => { f.barrier.entries.push(nativeEntry(f.row, { type: 'assistant',
    message: { stop_reason: 'end_turn', content: [] } }, 1001)) }],
]
test.each(['held', 'issued'].flatMap(kind => barrierMutations.map(([name, mutate]) => [kind, name, mutate] as const)))(
  '%s custody rejects %s', (kind, _name, mutate) => {
  const f = structuredClone(kind === 'held' ? held : issued); mutate(f); expect(() => head(f)).toThrow()
})

test.each(['held', 'issued'].flatMap(kind => ['unflushed', 'foreign-session', 'foreign-path', 'sidechain', 'other-tool'].map(mode => [kind, mode])))(
  '%s custody validates gate entry against %s transcript', (kind, mode) => {
    const f = structuredClone(kind === 'held' ? held : issued), entry = f.barrier.entries[0]
    if (mode === 'unflushed') f.barrier.entries = []
    if (mode === 'foreign-session') entry.value.sessionId = 'other'
    if (mode === 'foreign-path') entry.path = '/other'
    if (mode === 'sidechain') entry.value.isSidechain = true
    if (mode === 'other-tool') entry.value.message.content[0].name = 'Bash'
    if (['foreign-session', 'foreign-path', 'sidechain'].includes(mode)) {
      const reason = mode === 'sidechain' ? 'native gate entry has a sidechain conversation' : 'native gate entry has a foreign custody call'
      expect(() => pendingToolProof(f.barrier, f.row.instance_id)).toThrow(reason)
      expect(() => head(f)).toThrow(reason)
    } else {
      expect(pendingToolProof(f.barrier, f.row.instance_id).evidence).toBe('gate-entry')
      expect(head(f).intent).toEqual(f.journal.find((r: any) => r.kind === 'submitted'))
    }
  })

// Every negative from b49fea93's head controls, plus explicit absence/class/history cases.
test.each(['coverage', 'agent', 'owner', 'caller', 'request', 'session', 'intent-owner', 'intent-session', 'final', 'keys', 'raw-option',
  'text', 'no-intent', 'extra-send', 'premature-delivery', 'foreign-receipt', 'foreign-launch', 'foreign-evidence',
  'unknown', 'duplicate-acceptance', 'multipart', 'extra-intent', 'early-send', 'unconfirmed', 'sent', 'refused',
  'submission-blocked', 'abandoned', 'not-started', 'missing-delivered', 'duplicate-delivered', 'wrong-final-class', 'wrong-receipt-path'])(
  'retains original head rejection: %s', mutation => {
    const final = ['foreign-receipt', 'foreign-launch', 'foreign-evidence', 'missing-delivered', 'duplicate-delivered', 'wrong-final-class', 'wrong-receipt-path'].includes(mutation)
    const f = structuredClone(final ? completed : held)
    const intent = f.journal.find((r: any) => r.kind === 'submitted'), delivered = f.journal.find((r: any) => r.kind === 'delivered')
    if (mutation === 'coverage') f.row.busy_send = 'not_covered'
    if (mutation === 'agent') f.row.agent = 'codex'
    if (mutation === 'owner') f.lookup.result.instance_id = 'foreign'
    if (mutation === 'caller') f.lookup.result.caller_uuid = 'foreign'
    if (mutation === 'request') f.lookup.result.request_id = 'foreign'
    if (mutation === 'session') f.lookup.result.session_id = 'foreign'
    if (mutation === 'intent-owner') intent.instance_id = 'foreign'
    if (mutation === 'intent-session') intent.session_id = 'foreign'
    if (mutation === 'final') f.lookup.result.final = true
    if (mutation === 'keys') f.calls[0].words = ['send-keys', '--instance-id', f.row.instance_id, '--key', 'Enter']
    if (mutation === 'raw-option') f.calls[0].words.push('--no-enter=false')
    if (mutation === 'text') f.calls[0].words[f.calls[0].words.indexOf('--text') + 1] = 'wrong bytes'
    if (mutation === 'no-intent') f.journal = f.journal.filter((r: any) => r.kind !== 'submitted')
    if (mutation === 'extra-send') f.calls.push(f.calls[0])
    if (mutation === 'premature-delivery') f.journal.push(completed.journal.find((r: any) => r.kind === 'delivered'))
    if (mutation === 'foreign-receipt') delivered.receipt.uuid = 'foreign'
    if (mutation === 'foreign-launch') delivered.ad.launch_token = 'foreign'
    if (mutation === 'foreign-evidence') delivered.ad.evidence_kind = 'foreign'
    if (mutation === 'unknown') f.lookup.lookup = 'unknown'
    if (mutation === 'duplicate-acceptance') f.journal.push(f.journal.find((r: any) => r.kind === 'accepted'))
    if (mutation === 'multipart') f.journal.find((r: any) => r.kind === 'fixed').parts.push('extra')
    if (mutation === 'extra-intent') f.journal.push(intent)
    if (mutation === 'early-send') f.calls[0].at = 999
    if (mutation === 'unconfirmed') f.calls[0].words = f.calls[0].words.map((w: string) => w === '--confirmed-delivery=true' ? '--confirmed-delivery=false' : w)
    if (['sent', 'refused', 'submission-blocked', 'abandoned'].includes(mutation)) f.journal.push({ kind: mutation, seq: f.seq })
    if (mutation === 'not-started' || mutation === 'wrong-final-class') f.lookup.result.class = 'not_started'
    if (mutation === 'missing-delivered') f.journal = f.journal.filter((r: any) => r.kind !== 'delivered')
    if (mutation === 'duplicate-delivered') f.journal.push(delivered)
    if (mutation === 'wrong-receipt-path') delivered.receipt.path = '/forged'
    expect(() => head(f, final)).toThrow()
  })

const successorHash = custodyHash('independent successor')
function copies(f: any, n: number) {
  const text = f.history.find((r: any) => r.kind === 'fixed').parts[0]
  return [successorHash, ...Array(n).fill(custodyHash(text))].map(text_hash => ({
    instance_id: f.row.instance_id, session_id: f.row.session_id, command: 'covered-take-in', text_hash }))
}
const abandon = (f: any, takes: any[]) => coveredAbandonmentProof(f.journal, f.history, f.calls, takes, f.row.instance_id, f.seq, f.row.session_id, successorHash)
test.each([0, 1])('local abandonment permits %s retained copies without requiring arrival', n => {
  const f = structuredClone(abandoned); expect(abandon(f, copies(f, n))).toEqual({ copies: n, retained: true, seq: f.seq })
})
test.each(['copies', 'text', 'missing-record', 'duplicate-record', 'false-delivered', 'resubmit', 'cancel', 'missing-successor', 'foreign-successor'])(
  'retains original abandonment rejection: %s', mutation => {
    const f = structuredClone(abandoned), takes = copies(f, mutation === 'copies' ? 2 : 0)
    if (mutation === 'text') f.journal[0].text = 'lost original bytes'
    if (mutation === 'missing-record') f.journal = f.journal.filter((r: any) => r.kind !== 'abandoned')
    if (mutation === 'duplicate-record') f.journal.push(f.journal.find((r: any) => r.kind === 'abandoned'))
    if (mutation === 'false-delivered') f.journal.push(completed.journal.find((r: any) => r.kind === 'delivered'))
    if (mutation === 'resubmit') f.calls.push({ ...f.calls[0], at: 2001 })
    if (mutation === 'cancel') f.calls.push({ at: 2001, words: ['cancel-delivery', '--instance-id', f.row.instance_id] })
    if (mutation === 'missing-successor') takes.shift()
    if (mutation === 'foreign-successor') takes[0]!.session_id = 'foreign'
    expect(() => abandon(f, takes)).toThrow()
  })

test('seed lookup independently binds the launched native session', () => {
  const f = structuredClone(completed), pair = { caller_uuid: f.lookup.result.caller_uuid, delivery_request_id: f.lookup.result.request_id }
  expect(seedBindingProof(f.lookup, pair, f.row)).toBe(launch)
  for (const field of ['caller_uuid', 'request_id', 'instance_id', 'session_id', 'launch_token']) {
    const bad = structuredClone(f); bad.lookup.result[field] = field === 'launch_token' ? null : 'foreign'
    expect(() => seedBindingProof(bad.lookup, pair, bad.row)).toThrow()
  }
  f.lookup.result.final = false
  expect(() => seedBindingProof(f.lookup, pair, f.row)).toThrow()
})

test('native hook intake is scoped to its exact conversation and intent; a typed legacy receipt fails Final', () => {
  const f = structuredClone(held), text = f.journal.find((r: any) => r.kind === 'fixed').parts[0]
  const value = { type: 'user', uuid: 'receipt-id', version: CLAUDE_COVERED_FORM_A_FIXTURE_VERSION,
    origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user',
      content: claudeWakePrefix + '[agent-director: message 1 of 1]\n' + text + claudeWakeSuffix } }
  const entry = nativeEntry(f.row, value, 2001)
  expect(nativeCustodyTakes(f.row, [entry], f.journal).map(t => t.text_hash)).toEqual([custodyHash(text)])
  noLegacyHeadReceipt(f.row, [entry], text)
  for (const mutate of [(e: any) => { e.value.sessionId = 'foreign' }, (e: any) => { e.path = '/foreign' },
    (e: any) => { e.value.isSidechain = true }, (e: any) => { e.value.isMeta = true }]) {
    const bad = structuredClone(entry); mutate(bad)
    expect(nativeCustodyTakes(f.row, [bad], f.journal)).toEqual([])
  }
  const stale = { ...entry, at: 999 }
  expect(() => nativeCustodyTakes(f.row, [stale], f.journal)).toThrow()
  expect(() => noLegacyHeadReceipt(f.row, [nativeEntry(f.row, { type: 'user', message: { content: text } }, 2001)], text)).toThrow()
})

test('quiescence retains AD counters, all queue completions and terminal reminder checks', () => {
  const f = structuredClone(completed)
  f.journal = f.journal.filter((r: any) => r.kind !== 'reply-reminder')
  f.journal.push({ kind: 'reply-reminder', seq: f.seq, state: 'observed', row_state: 'waiting' })
  f.row = { ...f.row, state: 'waiting', delivery: { held_count: 0, handover_count: 0, awaiting_turn_start: 0, startup_wait: null } }
  expect(() => custodyQuiet(f.journal, f.row, f.seq)).not.toThrow()
  for (const field of ['held_count', 'handover_count', 'awaiting_turn_start', 'startup_wait']) {
    const row = structuredClone(f.row); row.delivery[field] = 1
    expect(() => custodyQuiet(f.journal, row, f.seq)).toThrow()
  }
  expect(() => custodyQuiet(f.journal.filter((r: any) => r.kind !== 'delivered'), f.row, f.seq)).toThrow()
  expect(() => custodyQuiet(f.journal.filter((r: any) => r.kind !== 'reply-reminder'), f.row, f.seq)).toThrow()
})

test.each(['valid', 'duplicate-key', 'sent', 'delivered', 'received', 'missing-key', 'new-full', 'new-delivery-time', 'new-intake', 'missing-intake', 'open-work', 'bad-prior-reminder'])
('post-restart compact successor retains exact identity and unchanged native intake: %s', mode => {
  const f = structuredClone(restartFixture), { saved, key, row } = f
  expect(() => custodyQuiet(f.prior, row, saved.seq)).not.toThrow()
  // The old quiet read requires a full/text acceptance and a live reminder.
  expect(f.compacted.filter((r: any) => r.kind === 'accepted' && !r.compact && r.key?.ts === key.ts && r.text === f.text)).toEqual([])
  expect(() => custodyQuiet(f.compacted, row, saved.seq)).toThrow('successor reminder is not quiescent')
  const compact = f.compacted.find((r: any) => r.compact === 'key' && r.seq === saved.seq)
  expect(compact).toEqual({ v: 1, kind: 'accepted', seq: saved.seq, compact: 'key', key, received_at: saved.received_at, delivered_at: saved.delivered_at })
  if (mode === 'duplicate-key') f.compacted.push({ ...compact, seq: saved.seq + 1 })
  if (['sent', 'delivered'].includes(mode)) f.compacted.push({ kind: mode, seq: saved.seq, at: 4000 })
  if (mode === 'received') compact.received_at++
  if (mode === 'missing-key') f.compacted = f.compacted.filter((r: any) => r !== compact)
  if (mode === 'new-full') f.compacted.push({ ...f.prior.find((r: any) => r.kind === 'accepted' && r.seq === saved.seq), seq: saved.seq + 1 })
  if (mode === 'new-delivery-time') compact.delivered_at++
  if (mode === 'new-intake') f.entries.push({ ...f.entries[0], at: 4001, offset: 4001 })
  if (mode === 'missing-intake') f.entries = []
  if (mode === 'open-work') f.compacted.push({ kind: 'accepted', seq: 99, text: 'inert open work' })
  if (mode === 'bad-prior-reminder') f.quiet.journal = f.quiet.journal.filter((r: any) => r.kind !== 'reply-reminder')
  const run = () => compactedSuccessorProof(f.compacted, row, f.entries, saved, f.quiet, key)
  if (mode !== 'valid') { expect(run).toThrow(); return }
  const takes = run()
  expect(takes).toEqual(f.quiet.takes)
  expect(() => custodyQuiet(f.compacted, row, saved.seq, f.quiet.journal)).not.toThrow()
  // The original head proof needs no full successor records. Its intake list
  // still contains the compacted successor, bound through saved full evidence.
  expect(coveredAbandonmentProof(f.compacted, f.headHistory, [], takes, row.instance_id, completed.seq, row.session_id, saved.hash)).toEqual({ copies: 0, seq: completed.seq, retained: true })
})

test('actual custody server checkpoint freezes pre-restart quiet for quiet/reconnected/stopped readers', async () => {
  const root = mkdtempSync(join(process.env.HOME!, 'custody-restart-flow-'))
  const directory = join(root, 'custody'), home = join(root, 'home'), work = join(root, 'work'), projects = join(home, '.claude/projects/work')
  const f = structuredClone(restartFixture), instance = f.row.instance_id, key = 'native', shim = join(root, 'shim')
  mkdirSync(directory); mkdirSync(work); mkdirSync(projects, { recursive: true }); mkdirSync(join(root, 'state/queue'), { recursive: true })
  const path = join(projects, 'session.jsonl'), journal = join(root, 'state/queue', key + '.jsonl')
  f.row = { ...f.row, cwd: work, jsonl_path: path }
  const put = (name: string, data: any) => writeFileSync(join(directory, name + '.json'), JSON.stringify(data))
  put('setup', { mode: 'abandon', channel: f.key.chat_id, head: { ts: f.headKey.ts, text: f.headHistory.find((r: any) => r.kind === 'fixed').parts[0] }, successor: { ts: f.key.ts, text: f.text } })
  put('seed-attempt', { before: { row: f.row } }); put('before', { row: f.row }); put('head-history', f.headHistory)
  writeFileSync(path, f.entries.map((e: any) => JSON.stringify(e.value)).join('\n') + '\n'); writeFileSync(shim, '')
  const client = makeStubClient({ getFn: () => structuredClone(f.row) })
  try {
    const run = await nativeDriverControl(root, 'custody')
    const context = { root, directory, home, work, instance, key, shim, client, pkg: join(import.meta.dir, '..'), surface: async () => ({ external: 'inert Slack projection' }) }
    await run('server', { ...context, arg: '123' })
    expect(existsSync(join(directory, 'restart.json'))).toBe(false)
    put('successor', f.saved); writeFileSync(journal, f.prior.map((r: any) => JSON.stringify(r)).join('\n') + '\n')
    await run('quiet', context)
    await run('abandoned', { ...context, arg: 'complete' })
    const before = readFileSync(join(directory, 'quiet.json'), 'utf8')
    writeFileSync(journal, f.compacted.map((r: any) => JSON.stringify(r)).join('\n') + '\n')
    // Journal shape alone never selects the post-restart route.
    await expectRejectionToThrow(run('quiet', context), 'missing or duplicate exact Slack acceptance')
    await run('server', { ...context, arg: '456' })
    const frozen = readFileSync(join(directory, 'restart.json'), 'utf8')
    expect(JSON.parse(frozen).quiet).toEqual(JSON.parse(before))
    await run('quiet', context)
    await run('abandoned', { ...context, arg: 'reconnected' })
    f.row.state = 'ended'
    await run('abandoned', { ...context, arg: 'stopped' })
    expect(readFileSync(join(directory, 'restart.json'), 'utf8')).toBe(frozen)
    expect(JSON.parse(readFileSync(join(directory, 'abandoned-stopped.json'), 'utf8')).result.retained).toBe(true)
    expect(readFileSync(join(directory, 'servers'), 'utf8')).toBe('123\n456\n')
  } finally { client.close(); rmSync(root, { recursive: true, force: true }) }
})

test.each(['valid', 'no-notice', 'duplicate-notice', 'plain-only', 'plain-elsewhere', 'channel', 'client', 'thread', 'no-queued', 'done', 'remove', 'reminder'])(
  'abandonment Slack surface: %s', mutation => {
    const expected = { notice: buildMessageAbandonedNotice(renderPersonaRef('alpha'), 'U-SENDER', true),
      plainNotice: buildMessageAbandonedNotice(renderPersonaRef('alpha'), 'U-SENDER'), channel: 'D-TEST', ts: '1.000001', label: 'alpha' }
    const api: any[] = [{ event: 'api', method: 'chat.postMessage', text: expected.notice, channel: expected.channel, label: expected.label },
      { event: 'api', method: 'reactions.add', timestamp: expected.ts, channel: expected.channel, name: 'c8_queued' }]
    const journal = structuredClone(abandoned.journal)
    if (mutation === 'no-notice') api.shift()
    if (mutation === 'duplicate-notice') api.push(api[0])
    if (mutation === 'plain-only') api[0].text = expected.plainNotice
    if (mutation === 'plain-elsewhere') api.push({ ...api[0], text: expected.plainNotice, channel: 'OTHER', label: 'OTHER', thread_ts: 'OTHER' })
    if (mutation === 'channel') api[0].channel = 'OTHER'
    if (mutation === 'client') api[0].label = 'OTHER'
    if (mutation === 'thread') api[0].thread_ts = 'OTHER'
    if (mutation === 'no-queued') api.pop()
    if (mutation === 'done') api.push({ ...api[1], name: 'c8_done' })
    if (mutation === 'remove') api.push({ ...api[1], method: 'reactions.remove' })
    if (mutation === 'reminder') journal.push({ reminder_for: abandoned.seq })
    const run = () => abandonmentSurfaceProof(journal, api, abandoned.seq, expected)
    if (mutation === 'valid') expect(run).not.toThrow()
    else if (mutation === 'no-notice' || mutation === 'plain-only') expect(run).toThrow('abandonment notice missing (observed count: 0)')
    else if (mutation === 'duplicate-notice') expect(run).toThrow('abandonment notice duplicated (observed count: 2)')
    else if (['channel', 'client', 'thread'].includes(mutation)) expect(run).toThrow('abandonment notice misrouted (observed count: 1)')
    else if (mutation === 'plain-elsewhere') expect(run).toThrow('plain abandonment notice forbidden (observed count: 1)')
    else expect(run).toThrow()
  })

test('actual abandonment surface expects may-still-arrive and retains the Slack record even on failure', async () => {
  const root = mkdtempSync(join(process.env.HOME!, 'custody-surface-'))
  const directory = join(root, 'custody'), state = join(root, 'state'), slack = join(root, 'slack.jsonl'), evidenceDirectory = join(root, 'evidence')
  try {
    mkdirSync(directory); mkdirSync(join(state, 'queue'), { recursive: true }); mkdirSync(evidenceDirectory)
    const setup = { channel: 'D-TEST', head: { ts: '1.000001', text: 'held head' }, label: 'alpha', sender: 'U-SENDER' }
    writeFileSync(join(directory, 'setup.json'), JSON.stringify(setup))
    writeFileSync(join(state, 'queue/native.jsonl'), JSON.stringify({ kind: 'accepted', seq: 1, key: { chat_id: setup.channel, ts: setup.head.ts }, text: setup.head.text }) + '\n')
    const api: any[] = [{ event: 'api', method: 'chat.postMessage', channel: setup.channel, label: setup.label,
      text: buildMessageAbandonedNotice(renderPersonaRef('alpha'), setup.sender, true) },
    { event: 'api', method: 'reactions.add', channel: setup.channel, timestamp: setup.head.ts, name: 'c8_queued' }]
    const bytes = api.map(r => JSON.stringify(r)).join('\n') + '\n'
    writeFileSync(slack, bytes)
    const run = await nativeDriverControl(root, 'custody')
    const context = { root, directory, state, slack, evidenceDirectory, home: process.env.HOME!, pkg: join(import.meta.dir, '..'), persona: { name: 'alpha' } }
    await run('surface', context)
    expect(readFileSync(join(evidenceDirectory, 'custody-slack.jsonl'), 'utf8')).toBe(bytes)
    // A failing poll must preserve its whole observed record, including foreign posts.
    api.push({ ...api[0], text: buildMessageAbandonedNotice(renderPersonaRef('alpha'), setup.sender), channel: 'OTHER', label: 'OTHER' })
    const failedBytes = api.map(r => JSON.stringify(r)).join('\n') + '\n'
    writeFileSync(slack, failedBytes)
    await expectRejectionToThrow(run('surface', context), 'plain abandonment notice forbidden (observed count: 1)')
    expect(readFileSync(join(evidenceDirectory, 'custody-slack.jsonl'), 'utf8')).toBe(failedBytes)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['release', 'abort', 'foreign-release', 'early-release', 'duplicate', 'pre-aborted'])(
  'MCP tool waits for its own one-shot release and cleans up: %s', async mode => {
    const directory = mkdtempSync(join(process.env.HOME!, 'custody-gate-')), controller = new AbortController()
    const paths = gatePaths(directory, 'seed')
    let pending: Promise<void> | undefined
    try {
      if (mode === 'early-release') {
        expect(() => releaseGate(directory, 'seed', nonce)).toThrow()
        writeFileSync(paths.release, '{}')
        await expectRejectionToThrow(holdGate(directory, 'seed', nonce, controller.signal))
        return
      }
      if (mode === 'pre-aborted') {
        controller.abort()
        await expectRejectionToThrow(holdGate(directory, 'seed', nonce, controller.signal))
        return
      }
      pending = holdGate(directory, 'seed', nonce, controller.signal)
      expect(JSON.parse(readFileSync(paths.entered, 'utf8')).nonce).toBe(nonce)
      if (mode === 'duplicate') {
        const entered = readFileSync(paths.entered, 'utf8')
        await expectRejectionToThrow(holdGate(directory, 'seed', nonce, controller.signal))
        expect(readFileSync(paths.entered, 'utf8')).toBe(entered)
        expect(existsSync(paths.release)).toBe(false)
        expect(existsSync(paths.ended)).toBe(false)
      }
      if (mode === 'abort') controller.abort()
      else if (mode === 'foreign-release') writeFileSync(paths.release, JSON.stringify({ gate: 'head', nonce }))
      else {
        expect(() => releaseGate(directory, 'seed', 'foreign')).toThrow()
        releaseGate(directory, 'seed', nonce)
      }
      if (mode === 'abort' || mode === 'foreign-release') await expectRejectionToThrow(pending)
      else await pending
      expect(JSON.parse(readFileSync(paths.ended, 'utf8')).outcome).toBe(mode === 'abort' || mode === 'foreign-release' ? 'failed' : 'released')
      expect(() => releaseGate(directory, 'seed', nonce)).toThrow()
    } finally {
      controller.abort(); await pending?.catch(() => {}); rmSync(directory, { recursive: true, force: true })
    }
  })

test('both custody legs occur in full jobs and in three-trial selected jobs with legacy optional', () => {
  const gates = discoverGateScripts(GATE_SLUGS.map((slug, index) => `test-${32 + index}-fmk-real-${slug}.sh`))
  const heavy = [...HEAVY_SCRIPTS, ...AI_CRITERIA.map(ac => `test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)]
  const scripts = ['test-105-fmk-real-covered-current.sh', 'test-106-fmk-real-covered-abandon.sh']
  const full = matrixPlan('2.1.999', gates, heavy)
  // Discovered gates + 9 non-latency heavy scripts; first pin excludes Test 107,
  // second pin adds latency and 7 criteria x 3 AI trials.
  expect(full.map(j => j.invocations.length)).toEqual([gates.length + 8, gates.length + 31, gates.length + 9])
  for (const job of full) for (const script of scripts) expect(job.invocations.filter(i => i.script === 'real-agent/' + script).length).toBe(1)
  for (const selected of [scripts, [...scripts, 'test-107-fmk-real-legacy-input.sh']]) {
    const [job] = selectedClaudePlan(['2.1.296'], gates, heavy, false, undefined, selected)
    expect(job!.invocations.length).toBe(selected.length * 3)
    for (const script of selected) expect(job!.invocations.filter(i => i.script === 'real-agent/' + script).map(i => i.trial)).toEqual([1, 2, 3])
  }
})

test.each(['setup', 'gate-files', 'lookup', 'row', 'transcript', 'barrier'])(
  'actual custody FAIL formatter prints only the fixed step: %s', async step => {
    const root = mkdtempSync(join(process.env.HOME!, 'custody-diagnostic-'))
    try {
      const run = await nativeDriverControl(root, 'custody')
      const secret = 'private native/client body and transcript text'
      const result = run.labeledFailure(step, new Error(secret))
      expect(result).toEqual({ lines: [`FAIL: native custody phase lacks its required evidence: ${step}: setup, transport or observation incomplete`], exitCode: 1 })
      expect(result.lines.join()).not.toContain(secret)
      assertNoLeak(result)
      const oracle = run.labeledFailure(step, new CustodyEvidenceError('native gate auto-backgrounded'))
      expect(oracle).toEqual({ lines: ['FAIL: native custody phase lacks its required evidence: native gate auto-backgrounded'], exitCode: 1 })
      assertNoLeak(oracle)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each(['none-none', 'idle-idle', 'none-idle', 'idle-none', 'unavailable', 'unconfirmed', 'not-pane', 'stale-display', 'bad-display-time', 'invalid-display'])
('actual held branch preserves a fresh pane-confirmed display observation: %s', async mode => {
  const root = mkdtempSync(join(process.env.HOME!, 'custody-held-driver-'))
  const home = join(root, 'home'), work = join(root, 'work'), directory = join(root, 'custody'), state = join(root, 'state')
  try {
    const projects = join(home, '.claude/projects/work'); mkdirSync(projects, { recursive: true })
    mkdirSync(work); mkdirSync(directory); mkdirSync(join(state, 'queue'), { recursive: true })
    const f = structuredClone(held), path = join(projects, 'session.jsonl')
    const beforeValue = mode.startsWith('idle-') ? 'idle_screen' : 'none'
    f.row = { ...f.row, jsonl_path: path, cwd: work, idle_screen_availability: mode === 'unavailable' ? 'unavailable' : 'available',
      confirmations: { displayed_state: { status: mode === 'unconfirmed' ? 'pending' : 'confirmed', source: mode === 'not-pane' ? 'hook' : 'pane',
        checked_at: mode === 'bad-display-time' ? 'invalid' : new Date(mode === 'stale-display' ? 998 : 1001).toISOString() } } }
    if (['idle-idle', 'none-idle'].includes(mode)) f.row.displayed_state = 'idle_screen'
    else if (mode === 'invalid-display') f.row.displayed_state = 'working'
    else delete f.row.displayed_state
    const accepted = f.journal.find((r: any) => r.kind === 'accepted')
    accepted.key = { chat_id: 'C12345', ts: '1000.000001' }
    const fixed = f.journal.find((r: any) => r.kind === 'fixed'); fixed.parts = ['head']
    accepted.text = 'head'
    f.calls[0].words[f.calls[0].words.indexOf('--text') + 1] = 'head'
    writeFileSync(join(state, 'queue/native.jsonl'), f.journal.map((r: any) => JSON.stringify(r)).join('\n') + '\n')
    const before = { row: f.row, at: 999, launch, display: { value: beforeValue, checked_at: new Date(999).toISOString() } }
    writeFileSync(join(directory, 'before.json'), JSON.stringify(before))
    writeFileSync(join(directory, 'seed-attempt.json'), JSON.stringify({ before }))
    writeFileSync(join(directory, 'setup.json'), JSON.stringify({ nonce, mode: 'current', channel: accepted.key.chat_id, head: { ts: accepted.key.ts, text: 'head' } }))
    writeFileSync(gatePaths(directory, 'seed').entered, JSON.stringify({ gate: 'seed', nonce, at: 998 }))
    writeFileSync(path, JSON.stringify({ ...f.barrier.entries[0].value, timestamp: 997 }) + '\n')
    writeFileSync(join(directory, 'servers'), '123\n')
    const shim = join(root, 'shim')
    const quote = (s: string) => "$'" + s.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\t', '\\t') + "'"
    writeFileSync(shim, `call\t1.000000\t30\t123\tbun\t${f.calls[0].words.map(quote).join(' ')}\n`)
    const client = makeStubClient({ getResult: f.row, getDeliveryResult: f.lookup })
    try {
      const run = await nativeDriverControl(root, 'custody')
      const context = { root, home, work, directory, state, shim, instance: f.row.instance_id, client, pkg: join(import.meta.dir, '..') }
      if (['none-none', 'idle-idle'].includes(mode)) {
        await run('held', context)
        expect(JSON.parse(readFileSync(join(directory, 'held.json'), 'utf8')).display).toEqual({ value: beforeValue, checked_at: f.row.confirmations.displayed_state.checked_at })
      } else {
        let result
        try { await run('held', context) } catch (error) { result = run.failure(error) }
        const reason = ['none-idle', 'idle-none'].includes(mode) ? 'Held changed the occupied native display observation'
          : mode === 'unavailable' ? 'Held row lacks idle_screen availability' : mode === 'invalid-display' ? 'Held display observation has invalid value'
          : 'Held display observation not confirmed from the pane'
        expect(result).toEqual({ lines: ['FAIL: native custody phase lacks its required evidence: ' + reason], exitCode: 1 })
        expect(existsSync(join(directory, 'held.json'))).toBe(false)
      }
    } finally { client.close() }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['string', 'text-blocks', 'waiting', 'foreign-tool', 'foreign-session', 'ordinary-result'])(
  'native background result is distinguished without accepting any completed gate: %s', mode => {
    const f = structuredClone(held), b = f.barrier
    const text = 'MCP tool "custody_gate/hold" is still running after 120s. It was moved to the background as task inert.'
    b.entries.push(nativeEntry(f.row, { type: 'user', message: { content: [{ type: 'tool_result',
      tool_use_id: mode === 'foreign-tool' ? 'another' : 'tool-id',
      content: mode === 'ordinary-result' ? 'done' : mode === 'text-blocks' ? [{ type: 'text', text }] : text }] } }, 1001))
    if (mode === 'waiting') b.after.row.state = 'waiting'
    if (mode === 'foreign-session') b.entries.at(-1).value.sessionId = 'foreign'
    if (['foreign-tool', 'foreign-session'].includes(mode)) expect(() => pendingToolProof(b, f.row.instance_id)).not.toThrow()
    else expect(() => pendingToolProof(b, f.row.instance_id)).toThrow(mode === 'ordinary-result'
      ? 'native gate already has a tool result' : 'native gate auto-backgrounded')
  })

test.each([false, true])('custody native wrapper passes flag and argv through the selected debug=%s path', debug => {
  const root = mkdtempSync(join(process.env.HOME!, 'custody-env-'))
  const home = join(root, 'home'), ad = join(root, 'ad')
  mkdirSync(home); mkdirSync(ad); mkdirSync(join(root, 'bin'))
  try {
    const native = join(root, 'inert-native'), debugPath = join(root, 'inert-debug')
    writeFileSync(native, '#!/bin/bash\nprintf "%s\\n%s\\n%s\\n" "$CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS" "$2" "$$" > "$1"\n', { mode: 0o700 })
    writeFileSync(debugPath, `#!/bin/bash\nexec '${native}' "$@"\n`, { mode: 0o700 })
    writeFileSync(join(ad, 'config.toml'), '[launch]\nclaude_path = ' + JSON.stringify(debug ? debugPath : native) + '\n')
    const source = readFileSync(join(import.meta.dir, 'real-agent/covered-custody.sh'), 'utf8')
    const helper = source.match(/^custody_disable_auto_background\(\) \{[\s\S]*?^\}/m)![0]
    const result = spawnSync('/bin/bash', ['-c', `require_ci_image() { :; }; require_scenario_home() { :; }
${helper}
custody_disable_auto_background`], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: ['python3'], extras: { SCENARIO_ROOT: root, SCENARIO_AD_ROOT: ad } }) })
    expect(result.status).toBe(0); expect(result.stderr).toBe('')
    expect(result.stdout).toBe('recorded: native custody launch disables MCP auto-background (CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0)\n')
    const configured = JSON.parse(readFileSync(join(ad, 'config.toml'), 'utf8').match(/^claude_path = (.*)$/m)![1]!)
    expect(configured).toBe(join(root, 'bin/custody-native'))
    const output = join(root, 'native-observed')
    const launched = spawnSync(configured, [output, 'original argv'], { encoding: 'utf8', timeout: 2000,
      env: hostSafeChildEnv(home, { tools: [] }) })
    expect(launched.status).toBe(0); expect(launched.stderr).toBe('')
    expect(readFileSync(output, 'utf8')).toBe(`0\noriginal argv\n${launched.pid}\n`)
    assertNoLeak({ result, launched })
    const sites = readdirSync(join(import.meta.dir, 'real-agent')).filter(f => /\.(sh|ts)$/.test(f))
      .filter(f => readFileSync(join(import.meta.dir, 'real-agent', f), 'utf8').includes('CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS'))
    expect(sites).toEqual(['covered-custody.sh'])
    const consumers = readdirSync(join(import.meta.dir, 'real-agent')).filter(f => f.endsWith('.sh'))
      .filter(f => readFileSync(join(import.meta.dir, 'real-agent', f), 'utf8').includes('/covered-custody.sh"'))
    expect(consumers.sort()).toEqual(['test-105-fmk-real-covered-current.sh', 'test-106-fmk-real-covered-abandon.sh',
      'test-109-fmk-real-burst.sh', 'test-110-fmk-real-delivery-switch.sh'])
    expect(source.indexOf('    custody_disable_auto_background\n')).toBeGreaterThan(source.indexOf('    real_prepare '))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each([159_999, 160_000, 170_000])('gate release window refuses late phases at age %s ms', age => {
  const root = mkdtempSync(join(process.env.HOME!, 'custody-deadline-'))
  try {
    const paths = gatePaths(root, 'seed')
    writeFileSync(paths.entered, JSON.stringify({ gate: 'seed', nonce, at: 1000 }))
    if (age < CUSTODY_GATE_RELEASE_WINDOW_MS) expect(() => releaseGate(root, 'seed', nonce, 1000 + age)).not.toThrow()
    else expect(() => releaseGate(root, 'seed', nonce, 1000 + age)).toThrow()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('custody cap and seed allocations fit all known native ceilings', () => {
  expect(CUSTODY_GATE_TIMEOUT_MS).toBeLessThanOrEqual(170_000)
  expect(CUSTODY_GATE_TIMEOUT_MS).toBeLessThan(176_000)
  expect(CUSTODY_GATE_TIMEOUT_MS).toBeLessThan(1_800_000)
  expect(CUSTODY_GATE_RELEASE_WINDOW_MS + 10_000).toBe(CUSTODY_GATE_TIMEOUT_MS)
  const read = (f: string) => readFileSync(join(import.meta.dir, 'real-agent', f), 'utf8')
  const before = Number(read('covered-custody.sh').match(/wait_until (\d+) 'seed lacks a real pending tool/)![1])
  for (const file of ['test-105-fmk-real-covered-current.sh', 'test-106-fmk-real-covered-abandon.sh']) {
    const heldWait = Number(read(file).match(/wait_until (\d+) '[^']*' custody_ctl held/)![1])
    const surfaceWait = Number(read(file).match(/wait_until (\d+) '[^']*' custody_ctl surface/)?.[1] ?? 0)
    expect(before + heldWait + surfaceWait).toBeLessThanOrEqual(135)
    expect((before + heldWait + surfaceWait) * 1000 + 25_000).toBeLessThanOrEqual(CUSTODY_GATE_RELEASE_WINDOW_MS)
  }
  expect(read('custody-gate-mcp.ts')).toContain('AbortSignal.timeout(CUSTODY_GATE_TIMEOUT_MS)')
})


test.each(['steer_turn', 'wait_turn'] as const)('custody proof requires exact launched send mode %s', sendMode => {
  const f = structuredClone(completed)
  for (const call of f.calls) {
    const index = call.words.indexOf('--send-mode')
    if (index >= 0) call.words[index + 1] = sendMode
  }
  expect(() => coveredCustodyProof(f.journal, f.calls, f.row, f.lookup, f.row.instance_id, f.seq, true, launch, undefined, sendMode)).not.toThrow()
  expect(() => coveredCustodyProof(f.journal, f.calls, f.row, f.lookup, f.row.instance_id, f.seq, true, launch, undefined, sendMode === 'steer_turn' ? 'wait_turn' : 'steer_turn')).toThrow('covered path used raw keys')
})
