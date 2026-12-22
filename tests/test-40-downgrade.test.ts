/** Test 40's extracted shell helpers over real seals/queues and synthetic receipts.
 * No integration script, old release, native agent or live state is started. */
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
import { afterEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDeliveryQueue, type AcceptedInput } from '../src/delivery-queue.ts'
import { createThreadMemorySeal } from '../src/thread-memory-seal.ts'
import { buildThreadMemoryChangedWhileStoppedLine, buildThreadMemoryChangedWhileStoppedNotice, createThreadMemoryReporting } from '../src/thread-memory-reports.ts'
import { createPersonaEpisodes, type PersonaEpisodeSinkOptions } from '../src/persona-episodes.ts'
import { renderPersonaRef } from '../src/persona-identity.ts'
import { receiptTextMatches } from '../src/delivery-receipt.ts'
import { profileReceiptAdapters, captureReceiptJournal, jsonLines, receiptJournal, reportUsage } from './integration/fixtures/transcript-receipts.ts'
import { deliveredRecord, fixedRecord, heldSlackInput, memoryHold, postHold, seedQueue, slackInput, withdrawnRecord } from './test-helpers/delivery-queue.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { makePersona } from './test-helpers/persona-config.ts'

const script = readFileSync(join(import.meta.dir, 'integration/test-40-fmk-real-downgrade.sh'), 'utf8')
const key = 'downgrade'
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'test40-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function shellFunction(name: string, source = script) {
  const body = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0]
  if (!body) throw new Error(`Missing Test 40 helper: ${name}`)
  return body
}

test.each([true, false])('stopped seal after same-identity refusal=%s selects the exact upgrade finding', async refused => {
  const root = scratch(), queuePath = join(root, 'queue.jsonl')
  writeFileSync(queuePath, 'before\n')
  let eligible = true
  const options = { stateDir: root, canRun: () => eligible, queueJournalPath: () => queuePath,
    appliedKeys: () => [key], threadHybrid: () => false, created: () => true }
  const facts = new Map([[key, { kind: 'read' as const, storeId: 'store', lastRecordNumber: 10 }]])
  const seal = createThreadMemorySeal(options)
  cleanups.push(() => seal.stop())
  await seal.loadAtStart(facts)
  const running = readFileSync(seal.path)
  expect(JSON.parse(running.toString()).entries[key].clean).toBe(false)
  eligible = !refused // Same key/store: only the Agent declaration became refused.
  await seal.writeShutdown(new Map([[key, { storeId: 'store', lastRecordNumber: 10 }]]))
  expect(JSON.parse(readFileSync(seal.path, 'utf8')).entries[key].clean).toBe(!refused)
  if (refused) expect(readFileSync(seal.path)).toEqual(running)
  await seal.stop()
  writeFileSync(queuePath, 'earlier release changed the queue\n')
  eligible = true
  const next = createThreadMemorySeal(options)
  cleanups.push(() => next.stop())
  await next.loadAtStart(facts)
  next.judgeAtStart(facts)
  const finding = { key, case: refused ? 'unclean-stop' : 'queue-changed', wording: refused ? 'unclean' : 'changed' } as const
  expect(next.startupFindings()).toEqual([finding])
  const logs: string[] = [], posts: { text: string, options?: PersonaEpisodeSinkOptions }[] = []
  const episodes = createPersonaEpisodes({ sink: (_key, text, options) => { posts.push({ text, options }) }, log() {} })
  cleanups.push(() => episodes.close())
  const reporter = createThreadMemoryReporting({ episodes, persona: () => ({ key, name: key }), log: text => logs.push(text),
    threadHybridChannels: () => [], outage: () => ({ unknown: false, missing: false, unsaved: 0 }) })
  reporter.startupFindings(next.startupFindings())
  reporter.startupFindings(next.startupFindings())
  assertNoLeak(logs, 'seal logs')
  assertNoLeak(posts, 'seal notice bodies')
  expect(logs).toEqual([buildThreadMemoryChangedWhileStoppedLine(key, [], finding.case, finding.wording)])
  expect(posts).toEqual([{ text: buildThreadMemoryChangedWhileStoppedNotice(renderPersonaRef(key, key), [], finding.wording),
    options: refused ? { boxAdmin: true } : undefined }])
  if (refused) {
    // Run the scenario's actual expected-builder calls against the real finding.
    const calls = script.split('\n').filter(line => /^CHANGED_(LINE|NOTICE)=/.test(line))
    expect(calls).toHaveLength(2)
    const child = spawnSync('bash', ['-eu', '-c', [
      'REAL_KEY=downgrade REAL_NAME=downgrade REF=ref UPGRADE_CHANNELS=-',
      'printed() { printf "%s\\t" "$@"; }', ...calls,
      'printf "%s\\n" "$CHANGED_LINE" "$CHANGED_NOTICE"',
    ].join('\n')], { encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(root, { tools: ['bash'] }) })
    expect(child.error).toBeUndefined(); expect(child.status).toBe(0); expect(child.stderr).toBe('')
    expect(child.stdout.trimEnd().split('\n').map(line => line.trimEnd().split('\t'))).toEqual([
      ['buildThreadMemoryChangedWhileStoppedLine', key, '-', finding.case, finding.wording],
      ['formatPersonaNotice', key, 'buildThreadMemoryChangedWhileStoppedNotice', 'ref', '-', finding.wording],
    ])
  }
})

