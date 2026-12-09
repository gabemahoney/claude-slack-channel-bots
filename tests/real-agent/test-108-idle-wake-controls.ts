/** Host-safe oracle/WAL/shell controls; no native client, bot or network. */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from '../test-helpers/host-safe-env.ts'
import { idleWakeVerdicts, type IdleWakeEvidence } from './test-108-idle-wake-proof.ts'
import { combineIdleWakeReports } from './test-108-idle-wake-reports.ts'
import { idleWakeAdmissionFailure, idleWakeElapsed, openIdleWakeRecords } from './test-108-idle-wake-records.ts'

const at = 1_000_000, key = 'idlewake', instance = 'cscb_' + key, ts = '1000.123456'
function fixture(timing: string): IdleWakeEvidence {
  const row = { instance_id: instance, state: 'waiting', session_id: 'session', started_at: 'start' }
  const intent = { kind: 'submitted', seq: 1, part: 1, at, instance_id: instance,
    session_id: 'session', caller_uuid: 'caller', delivery_request_id: 'request' }
  return { key, timing, directory: 'pristine', baseline: { row, at: at - 1000, trailCount: 1 }, ts,
    journal: [{ kind: 'accepted', seq: 1, key: { ts, chat_id: 'D0IDLEWAKE' } },
      { kind: 'fixed', seq: 1, parts: ['head'] }, intent,
      { kind: 'delivered', seq: 1, receipt: { path: 'agent-director:get-delivery', uuid: 'request' },
        ad: { launch_token: 'launch', session_id: 'session' } }],
    calls: [{ at: at + 1, words: ['send-keys', '--confirmed-delivery=true', '--instance-id', instance,
      '--send-mode', timing === 'after_turn' ? 'wait_turn' : 'steer_turn', '--caller-uuid', 'caller',
      '--delivery-request-id', 'request', '--text', 'head'] }],
    trail: [{ event: 'ad.hook.fired', instance_id: instance, event_name: 'SessionStart', session_id: 'session', ts: new Date(at - 2000).toISOString() },
      { event: 'ad.hook.fired', instance_id: instance, event_name: 'FileChanged', session_id: 'session', ts: new Date(at + 510).toISOString() }],
    lookup: { lookup: 'found', result: { caller_uuid: 'caller', request_id: 'request', instance_id: instance,
      class: 'sent_unconfirmed', reason: 'wait_turn_raced', final: true, forced: false,
      launch_token: 'launch', session_id: 'session' } },
    message: { result_class: 'sent_unconfirmed', result_reason: 'wait_turn_raced', result_final: 1,
      bound_session_id: 'session', bound_launch_token: 'launch', handed_over_at_ms: at + 500 },
    row, server: '', slack: [], observedAt: at + 1000 }
}
let checks = 0
for (const timing of ['next_step', 'after_turn']) {
  assert.equal(idleWakeVerdicts(fixture(timing)).wake, 'PASS'); checks++
  for (const handed_over_at_ms of [null, undefined, '1000500']) {
    const e = fixture(timing); e.message.handed_over_at_ms = handed_over_at_ms
    assert.equal(idleWakeVerdicts(e).sendToHandoverMs, null)
    assert.equal(idleWakeVerdicts(e).wake, 'FAIL'); checks++
  }
  for (const mutate of [
    (e: IdleWakeEvidence) => { e.lookup.result.reason = 'handed_over_not_proven' },
    (e: IdleWakeEvidence) => { e.message.handed_over_at_ms = at + 10_001 },
    (e: IdleWakeEvidence) => { e.lookup.result.request_id = 'foreign' },
    (e: IdleWakeEvidence) => { e.lookup.result.forced = true },
    (e: IdleWakeEvidence) => { e.trail.pop() },
    (e: IdleWakeEvidence) => { e.calls.push(e.calls[0]!) },
    (e: IdleWakeEvidence) => { e.row = { ...e.row, session_id: 'replacement' } },
    ...['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolBatch',
      'Notification', 'Stop', 'StopFailure', 'SessionEnd', 'SubagentStop', 'PreCompact', 'PostCompact',
      'PermissionRequest', 'FutureReadinessHook'].map(event_name =>
      (e: IdleWakeEvidence) => { e.trail.push({ event: 'ad.hook.fired', event_name, instance_id: instance,
        session_id: 'session', ts: new Date(at + 10).toISOString() }) }),
    ...['ad.spawn.state_transition', 'ad.resume.observed'].map(event =>
      (e: IdleWakeEvidence) => { e.trail.push({ event, instance_id: instance, ts: new Date(at + 10).toISOString() }) }),
    (e: IdleWakeEvidence) => { e.trail.push({ event: 'ad.hook.fired', event_name: 'Stop', instance_id: instance,
      session_id: 'session', ts: new Date(e.message.handed_over_at_ms).toISOString() }) },
    (e: IdleWakeEvidence) => { e.trail.push({ event: 'ad.hook.fired', event_name: 'Notification', instance_id: instance,
      session_id: 'session', ts: 'invalid' }) },
    (e: IdleWakeEvidence) => { e.calls.push({ at: at + 2, words: ['resume', '--instance-id', instance] }) },
  ]) {
    const e = fixture(timing); mutate(e); assert.equal(idleWakeVerdicts(e).wake, 'FAIL'); checks++
  }
  for (const event_name of ['UserPromptSubmit', 'Notification', 'Stop', 'StopFailure']) {
    const e = fixture(timing)
    e.trail.push({ event: 'ad.hook.fired', event_name, instance_id: instance, session_id: 'session',
      ts: new Date(e.message.handed_over_at_ms + 1).toISOString() })
    assert.equal(idleWakeVerdicts(e).wake, 'PASS'); checks++
  }
  const foreign = fixture(timing)
  foreign.trail.push({ event: 'ad.hook.fired', event_name: 'Stop', instance_id: instance,
    session_id: 'foreign-session', ts: new Date(at + 10).toISOString() })
  assert.equal(idleWakeVerdicts(foreign).wake, 'PASS'); checks++
  const held = fixture(timing)
  held.directory = 'setgid'; held.observedAt = at + 10_000
  held.message = { result_final: 0 }; held.journal.pop()
  Object.assign(held.lookup.result, { class: 'held', final: false, reason: 'readiness_unknown', wait: { reason: 'readiness_unknown' } })
  held.server = `[stamp] [slack] delivery-stuck: persona="${key}" (key=${key}) ts="${ts}" reason=covered-held age_ms=4000\n`
  const openSeq = 37
  held.slack = [{ event: 'api', method: 'conversations.open', label: key, seq: openSeq, status: 200, answer: 'ok' },
    { event: 'api', method: 'chat.postMessage', label: key, seq: openSeq + 1,
      channel: 'D0STUB' + String(openSeq).padStart(4, '0'),
      status: 200, answer: 'ok', text: '*Delivery stuck* cscb_idlewake readiness_unknown' }]
  const verdict = idleWakeVerdicts(held)
  assert.equal(verdict.wake, 'FAIL'); assert.equal(verdict.alert, 'PASS'); checks++
  for (const channel of ['D0IDLEWAKE', 'D0STUB' + String(openSeq + 1).padStart(4, '0')]) {
    const e = structuredClone(held); e.slack[1].channel = channel
    const wrongDestination = idleWakeVerdicts(e)
    assert.equal(wrongDestination.alert, 'FAIL')
    assert.deepEqual(wrongDestination.alertFailures, ['expected exactly one successful fake-Slack notice for this head'])
    checks++
  }
  for (const mutate of [
    (e: IdleWakeEvidence) => { e.server += e.server },
    (e: IdleWakeEvidence) => { e.slack.push(e.slack[1]) },
    (e: IdleWakeEvidence) => { e.server = '' },
    (e: IdleWakeEvidence) => { e.slack = [] },
    (e: IdleWakeEvidence) => { e.row = { ...e.row, state: 'working' } },
    (e: IdleWakeEvidence) => { e.server = e.server.replace(ts, 'foreign') },
  ]) {
    const e = structuredClone(held); mutate(e); assert.equal(idleWakeVerdicts(e).alert, 'FAIL'); checks++
  }
}
const log = (input: number) => `duplicates: 0\ntokens: ${JSON.stringify({ input, output: 0, cache_read: 0, cache_creation: 0 })}\n`
assert.equal(combineIdleWakeReports([log(1), log(0), log(1), log(0)]).complete, true); checks++
assert.equal(combineIdleWakeReports([log(1), '', log(1), log(0)]).complete, false); checks++
assert.equal(combineIdleWakeReports([log(1) + log(1), log(0), log(1), log(0)]).complete, false); checks++
assert.equal(combineIdleWakeReports([log(0), log(0), log(0), log(0)]).complete, false); checks++

