/** Synthetic controls of the actual native oracles; no native/model/AD runs. */
import { beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { cannedBusyResult, cannedDeliveryLookup, cannedGetResult, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { parseDeliveryTranscriptRecord } from '../src/delivery-receipt.ts'
import { buildMessageAbandonedNotice } from '../src/delivery-notices.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { CLAUDE_COVERED_FORM_A_FIXTURE_VERSION } from './fixtures/claude-covered-versions.ts'
import { claudeWakePrefix, claudeWakeSuffix, type TranscriptEntry } from './integration/fixtures/transcript-receipts.ts'
import { coveredCustodyProof, coveredAbandonmentProof, pendingToolProof, seedBindingProof, custodyHash,
  nativeCustodyTakes, noLegacyHeadReceipt, custodyQuiet, abandonmentSurfaceProof, CUSTODY_TOOL } from './real-agent/covered-custody-proof.ts'
import { gatePaths, holdGate, releaseGate } from './real-agent/custody-gate.ts'
import { nativeDriverControl } from './real-agent/native-driver-control.ts'
import { assertCustodyPrepare } from './real-agent/custody-prepare-control.ts'
import { AI_CRITERIA, GATE_SLUGS, HEAVY_SCRIPTS, discoverGateScripts, matrixPlan, selectedClaudePlan } from '../scripts/real-agent-matrix.ts'

const nonce = '11111111-2222-4333-8444-555555555555', launch = 'native-launch'
let held: any, issued: any, completed: any, abandoned: any
const head = (f: any, final = false) => coveredCustodyProof(f.journal, f.calls, f.row, f.lookup, f.row.instance_id, f.seq, final, launch, f.barrier)
function nativeEntry(row: any, value: any, at: number, offset = at): TranscriptEntry {
  return { path: row.jsonl_path, at, offset, value: { sessionId: row.session_id, ...value },
    ...parseDeliveryTranscriptRecord('claude', value) }
}

test.each(['fresh', 'known-path', 'foreign-before-send', 'foreign-after-send', 'missing-transcript', 'changed-known-path',
  'foreign-cwd', 'lost-coverage', 'missing-tool', 'uncertain-send'])(
  'actual custody driver seed-ready/seed/before flow: %s', async mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'custody-native-flow-'))
    const home = join(root, 'home'), work = join(root, 'work'), directory = join(root, 'custody'), projects = join(home, '.claude/projects/work')
    mkdirSync(projects, { recursive: true }); mkdirSync(work); mkdirSync(directory)
    const path = join(projects, 'session.jsonl'), instance = 'cscb_native'
    const pair = { caller_uuid: nonce, delivery_request_id: 'seed-control' }
    writeFileSync(join(directory, 'setup.json'), JSON.stringify({ pair, nonce, mode: 'abandon', seed: 'inert seed' }))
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
        writeFileSync(gatePaths(directory, 'seed').entered, JSON.stringify({ gate: 'seed', nonce, at }))
        current = { ...current, state: 'working', jsonl_path: mode === 'missing-transcript' ? null : mode === 'changed-known-path' ? path + '.other' : path,
          session_id: mode === 'foreign-after-send' ? 'foreign' : 'session' }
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
        await expect(run('seed', context)).rejects.toThrow()
        expect(sends).toBe(0)
        expect(existsSync(join(directory, 'seed-attempt.json'))).toBe(false)
        return
      }
      if (mode === 'uncertain-send') await expect(run('seed', context)).rejects.toThrow('inert uncertain send')
      else await run('seed', context)
      expect(sends).toBe(1)
      expect(JSON.parse(readFileSync(join(directory, 'seed-attempt.json'), 'utf8'))).toMatchObject(pair)
      if (['fresh', 'known-path'].includes(mode)) {
        await run('before', context)
        const result = JSON.parse(readFileSync(join(directory, 'before.json'), 'utf8'))
        expect(result).toMatchObject({ launch, row: { session_id: 'session', jsonl_path: path } })
        expect(pendingToolProof(result.barrier, instance).tool_id).toBe('tool-id')
      } else if (mode !== 'uncertain-send') {
        const reason = mode === 'foreign-after-send' ? 'native input changed session'
          : mode === 'missing-transcript' ? 'native input has no post-input transcript'
          : mode === 'changed-known-path' ? 'native input changed known transcript' : 'native gate tool call missing or duplicated'
        await expect(run('before', context)).rejects.toThrow(reason)
        expect(existsSync(join(directory, 'before.json'))).toBe(false)
      }
      current = { ...current, state: 'waiting', session_id: 'session', jsonl_path: path }
      await expect(run('seed', context)).rejects.toThrow('EEXIST')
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
  ['missing native use', f => { f.barrier.entries = [] }],
  ['duplicate use', f => { f.barrier.entries.push(f.barrier.entries[0]) }],
  ['foreign native session', f => { f.barrier.entries[0].value.sessionId = 'other' }],
  ['foreign native path', f => { f.barrier.entries[0].path = '/other' }],
  ['sidechain use', f => { f.barrier.entries[0].value.isSidechain = true }],
  ['missing tool id', f => { f.barrier.entries[0].value.message.content[0].id = '' }],
  ['wrong tool', f => { f.barrier.entries[0].value.message.content[0].name = 'Bash' }],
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