test.each([false, true])('upgrade checks the configured admin destination and rejects a persona copy=%s', personaCopy => {
  const root = scratch(), personas = join(root, 'personas.jsonl'), record = join(root, 'slack.jsonl')
  writeFileSync(personas, JSON.stringify(makePersona({ name: key }, root)) + '\n')
  const notice = buildThreadMemoryChangedWhileStoppedNotice(renderPersonaRef(key, key), [], 'unclean')
  const row = { event: 'api', label: key, method: 'chat.postMessage', channel: 'C0DOWNGRADE', text: notice }
  writeFileSync(record, [
    { ...row, seq: 7 }, // The same notice before the restart mark is irrelevant.
    { ...row, seq: 8, text: 'unrelated persona notice' },
    { ...row, seq: 9, label: 'other' },
    ...(personaCopy ? [{ ...row, seq: 10 }] : []),
  ].map(value => JSON.stringify(value) + '\n').join(''))
  const configStart = script.indexOf('DOWNGRADE_ADMIN_CHANNEL=')
  const configEnd = script.indexOf('wait_for_file ', configStart)
  const checkStart = script.indexOf('RECORD_WAIT_S=60 slack_wait_successful_post', script.indexOf('UPGRADE_MARK='))
  const checkEnd = script.indexOf('expect_count ', checkStart)
  expect(configStart).toBeGreaterThan(-1); expect(configEnd).toBeGreaterThan(configStart)
  expect(checkStart).toBeGreaterThan(-1); expect(checkEnd).toBeGreaterThan(checkStart)
  // The actual ID/config builders and record selector run over scratch files.
  // Only image admission, config publication and the bounded Slack wait are inert.
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const realScenario = readFileSync(join(import.meta.dir, 'integration/lib/real-scenario.sh'), 'utf8')
  const child = spawnSync('bash', ['-euo', 'pipefail', '-c', [
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }',
    'require_ci_image() { :; }',
    'write_config() { local input; input="$(cat)"; printf "%s\\n" "$input" > "$SLACK_STATE_DIR/config.json"; }',
    '_scenario_complete_jsonl() { cat "$1"; }',
    ...['scenario_id', 'slack_stub_records'].map(name => shellFunction(name, scenario)),
    shellFunction('real_write_config', realScenario),
    script.slice(configStart, configEnd),
    'slack_wait_successful_post() {',
    '  [[ $# == 4 && $1 == "$REAL_LABEL" && $2 == "$(jq -r .box_admin_channel "$SLACK_STATE_DIR/config.json")"',
    '     && $2 != "$REAL_CHANNEL" && $3 == "$UPGRADE_MARK" && $4 == "$CHANGED_NOTICE" && $RECORD_WAIT_S == 60 ]] || fail "wrong upgrade post query"',
    '  printf "%s\\n" "$2"',
    '}',
    script.slice(checkStart, checkEnd),
  ].join('\n')], { encoding: 'utf8', timeout: 3000,
    env: hostSafeChildEnv(root, { tools: ['bash', 'cat', 'jq', 'sha256sum', 'tr'], extras: {
      TEST_NAME: 'test-40-fmk-real-downgrade', REAL_PERSONAS: personas, SCENARIO_PORT: '12345',
      SLACK_STATE_DIR: root, REAL_CHANNEL: row.channel, REAL_LABEL: key, EVIDENCE: root,
      SCENARIO_SLACK_RECORD: record, UPGRADE_MARK: '7', CHANGED_NOTICE: notice,
    } }),
  })
  expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
  expect(child.status).toBe(personaCopy ? 1 : 0)
  expect(child.stderr).toBe(personaCopy ? 'Thread Memory changed while stopped reached the persona channel\n' : '')
  const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
  expect(config.box_admin_channel).toMatch(/^C[A-F0-9]{20}$/)
  expect(config.box_admin_channel).not.toBe(row.channel)
  expect(config.resume_enabled).toBe(false)
  expect(config.test_mcp_drop_endpoint).toBeUndefined()
  expect(readFileSync(join(root, 'changed-while-stopped-notice.json'), 'utf8')).toBe(config.box_admin_channel + '\n')
})