const idle = { instance_id: instance, agent: 'claude', state: 'waiting', busy_send: 'covered',
  session_id: 'session', jsonl_path: '', transcript_status: 'never_written',
  confirmations: { state: { status: 'confirmed', source: 'agent_event', reason: null } },
  delivery: { held_count: 0, handover_count: 0, awaiting_turn_start: 0, startup_wait: null } }
assert.equal(idleWakeAdmissionFailure(idle, key), null); checks++
for (const [patch, reason] of [
  [{ instance_id: 'foreign' }, 'own-claude-row'], [{ state: 'working' }, 'AD-waiting'],
  [{ busy_send: 'not_covered' }, 'covered-launch'], [{ session_id: '' }, 'native-session'],
  [{ confirmations: { state: { status: 'unknown' } } }, 'confirmed-idle-state'],
  [{ delivery: { ...idle.delivery, held_count: 1 } }, 'empty-held-queue'],
  [{ delivery: { ...idle.delivery, handover_count: 1 } }, 'no-handover'],
  [{ delivery: { ...idle.delivery, awaiting_turn_start: 1 } }, 'no-awaiting-turn'],
  [{ delivery: { ...idle.delivery, startup_wait: {} } }, 'no-startup-wait'],
] as const) {
  assert.equal(idleWakeAdmissionFailure({ ...idle, ...patch }, key), reason); checks++
}