test.each(['valid', 'no-notice', 'duplicate-notice', 'channel', 'client', 'thread', 'no-queued', 'done', 'remove', 'reminder'])(
  'abandonment Slack surface: %s', mutation => {
    const expected = { notice: buildMessageAbandonedNotice(renderPersonaRef('alpha'), 'U-SENDER'), channel: 'D-TEST', ts: '1.000001', label: 'alpha' }
    const api: any[] = [{ event: 'api', method: 'chat.postMessage', text: expected.notice, channel: expected.channel, label: expected.label },
      { event: 'api', method: 'reactions.add', timestamp: expected.ts, channel: expected.channel, name: 'c8_queued' }]
    const journal = structuredClone(abandoned.journal)
    if (mutation === 'no-notice') api.shift()
    if (mutation === 'duplicate-notice') api.push(api[0])
    if (mutation === 'channel') api[0].channel = 'OTHER'
    if (mutation === 'client') api[0].label = 'OTHER'
    if (mutation === 'thread') api[0].thread_ts = 'OTHER'
    if (mutation === 'no-queued') api.pop()
    if (mutation === 'done') api.push({ ...api[1], name: 'c8_done' })
    if (mutation === 'remove') api.push({ ...api[1], method: 'reactions.remove' })
    if (mutation === 'reminder') journal.push({ reminder_for: abandoned.seq })
    const run = () => abandonmentSurfaceProof(journal, api, abandoned.seq, expected)
    if (mutation === 'valid') expect(run).not.toThrow()
    else expect(run).toThrow()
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
        await expect(holdGate(directory, 'seed', nonce, controller.signal)).rejects.toThrow()
        return
      }
      if (mode === 'pre-aborted') {
        controller.abort()
        await expect(holdGate(directory, 'seed', nonce, controller.signal)).rejects.toThrow()
        return
      }
      pending = holdGate(directory, 'seed', nonce, controller.signal)
      expect(JSON.parse(readFileSync(paths.entered, 'utf8')).nonce).toBe(nonce)
      if (mode === 'duplicate') await expect(holdGate(directory, 'seed', nonce, controller.signal)).rejects.toThrow()
      if (mode === 'abort') controller.abort()
      else if (mode === 'foreign-release') writeFileSync(paths.release, JSON.stringify({ gate: 'head', nonce }))
      else {
        expect(() => releaseGate(directory, 'seed', 'foreign')).toThrow()
        releaseGate(directory, 'seed', nonce)
      }
      if (mode === 'abort' || mode === 'foreign-release') await expect(pending).rejects.toThrow()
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
  expect(full.map(j => j.invocations.length)).toEqual([15, 37, 15])
  for (const job of full) for (const script of scripts) expect(job.invocations.filter(i => i.script === 'real-agent/' + script).length).toBe(1)
  for (const selected of [scripts, [...scripts, 'test-107-fmk-real-legacy-input.sh']]) {
    const [job] = selectedClaudePlan(['2.1.296'], gates, heavy, false, undefined, selected)
    expect(job!.invocations.length).toBe(selected.length * 3)
    for (const script of selected) expect(job!.invocations.filter(i => i.script === 'real-agent/' + script).map(i => i.trial)).toEqual([1, 2, 3])
  }
})