function rewindHarness() {
  const root = scratch(), state = join(root, 'state'), evidence = join(root, 'evidence'), archive = join(root, 'archive')
  for (const directory of [state, evidence, archive, join(state, 'receipt-history')]) mkdirSync(directory, { recursive: true })
  const queuePath = join(state, 'queue', key + '.jsonl'), history = join(state, 'receipt-history', key + '.jsonl')
  const preTidy = join(evidence, 'queue.jsonl'), savedHistory = join(evidence, 'history.jsonl')
  // Only redirect the image-only CLI boundary to its import-safe implementation.
  const capture = join(root, 'capture.ts')
  writeFileSync(capture, `import { captureReceiptJournal } from ${JSON.stringify(join(import.meta.dir, 'integration/fixtures/transcript-receipts.ts'))};\ncaptureReceiptJournal(process.argv[2], process.argv[3]);\n`)
  function run(body: string, race = '') {
    const child = spawnSync('bash', ['-eu', '-c', [
      'fail() { printf "%s\\n" "$*" >&2; exit 1; }', 'server_pid() { :; }',
      'mutate_once() { if [[ -z "${MUTATED:-}" ]]; then printf "\\n" >> "$QUEUE_JOURNAL"; MUTATED=1; fi; }',
      'bun() { [[ $1 == "$REAL_RECEIPTS" && $2 == capture && $3 == "$SLACK_STATE_DIR" ]] || exit 2; "$BUN_EXEC" "$CAPTURE" "$SLACK_STATE_DIR" "$REAL_KEY"; if [[ "$RACE" == capture ]]; then mutate_once; fi; }',
      'cp() { command cp "$@"; if [[ "$RACE" == history-copy && "${@: -1}" == "$PRE_TIDY_HISTORY" ]]; then mutate_once; fi; }',
      'shared_queue_snapshot() { cp -- "$QUEUE_JOURNAL" "$1"; }',
      ...['all_delivered_in', 'copy_pre_tidy', 'restore_pre_tidy_queue'].map(name => shellFunction(name)), body,
    ].join('\n')], {
      encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'cp', 'cmp', 'mv', 'mkdir', 'chmod', 'rm', 'python3'], extras: {
        SLACK_STATE_DIR: state, REAL_KEY: key, QUEUE_JOURNAL: queuePath, DOWNGRADE_SNAPSHOT: archive,
        PRE_TIDY: preTidy, PRE_TIDY_SNAPSHOT: join(evidence, 'snapshot.jsonl'), PRE_TIDY_HISTORY: savedHistory,
        REAL_RECEIPTS: 'receipt-fixture', BUN_EXEC: process.execPath, CAPTURE: capture, RACE: race,
      } }),
    })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
    expect(child.stderr).toBe(''); expect(child.status).toBe(0)
  }
  return { root, state, archive, queuePath, history, preTidy, savedHistory, run }
}