// Actual read-only SQLite, not an AD client/process: prepare a WAL reader
// before the launch-side writer exists, keep it across that writer's lifetime,
// and require live metadata visibility without opening/retrying the reader.
const root = mkdtempSync(join(tmpdir(), 'idle-wake-records-'))
try {
  mkdirSync(join(root, 'state'))
  const path = join(root, 'state', 'state.db'), setup = new Database(path)
  setup.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE busy_send_messages (message_id TEXT, instance_id TEXT, result_class TEXT,
      result_final INTEGER, result_reason TEXT, bound_launch_token TEXT, bound_session_id TEXT,
      handed_over_at_ms INTEGER, final_at_ms INTEGER);
    CREATE TABLE busy_send_results (message_id TEXT, caller_uuid TEXT, delivery_request_id TEXT);`)
  setup.close()
  const records = openIdleWakeRecords(path)
  try {
    assert.equal(records.get('caller', 'request'), null); checks++
    const launch = new Database(path)
    launch.exec(`INSERT INTO busy_send_messages VALUES ('m', 'cscb_idlewake', 'held', 0,
      'readiness_unknown', NULL, NULL, NULL, NULL);
      INSERT INTO busy_send_results VALUES ('m', 'caller', 'request');`)
    assert.equal(idleWakeElapsed(records.get('caller', 'request'), { at }), null); checks++
    launch.query(`UPDATE busy_send_messages SET result_final=1, result_class='sent_unconfirmed',
      result_reason='wait_turn_raced', handed_over_at_ms=?, final_at_ms=?`).run(at + 640, at + 640)
    launch.close()
    assert.equal(idleWakeElapsed(records.get('caller', 'request'), { at }), 640); checks++
    const readonly = new Database(path, { readonly: true })
    try { assert.throws(() => readonly.exec('DELETE FROM busy_send_results')); checks++ }
    finally { readonly.close() }
  } finally { records.close() }
  // A missing reader/schema precondition must fail before any launch/send.
  const incomplete = new Database(join(root, 'incomplete.db')); incomplete.close()
  assert.throws(() => openIdleWakeRecords(join(root, 'incomplete.db'))); checks++
} finally { rmSync(root, { recursive: true, force: true }) }

// Execute the actual shell's startup/DM segment against inert boundaries.
// FIFOs force the reader and idle-row checks to finish after the shell has
// started waiting: no lucky scheduling, wall-clock sleeps or repeated sends.
const shell = readFileSync(join(import.meta.dir, 'test-108-fmk-real-idle-wake.sh'), 'utf8')
const segment = shell.slice(shell.indexOf('\nreal_start_stub\n') + 1,
  shell.indexOf('\n# Only record reads follow'))
for (const failPrecondition of ['none', 'reader', 'timer', 'idle']) {
  const scratch = mkdtempSync(join(tmpdir(), 'idle-wake-barrier-'))
  try {
    const fifos = ['ready', 'launch', 'done'].map(name => join(scratch, name))
    const fifo = spawnSync('mkfifo', fifos, { env: hostSafeChildEnv(scratch, { tools: ['mkfifo'] }), timeout: 5000, encoding: 'utf8' })
    assert.equal(fifo.status, 0)
    const script = `set -euo pipefail
TEST_NAME=test-108-fmk-real-idle-wake
SCENARIO_ROOT="$HOME"
REAL_KEY=idlewake REAL_LABEL=idlewake TIMING=next_step DIRECTORY=pristine IDLE_WAKE=/inert
real_start_stub() { :; }
track_pid() { :; }
fail() { printf '%s\\n' "$1" >&2; exit 1; }
date() { printf '1000.123456\\n'; }
start_server() { [[ -s "$HOME/idle-reader-ready.json" ]]; printf 'server\\n' >> "$HOME/order"; }
expect_one_overrides_line() {
    [[ "$*" == 'idle wake 0 15' ]]
    printf 'timer-checked\\n' >> "$HOME/order"
    [[ "$FAIL_PRECONDITION" != timer ]] || fail 'TEST TIMER OVERRIDES ACTIVE precondition failed'
}
real_wait_launch() { printf 'AD-launch\\n' >> "$HOME/order"; }
real_dm() {
    [[ -s "$HOME/idle-ready.json" ]]
    printf 'DM\\n' >> "$HOME/order"
    printf 'done\\n' > "$HOME/done"
    wait "$OBSERVER_PID"
}
bun() {
    printf 'reader\\n' >> "$HOME/order"
    if [[ "$FAIL_PRECONDITION" == reader ]]; then
        printf '{}\\n' > "$HOME/idle-precondition-failure.json"
        printf 'FAIL: idle wake precondition=AD-metadata-reader-and-schema code=SQLITE_BUSY\\n'
        printf 'ready\\n' > "$HOME/ready"
        read -r signal < "$HOME/done"
        return
    fi
    printf '{}\\n' > "$HOME/idle-reader-ready.json"
    printf 'ready\\n' > "$HOME/ready"
    read -r signal < "$HOME/launch"
    [[ -s "$HOME/idle-launch-ready" ]]
    printf 'fresh-idle-check\\n' >> "$HOME/order"
    if [[ "$FAIL_PRECONDITION" == idle ]]; then
        printf '{}\\n' > "$HOME/idle-precondition-failure.json"
        printf 'FAIL: idle wake precondition=AD-waiting code=unclassified\\n'
    else
        printf '{}\\n' > "$HOME/idle-ready.json"
    fi
    printf 'ready\\n' > "$HOME/ready"
    read -r signal < "$HOME/done"
}
wait_until() {
    local marker="$4" signal
    if [[ "$marker" == idle-ready ]]; then printf 'launch\\n' > "$HOME/launch"; fi
    read -r signal < "$HOME/ready"
    "$3" "$marker"
}
trap '[[ -z "\${OBSERVER_PID:-}" ]] || kill "$OBSERVER_PID" 2>/dev/null || true' EXIT
` + segment
    const child = spawnSync('bash', ['-c', script], { env: hostSafeChildEnv(scratch, { tools: ['bash', 'cat'], extras: {
      FAIL_PRECONDITION: failPrecondition,
    } }), encoding: 'utf8', timeout: 5000 })
    assert.equal(child.error, undefined)
    assert.equal(child.status, failPrecondition === 'none' ? 0 : 1)
    assert.equal(readFileSync(join(scratch, 'order'), 'utf8'),
      failPrecondition === 'reader' ? 'reader\n' : failPrecondition === 'timer' ? 'reader\nserver\ntimer-checked\n'
        : 'reader\nserver\ntimer-checked\nAD-launch\nfresh-idle-check\n' + (failPrecondition === 'none' ? 'DM\n' : ''))
    if (failPrecondition === 'timer') assert.match(child.stderr, /TEST TIMER OVERRIDES ACTIVE precondition failed/)
    else if (failPrecondition !== 'none') assert.match(child.stdout,
      failPrecondition === 'reader' ? /precondition=AD-metadata-reader-and-schema/ : /precondition=AD-waiting/)
    checks++
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

// Optional read-only replay of retained baselines, including the four early
// failures. No debug/TUI text is parsed and no captured native state is opened.
const replayArgs = process.argv.slice(2)
for (let index = 0; index < replayArgs.length; index++) {
  // Only the approved notice-destination repair may change a saved verdict.
  // Ordinary positional directories still require unchanged wake/alert results.
  const repairAlerts = replayArgs[index] === '--repair-alerts'
  const directory = replayArgs[repairAlerts ? ++index : index]!
  assert(directory && !directory.startsWith('--'), 'missing replay directory')
  const paths = [...new Bun.Glob('sel-*/out/cscb-real-evidence/*/*/idle-baseline.json').scanSync({ cwd: directory })]
  assert.equal(paths.length, 24)
  for (const path of paths) {
    const baseline = JSON.parse(readFileSync(join(directory, path), 'utf8'))
    assert.equal(idleWakeAdmissionFailure(baseline.row, key), null); checks++
  }
  const evidencePaths = [...new Bun.Glob('sel-*/out/cscb-real-evidence/*/*/idle-evidence.json').scanSync({ cwd: directory })]
  assert(evidencePaths.length > 0)
  if (repairAlerts) assert.equal(evidencePaths.length, 24)
  let pristine = 0, setgid = 0, mutations = 0, unchanged = 0, repairedAlerts = 0
  for (const path of evidencePaths) {
    const evidence = JSON.parse(readFileSync(join(directory, path), 'utf8')) as IdleWakeEvidence
    const saved = JSON.parse(readFileSync(join(directory, path.replace('idle-evidence.json', 'idle-verdict.json')), 'utf8'))
    const result = idleWakeVerdicts(evidence)
    assert.equal(result.wake, saved.wake)
    assert.deepEqual(result.wakeFailures, saved.wakeFailures)
    if (repairAlerts && evidence.directory === 'setgid') {
      assert.equal(saved.alert, 'FAIL')
      assert.deepEqual(saved.alertFailures, ['expected exactly one successful fake-Slack notice for this head'])
      assert.equal(result.alert, 'PASS'); assert.deepEqual(result.alertFailures, [])
      assert.deepEqual({ ...result, alert: saved.alert, alertFailures: saved.alertFailures }, saved)
      repairedAlerts++
    } else {
      assert.deepEqual({ wake: result.wake, alert: result.alert }, { wake: saved.wake, alert: saved.alert })
      unchanged++
    }
    if (evidence.directory === 'pristine') {
      assert.equal(result.wake, 'PASS'); pristine++
      const submitted = evidence.journal.find(r => r.kind === 'submitted')
      for (const event_name of ['Notification', 'Stop', 'StopFailure', 'FutureReadinessHook']) {
        const mutated = structuredClone(evidence)
        mutated.trail.push({ event: 'ad.hook.fired', event_name, instance_id: evidence.row.instance_id,
          session_id: evidence.row.session_id, ts: new Date(submitted.at + 10).toISOString() })
        assert.equal(idleWakeVerdicts(mutated).wake, 'FAIL'); mutations++; checks++
      }
    } else {
      assert.equal(evidence.directory, 'setgid')
      assert.equal(result.wake, 'FAIL'); assert.equal(result.alert, repairAlerts ? 'PASS' : 'FAIL'); setgid++
    }
    checks++
  }
  if (repairAlerts) { assert.equal(pristine, 12); assert.equal(setgid, 12) }
  console.log('recorded: idle wake offline replay ' + JSON.stringify({ records: evidencePaths.length,
    unchanged, repairedAlerts, pristinePass: pristine, setgidWakeFail: setgid,
    setgidAlertPass: repairAlerts ? setgid : 0, setgidAlertFail: repairAlerts ? 0 : setgid,
    rejectedMutations: mutations }))
}
console.log(`PASS: idle wake recorded-evidence controls (${checks})`)