test('paired pre-tidy restore discards the later withdrawal but retains all earlier completion evidence', async () => {
  const h = rewindHarness()
  let time = 1_796_000_000_000
  const now = () => ++time
  const open = async () => {
    const q = createDeliveryQueue({ stateDir: h.state, now })
    cleanups.push(() => q.stop()); await q.start(); return q
  }
  let q = await open()
  const accept = async (seq: number, input: AcceptedInput) => {
    const ts = '1796000000.' + String(seq).padStart(6, '0')
    expect(await q.accept(key, { ...input, ts, key: { chat_id: input.channel!, ts } })).toMatchObject({ status: 'accepted', seq })
  }
  const completion = (seq: number) => [fixedRecord(seq, [`synthetic part ${seq}`]),
    deliveredRecord(seq, now(), { receipt: { path: join(h.root, 'synthetic.jsonl'), uuid: 'fixture-' + seq } })]
  const deliver = async (seq: number) => { for (const record of completion(seq)) await q.append(key, record) }
  for (const seq of [1, 2]) { await accept(seq, slackInput()); await deliver(seq) }
  await q.stop(); captureReceiptJournal(h.state, key)
  q = await open() // Earlier delivered items have compact keys, their proof only in history.
  expect(jsonLines(h.queuePath).filter(r => r.compact === 'key').map(r => r.seq)).toEqual([1, 2])
  await accept(3, heldSlackInput(postHold(now())))
  await q.resolveHolds(key, [{ seq: 3, outcome: 'released', at: now() }]); await deliver(3)
  await accept(4, heldSlackInput(memoryHold(now())))
  h.run('copy_pre_tidy')
  const snapshotQueue = readFileSync(h.preTidy)
  await q.resolveHolds(key, [{ seq: 4, outcome: 'withdrawn', at: now() }])
  await accept(5, slackInput()); await deliver(5)
  await q.stop(); captureReceiptJournal(h.state, key)
  q = await open(); await q.stop()
  expect(() => receiptJournal(h.state, key)).not.toThrow() // Legitimate withdrawal remains valid.
  const laterHistory = readFileSync(h.history), tidiedQueue = readFileSync(h.queuePath)
  h.run('restore_pre_tidy_queue')
  expect(readFileSync(h.queuePath)).toEqual(snapshotQueue)
  expect(readFileSync(join(h.archive, 'queue-tidied.jsonl'))).toEqual(tidiedQueue)
  expect(readFileSync(join(h.archive, 'receipt-history-tidied.jsonl'))).toEqual(laterHistory)
  // Synthetic old-release completion of the restored waiting item. Current
  // replay recognizes fixed/delivered evidence as a legacy hold release.
  appendFileSync(h.queuePath, completion(4).map(r => JSON.stringify(r) + '\n').join(''))
  captureReceiptJournal(h.state, key)
  q = await open(); await q.stop()
  expect(jsonLines(h.queuePath).filter(r => r.compact === 'key').map(r => r.seq)).toEqual([1, 2, 3, 4])
  const restored = receiptJournal(h.state, key)
  for (const kind of ['fixed', 'delivered']) expect(restored.filter(r => r.kind === kind).map(r => r.seq)).toEqual([1, 2, 3, 4])
  expect(restored.some(r => r.kind === 'hold-withdrawn' || r.seq === 5)).toBe(false)
  expect(readFileSync(h.savedHistory)).toEqual(readFileSync(h.history).subarray(0, readFileSync(h.savedHistory).length))
  const adapters = profileReceiptAdapters(CLAUDE_PROFILE.deliveryTranscript, receiptTextMatches)
  expect(reportUsage(h.state, [], adapters).duplicates).toBe(0)
  // A genuine contradiction in one history must still fail both consumers.
  appendFileSync(h.history, JSON.stringify(withdrawnRecord(4, now())) + '\n')
  expect(() => receiptJournal(h.state, key)).toThrow('Compacted item 4 has conflicting withdrawal evidence')
  expect(() => reportUsage(h.state, [], adapters)).toThrow('Compacted item 4 has conflicting withdrawal evidence')
})

test.each(['capture', 'history-copy'])('pre-tidy snapshot retries when the queue changes during %s', race => {
  const h = rewindHarness()
  seedQueue(h.state, [], key); writeFileSync(h.history, '')
  h.run('if copy_pre_tidy; then fail "accepted a changing queue"; fi\ncopy_pre_tidy', race)
  expect(readFileSync(h.preTidy)).toEqual(readFileSync(h.queuePath))
  expect(readFileSync(h.savedHistory)).toEqual(readFileSync(h.history))
})

test.each(['absent', 'empty', 'present'] as const)('paired restore preserves snapshot history presence and bytes: %s', presence => {
  const h = rewindHarness()
  seedQueue(h.state, [], key)
  const bytes = presence === 'empty' ? '' : JSON.stringify(fixedRecord()) + '\n'
  if (presence !== 'absent') writeFileSync(h.history, bytes)
  // A failed earlier attempt may have left a history snapshot; absence must clear it.
  writeFileSync(h.savedHistory, 'stale snapshot\n')
  h.run('copy_pre_tidy')
  expect(existsSync(h.savedHistory)).toBe(presence !== 'absent')
  if (presence !== 'absent') expect(readFileSync(h.savedHistory, 'utf8')).toBe(bytes)
  writeFileSync(h.history, 'discarded later history\n')
  h.run('restore_pre_tidy_queue')
  expect(existsSync(h.history)).toBe(presence !== 'absent')
  if (presence !== 'absent') expect(readFileSync(h.history, 'utf8')).toBe(bytes)
  expect(readFileSync(join(h.archive, 'receipt-history-tidied.jsonl'), 'utf8')).toBe('discarded later history\n')
})
