/** Unpaid controls for native covered observations; no native AD or tmux. */
import { beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { coveredHeadProof, coveredUnadmittedProof, coveredAbandonmentProof, assertUnrelatedTmuxUntouched } from './integration/fixtures/covered-regression-assertions.ts'
import { makeBusyHarness } from './test-helpers/busy-send.ts'
import { acceptedRecord, slackInput, seedQueue, makeQueue, readQueue } from './test-helpers/delivery-queue.ts'
import { cannedBusyResult, cannedDeliveryLookup } from './test-helpers/agent-director-stub.ts'
import { resolvePersonaConfig } from '../src/config.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

let held: any, completed: any, abandonment: any, quiet: any[], quietCompacted: any[]
async function seed() {
  const h = await makeBusyHarness()
  let result: any, params: any
  h.script.sendKeysFn = input => {
    params = input
    result = cannedBusyResult({ instance_id: 'cscb_alpha', session_id: h.row.session_id,
      caller_uuid: input.caller_uuid!, request_id: input.delivery_request_id! })
    return result
  }
  await h.step()
  const words = ['send-keys', ...Object.entries(params).flatMap(([k, v]) => v === undefined ? [] :
    [('--' + k.replaceAll('_', '-')) + (v === true ? '=true' : ''), ...(v === true ? [] : [String(v)])])]
  return { h, input: { journal: h.records(), calls: [{ at: 1000, words }], row: h.row,
    lookup: cannedDeliveryLookup(result), instance: h.row.instance_id, seq: h.seq } }
}
beforeAll(async () => {
  const first = await seed()
  try {
    held = structuredClone(first.input)
    // This observer's non-Final branch covers an issued Result only. A
    // genuinely Held copy has no Result session until issue (MI decision 8).
    held.lookup.result = { ...held.lookup.result, class: 'sent_unconfirmed', final: false, launch_token: 'native-launch' }
    const final = cannedBusyResult({ ...first.input.lookup.result, class: 'delivered_confirmed', final: true,
      launch_token: 'native-launch', evidence_kind: 'hook', wait: null, reason: 'fixture' })
    first.h.script.getDeliveryResult = cannedDeliveryLookup(final)
    await first.h.advance(1000)
    await first.h.step()
    completed = structuredClone({ ...first.input, journal: first.h.records(), lookup: cannedDeliveryLookup(final) })
    const quietRoot = mkdtempSync(join(process.env.HOME!, 'quiet-journal-'))
    // Replay the completed delivery before its optional first reminder
    // observation; the queue derives that fact and observes a waiting row.
    const q = await makeQueue(quietRoot, { now: () => 2000 })
    try {
      seedQueue(quietRoot, first.h.records().filter(r => r.kind !== 'reply-reminder').map(r => r.kind === 'accepted' && 'text' in r
        ? { ...acceptedRecord(r.seq, slackInput({ text: r.text }), r.received_at), item_id: r.item_id } : r))
      await q.observeReplyReminders('alpha', { ...first.h.row, state: 'waiting', delivery: { awaiting_turn_start: 0 } } as any,
        'fixture reminder', true, () => true)
      quiet = readQueue(quietRoot)
      await q.compact('alpha')
      quietCompacted = readQueue(quietRoot)
    } finally { await q.stop(); rmSync(quietRoot, { recursive: true, force: true }) }
  } finally { await first.h.cleanup() }
  const second = await seed()
  try {
    const history = structuredClone(second.h.records())
    expect(await second.h.queue.abandon('alpha', second.h.seq, 2000)).toBe('abandoned')
    abandonment = structuredClone({ ...second.input, journal: second.h.records(), history })
  } finally { await second.h.cleanup() }
})

const head = (f: any, final: boolean) => coveredHeadProof(f.journal, f.calls, f.row, f.lookup, f.instance, f.seq, final)
describe('covered native boundary observers', () => {
  test.each(['held', 'queued'])('unissued %s with omitted Result session belongs to the moved native oracle', kind => {
    const f = structuredClone(held)
    f.lookup.result.class = kind; f.lookup.result.launch_token = null
    delete f.lookup.result.session_id
    expect(() => head(f, false)).toThrow('unissued custody belongs to the native oracle')
  })
  test.each(['valid', 'found', 'no-fault', 'repeat', 'delivered', 'foreign-session', 'wrong-text'])(
    'local abandonment pre-admission proof is independent of native Held: %s', mode => {
      const f = structuredClone(held)
      f.calls[0].pid = '40'
      const faults = [{ at: 1001, pid: '40', words: ['send-keys', 'send_mode=steer_turn', 'unknown-untyped', '1'] }]
      if (mode === 'no-fault') faults.length = 0
      if (mode === 'repeat') f.calls.push(f.calls[0])
      if (mode === 'delivered') f.journal.push(completed.journal.find((r: any) => r.kind === 'delivered'))
      if (mode === 'foreign-session') f.row.session_id = 'foreign'
      if (mode === 'wrong-text') f.calls[0].words[f.calls[0].words.indexOf('--text') + 1] = 'wrong'
      const run = () => coveredUnadmittedProof(f.journal, f.calls, faults, f.row, mode === 'found' ? f.lookup : { lookup: 'unknown' }, f.instance, f.seq)
      if (mode === 'valid') expect(run().intent.seq).toBe(f.seq)
      else expect(run).toThrow()
    })
  test.each([false, true])('real production journal accepts its bound Final=%s boundary', final => {
    expect(head(structuredClone(final ? completed : held), final).intent.delivery_request_id).toBe(held.lookup.result.request_id)
  })
  test.each(['coverage', 'owner', 'caller', 'request', 'session', 'intent-owner', 'intent-session', 'final', 'keys', 'raw-option', 'text', 'no-intent',
    'extra-send', 'premature-delivery', 'foreign-receipt', 'foreign-launch', 'foreign-evidence'])(
    'rejects corrupt covered evidence: %s', mutation => {
      const final = ['foreign-receipt', 'foreign-launch', 'foreign-evidence'].includes(mutation)
      const f = structuredClone(final ? completed : held)
      if (mutation === 'coverage') f.row.busy_send = 'not_covered'
      if (mutation === 'owner') f.lookup.result.instance_id = 'foreign'
      if (mutation === 'caller') f.lookup.result.caller_uuid = 'foreign'
      if (mutation === 'request') f.lookup.result.request_id = 'foreign'
      if (mutation === 'session') f.lookup.result.session_id = 'foreign'
      if (mutation === 'intent-owner') f.journal.find((r: any) => r.kind === 'submitted').instance_id = 'foreign'
      if (mutation === 'intent-session') f.journal.find((r: any) => r.kind === 'submitted').session_id = 'foreign'
      if (mutation === 'final') f.lookup.result.final = true
      if (mutation === 'keys') f.calls[0].words = ['send-keys', '--instance-id', f.instance, '--key', 'Enter']
      if (mutation === 'raw-option') f.calls[0].words.push('--no-enter=false')
      if (mutation === 'text') f.calls[0].words[f.calls[0].words.indexOf('--text') + 1] = 'wrong bytes'
      if (mutation === 'no-intent') f.journal = f.journal.filter((r: any) => r.kind !== 'submitted')
      if (mutation === 'extra-send') f.calls.push(f.calls[0])
      if (mutation === 'premature-delivery') f.journal.push(completed.journal.find((r: any) => r.kind === 'delivered'))
      const delivered = f.journal.find((r: any) => r.kind === 'delivered')
      if (mutation === 'foreign-receipt') delivered.receipt.uuid = 'foreign'
      if (mutation === 'foreign-launch') delivered.ad.launch_token = 'foreign'
      if (mutation === 'foreign-evidence') delivered.ad.evidence_kind = 'foreign'
      expect(() => head(f, final)).toThrow()
    })
})

describe('MI B local abandonment observer', () => {
  const successorHash = createHash('sha256').update('independent successor').digest('hex')
  function copies(f: any, n: number) {
    const text = f.history.find((r: any) => r.kind === 'fixed').parts[0]
    return [{ instance_id: f.instance, session_id: f.row.session_id, command: 'covered-take-in', text_hash: successorHash },
      ...Array.from({ length: n }, () => ({ instance_id: f.instance, session_id: f.row.session_id,
        command: 'covered-take-in', text_hash: createHash('sha256').update(text).digest('hex') }))]
  }
  function proof(f: any, takes = copies(f, 0)) {
    return coveredAbandonmentProof(f.journal, f.history, f.calls, takes, f.instance, f.seq, f.row.session_id, successorHash)
  }
  test.each([0, 1])('permits %s retained AD copies without requiring arrival', n => {
    const f = structuredClone(abandonment)
    expect(proof(f, copies(f, n))).toEqual({ copies: n, retained: true, seq: f.seq })
  })
  test.each(['copies', 'text', 'missing-record', 'duplicate-record', 'false-delivered', 'resubmit', 'cancel', 'missing-successor', 'foreign-successor'])(
    'rejects abandonment guarantee violation: %s', mutation => {
      const f = structuredClone(abandonment), takes = copies(f, mutation === 'copies' ? 2 : 0)
      if (mutation === 'text') f.journal[0].text = 'lost original bytes'
      if (mutation === 'missing-record') f.journal = f.journal.filter((r: any) => r.kind !== 'abandoned')
      if (mutation === 'duplicate-record') f.journal.push(f.journal.find((r: any) => r.kind === 'abandoned'))
      if (mutation === 'false-delivered') f.journal.push(completed.journal.find((r: any) => r.kind === 'delivered'))
      if (mutation === 'resubmit') f.calls.push({ ...f.calls[0], at: 2001 })
      if (mutation === 'cancel') f.calls.push({ at: 2001, words: ['cancel-delivery', '--instance-id', f.instance] })
      if (mutation === 'missing-successor') takes.splice(0, 1)
      if (mutation === 'foreign-successor') takes[0]!.session_id = 'foreign'
      expect(() => proof(f, takes)).toThrow()
    })
})

test.each(['send-keys', 'kill-session', 'kill-pane', 'rename-session', 'respawn-pane'])('unrelated session rejects %s', verb => {
  const line = (command: string) => `call\t1\t2\t3\t?\t-S /private/socket ${command} -t =unrelated:0`
  expect(() => assertUnrelatedTmuxUntouched([line('display-message')], ['unrelated', '$3', '%4'])).not.toThrow()
  expect(() => assertUnrelatedTmuxUntouched([line(verb)], ['unrelated', '$3', '%4'])).toThrow()
})

const source = readFileSync(join(import.meta.dir, 'integration/lib/covered-regressions.sh'), 'utf8')
const scenarioSource = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
const scenarioFakeToken = scenarioSource.match(/^fake_token\(\) \{[\s\S]*?^\}/m)![0]
const helper = (name: string) => {
  const matches = [...source.matchAll(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'gm'))]
  expect(matches).toHaveLength(1); return matches[0]![0]
}
test.each(['valid', 'success', 'wrong-name', 'wrong-cause', 'no-signal', 'malformed', 'two-envelopes'])(
  'retained pause requires the exact native exit_uncertain envelope: %s', mode => {
    const home = mkdtempSync(join(process.env.HOME!, 'pause-envelope-'))
    try {
      const envelope = { err_name: mode === 'wrong-name' ? 'ErrInternal' : 'ErrSpawnNotPausable',
        err_details: { cause: mode === 'wrong-cause' ? 'budget_exhausted' : 'exit_uncertain', signal_sent: mode !== 'no-signal' } }
      writeFileSync(join(home, 'pause.rc'), mode === 'success' ? '0\n' : '1\n')
      writeFileSync(join(home, 'pause.out'), mode === 'two-envelopes' ? JSON.stringify(envelope) : '')
      writeFileSync(join(home, 'pause.err'), mode === 'malformed' ? 'unusable' : JSON.stringify(envelope))
      const run = spawnSync('bash', ['-c', `COV_DIR="$HOME"\n${helper('covered_regression_pause_refused')}\ncovered_regression_pause_refused`], {
        encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash', 'cat', 'jq'] }),
      })
      expect(run.status === 0).toBe(mode === 'valid')
      assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

test.each([false, true])('pre-cleanup retention copies actual custody/envelope evidence only after leak check: leak=%s', leak => {
  const home = mkdtempSync(join(process.env.HOME!, 'covered-retention-'))
  try {
    for (const [name, body] of Object.entries({ 'queue.jsonl': '{"kind":"submitted"}\n', 'lookup.json': '{"lookup":"unknown"}',
      'lookup.err': 'lookup failure', 'pause.rc': '1', 'pause.err': '{"err_name":"ErrSpawnNotPausable"}', 'held.err': 'actual failed clause' })) writeFileSync(join(home, name), body)
    const actual = helper('covered_regression_keep_evidence').replace('/test-results/\${TEST_NAME}-covered', '\${HOME}/retained')
    const run = spawnSync('bash', ['-c', `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }; fail() { exit 9; }
COV_DIR="$HOME"; COV_JOURNAL="$HOME/queue.jsonl"; TEST_NAME=owned
count_token_like() { printf '${leak ? 1 : 0}'; }
${actual}
covered_regression_keep_evidence`], { encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash', 'mkdir', 'cp', 'basename'] }) })
    expect(run.status).toBe(leak ? 9 : 0); expect(run.stderr).toBe('')
    if (leak) expect(() => readFileSync(join(home, 'retained/lookup.json'))).toThrow()
    else for (const name of ['queue.jsonl', 'lookup.json', 'lookup.err', 'pause.rc', 'pause.err', 'held.err']) {
      expect(readFileSync(join(home, 'retained', name), 'utf8')).toBe(readFileSync(join(home, name), 'utf8'))
    }
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['ready', 'compacted', 'working', 'turn-pending', 'held', 'handover', 'startup', 'open-item', 'reply-working'])(
  'actual quiescence predicates reject pending native/queue/reminder work: %s', mutation => {
    const root = mkdtempSync(join(process.env.HOME!, 'covered-quiet-'))
    try {
      const row: any = { busy_send: 'covered', state: 'waiting', delivery: { held_count: 0, handover_count: 0, awaiting_turn_start: 0, startup_wait: null } }
      let journal = structuredClone(mutation === 'compacted' ? quietCompacted : quiet)
      if (mutation === 'working') row.state = 'working'
      if (mutation === 'turn-pending') row.delivery.awaiting_turn_start = 1
      if (mutation === 'held') row.delivery.held_count = 1
      if (mutation === 'handover') row.delivery.handover_count = 1
      if (mutation === 'startup') row.delivery.startup_wait = { reason: 'pending' }
      if (mutation === 'open-item') journal = journal.filter((r: any) => r.kind !== 'delivered')
      if (mutation === 'reply-working') journal.find((r: any) => r.kind === 'reply-reminder').row_state = 'working'
      writeFileSync(join(root, 'row.json'), JSON.stringify(row))
      writeFileSync(join(root, 'journal'), journal.map((r: any) => JSON.stringify(r) + '\n').join(''))
      const result = spawnSync('bash', ['-c', `set -euo pipefail
COV_DIR="$HOME"; COV_JOURNAL="$HOME/journal"
covered_regression_row() { :; }
${helper('covered_regression_quiet')}
covered_regression_quiet '${completed.seq}'`], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'jq'] }) })
      expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(['ready', 'compacted'].includes(mutation) ? 0 : 1)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each([[0, 0, 0, false], [2, 0, 0, true], [2, 0, 3, false], [2, 4, 3, true]])(
  'rename uses the last ownership-latch event, including clearance: %j', (set, relatch, clear, expected) => {
    const root = mkdtempSync(join(process.env.HOME!, 'covered-latch-'))
    try {
      const result = spawnSync('bash', ['-c', `set -euo pipefail
last_log_line() { case "$1" in set) printf '${set}';; relatch) printf '${relatch}';; clear) printf '${clear}';; esac; }
${helper('covered_regression_rename_latched')}
covered_regression_rename_latched set relatch clear`], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(root, { tools: ['bash'] }) })
      expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(expected ? 0 : 1)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each([
  ['teardown', 'busy_send', 'at-once'], ['latch', 'none', 'at-once'], ['rename', 'typed', 'at-once'],
  ['current', 'none', 'displayed-states'], ['abandon', 'none', 'at-once'],
  ['held-idle-next_step', 'none', 'at-once'], ['held-idle-after_turn', 'none', 'at-once'],
])('actual covered setup preserves private config and delivery: %s', (name, peer, mode) => {
  const root = mkdtempSync(join(process.env.HOME!, 'covered-config-'))
  try {
    const code = `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }; fail() { printf '%s\\n' \"$1\" >&2; exit 1; }
${scenarioFakeToken}
SCENARIO_ROOT="$HOME"; SLACK_STATE_DIR="$HOME"; SCENARIO_TAG=unit; SCENARIO_PORT=3100; SCENARIO_FIXTURES="$HOME/fixtures"
TEST_TIMER_BLOCK='{"fixture":true}'; COV_IDLE_TIMER_BLOCK='{"delivery_stuck_after_ms":8000}'
server_pid() { :; }; persona_key() { printf '%s' "$1"; }; scenario_id() { printf 'C0UNIT'; }
make_workdir() { mkdir -p "$HOME/$1"; printf '%s' "$HOME/$1"; }
stub_mode() { printf '%s' "$2" > "$1/mode"; }
write_file() { cat > "$1"; }; track_pid() { :; }
on_before_cleanup() { [[ "$1" == covered_regression_keep_evidence ]]; }
bun() { [[ "$2" != personaInstanceId ]] || printf 'cscb_%s' "$3"; }
wait_for_file() { printf '{"api_url":"http://127.0.0.1:1234/api/"}' > "$1"; }
new_state_dir() { SLACK_STATE_DIR="$HOME/$1"; mkdir -p "$SLACK_STATE_DIR"; }
write_config() { cat > "$SLACK_STATE_DIR/config.json"; }
ad_shim_mark() { printf 0; }; covered_regression_start() { SERVER_PID=42; }
wait_membership_complete() { printf '%s\\n' "$1" >> "$HOME/memberships"; }
wait_until() { :; }; wait_for_log() { :; }; session_connected_match() { printf unused; }
covered_lifecycle_snapshot() { printf '{"session_id":"session","tmux_session_name":"native"}' > "$2"; }
covered_lifecycle_row_snapshot() { printf '{"instance_id":"peer"}' > "$2"; }
COV_CAPTURE_CALLED=0
covered_regression_capture_worker() { COV_CAPTURE_CALLED=$(( COV_CAPTURE_CALLED + 1 )); }
ad_capture() { AD_RC=0; AD_OUT="$HOME/row.json"; printf '{"instance_id":"%s"}' "$3" > "$AD_OUT"; }
${helper('covered_regression_setup')}
covered_regression_setup '${name}' '${peer}' '${mode}'
[[ "$COV_CAPTURE_CALLED" == '${['teardown', 'abandon'].includes(name) ? 1 : 0}' ]]
cat "$SLACK_STATE_DIR/config.json"
`
    const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 3000,
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'mkdir', 'cat', 'cp'] }) })
    expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    const config = JSON.parse(result.stdout)
    const control = JSON.parse(readFileSync(join(root, 'covered-evidence-' + name, 'slack/control.json'), 'utf8'))
    const memberships = readFileSync(join(root, 'memberships'), 'utf8').trim().split('\n')
    expect(memberships).toEqual(config.personas.map((p: any) => p.name))
    for (let i = 0; i < config.personas.length; i++) {
      expect(control.tokens[i].memberships).toEqual(config.personas[i].channels.map((c: any) => c.id))
      expect(control.tokens[i].label).toMatch(/^[A-Za-z0-9]+$/)
      expect(control.tokens[i].suffix).toBe(control.tokens[i].label)
    }
    if (peer !== 'none') {
      const resolved = resolvePersonaConfig(config, root, root)
      assertNoLeak({ resolved, control, stdout: result.stdout, stderr: result.stderr })
      const keys = config.personas.map((p: any) => p.name.toLowerCase())
      expect(keys[0].startsWith(keys[1]) || keys[1].startsWith(keys[0])).toBe(false)
      const oldPrefix = structuredClone(config)
      oldPrefix.personas[1].name = oldPrefix.personas[0].name + 'peer'
      expect(() => resolvePersonaConfig(oldPrefix, root, root)).toThrow()
    }
    expect(config.personas.map((p: any) => p.agent_delivery)).toEqual(peer === 'none' ? ['busy_send'] : ['busy_send', peer])
    expect(config.personas.every((p: any) => p.working_directory.startsWith(root + '/') && p.claude_config_dir.startsWith(root + '/'))).toBe(true)
    expect(config.health_check_interval).toBe(0); expect(config.exit_timeout).toBe(0)
    expect(config.stop_hook_bootstrap).toBe(name === 'abandon')
    expect(config.test_timer_overrides).toEqual(name === 'latch' ? { fixture: true } :
      name.startsWith('held-idle-') ? { delivery_stuck_after_ms: 8000 } : undefined)
    expect(config.personas[0].busy_send_timing).toBe(name.startsWith('held-idle-') ? name.slice('held-idle-'.length) : undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('covered Test 21 does not write any AD timer setting', () => {
  expect(helper('covered_regression_teardown')).not.toMatch(/write_ad_settings|settings-write|timeout_seconds|test_timer_overrides/)
  // The actual teardown setup's config is exercised above; the only optional
  // test timer block in the common setup belongs to the existing latch case.
  expect(helper('covered_regression_setup')).not.toMatch(/write_ad_settings|timeout_seconds/)
})

test.each(['owned', 'missing-recorded-start', 'conflicting-recorded-pane', 'wrong-recorded-session',
  'foreign-pid', 'changed-start', 'missing-identity', 'changed-record', 'unverified', 'conflicting',
  'wrong-session', 'wrong-pane', 'foreign-owner', 'foreign-process', 'stop-error', 'assertion-error',
  'row-read-error', 'row-changed-after-stop', 'start-changed-after-stop'])(
  'actual suspension/release uses the established private launch identity: %s', mutation => {
    const root = mkdtempSync(join(process.env.HOME!, 'covered-signal-'))
    try {
      const recorded = { instance_id: 'cscb_owned', session_id: 'native-session', tmux_session_name: 'private-worker',
        launch_token: '1234567890abcdef', pid: 420, proc_starttime: 101, pane_id: '%7', pane_pid: 420, pane_starttime: 101 }
      const row = { instance_id: recorded.instance_id, session_id: recorded.session_id, state: 'waiting', busy_send: 'covered',
        process_liveness: 'alive', pid: recorded.pid }
      const mutant: any = structuredClone(row), changed = { ...recorded, pid: 421 }
      if (mutation === 'foreign-pid') mutant.pid = 421
      if (mutation === 'unverified') mutant.process_liveness = 'unknown'
      if (mutation === 'conflicting') mutant.liveness_note = 'provenance_conflict'
      if (mutation === 'wrong-session' || mutation === 'row-changed-after-stop') mutant.session_id = 'foreign'
      writeFileSync(join(root, 'row.json'), JSON.stringify(row))
      writeFileSync(join(root, 'mutant-row.json'), JSON.stringify(mutant))
      const initial: any = structuredClone(recorded)
      if (mutation === 'missing-recorded-start') initial.proc_starttime = null
      if (mutation === 'conflicting-recorded-pane') initial.pane_pid = 421
      if (mutation === 'wrong-recorded-session') initial.session_id = 'foreign'
      writeFileSync(join(root, 'current.json'), JSON.stringify([initial]))
      writeFileSync(join(root, 'changed.json'), JSON.stringify([changed]))
      writeFileSync(join(root, 'start'), '101')
      const before = ['foreign-pid', 'unverified', 'conflicting', 'wrong-session'].includes(mutation)
        ? 'cp "$HOME/mutant-row.json" "$HOME/row.json"'
        : mutation === 'changed-start' ? 'printf 102 > "$HOME/start"'
        : mutation === 'changed-record' ? 'cp "$HOME/changed.json" "$HOME/current.json"'
        : mutation === 'missing-identity' ? 'rm "$COV_DIR/worker-identity.json"'
        : mutation === 'wrong-pane' ? 'PANE=%8'
        : mutation === 'foreign-owner' ? 'OWNER=foreign'
        : mutation === 'foreign-process' ? 'PROCESS_OWNED=0' : ':'
      const after = mutation === 'row-read-error' ? 'AD_FAIL=1; ad_capture get; (( AD_RC == 0 )) || fail later-read'
        : mutation === 'assertion-error' ? 'fail later-assertion'
        : mutation === 'row-changed-after-stop' ? 'cp "$HOME/mutant-row.json" "$HOME/row.json"; fail changed-row'
        : mutation === 'start-changed-after-stop' ? 'printf 102 > "$HOME/start"; fail changed-process'
        : 'covered_regression_release_worker'
      const child = spawnSync('bash', ['-c', `set -euo pipefail
require_ci_image() { :; }; require_scenario_home() { :; }; _scenario_tmux_check() { :; }; _scenario_check_instance_id() { :; }
fail() { printf '%s' "$*" > "$HOME/failure"; exit 7; }
COV_DIR="$HOME"; COV_WORK="$HOME/work"; COV_ID=cscb_owned; COV_SESSION=native-session; COV_NATIVE_SESSION=private-worker
PANE=%7; OWNER='ad1 1234567890abcdef $3 cscb_owned abcdef1234567890'; PROCESS_OWNED=1; AD_FAIL=0
ad_store_id() { printf abcdef1234567890; }
_scenario_store_read() { cat "$HOME/current.json"; }
_scenario_proc_starttime() { [[ "$1" == 420 ]] && cat "$HOME/start"; }
_scenario_tmux() {
  if [[ "$1" == list-panes ]]; then printf '$3 private-worker %s 420\\n' "$PANE"
  elif [[ "\${*: -1}" == @ad_owner ]]; then printf '%s' "$OWNER"
  else printf '1234567890abcdef %%7'; fi
}
${scenarioSource.match(/^ad_capture_retry\(\) \{[\s\S]*?^\}/m)![0]}
ad_capture() { AD_RC="$AD_FAIL"; AD_OUT="$HOME/row.json"; }
on_before_cleanup() { HOOK="$1"; }
kill() { printf '%s %s\\n' "$1" "$2"; [[ "$1" != -STOP || '${mutation}' != stop-error ]]; }
${['covered_regression_capture_worker', 'covered_regression_worker_matches', 'covered_regression_suspend_worker', 'covered_regression_release_worker'].map(helper).join('\n')}
covered_regression_process_owned() { [[ "$1" == 420 && "$PROCESS_OWNED" == 1 ]]; }
trap 'rc=$?; if [[ -n "\${HOOK:-}" ]]; then "$HOOK"; fi; exit "$rc"' EXIT
covered_regression_capture_worker || fail baseline
${before}
covered_regression_suspend_worker
${after}`], { encoding: 'utf8', timeout: 3000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'cat', 'cp', 'rm'] }) })
      const stopped = ['owned', 'stop-error', 'assertion-error', 'row-read-error', 'row-changed-after-stop', 'start-changed-after-stop'].includes(mutation)
      expect(child.error).toBeUndefined(); expect(child.stderr).toBe('')
      expect(child.status).toBe(mutation === 'owned' ? 0 : 7)
      const failure: Record<string, string> = {
        'missing-recorded-start': 'baseline', 'conflicting-recorded-pane': 'baseline', 'wrong-recorded-session': 'baseline',
        'foreign-pid': 'covered fixture row names a foreign process',
        'changed-start': 'covered fixture worker/pane ownership is not verified',
        'missing-identity': 'covered fixture has no established launch identity',
        'changed-record': 'covered fixture launch identity changed before suspension',
        unverified: 'covered fixture refuses to suspend an unverified worker',
        conflicting: 'covered fixture refuses to suspend an unverified worker',
        'wrong-session': 'covered fixture refuses to suspend an unverified worker',
        'wrong-pane': 'covered fixture worker/pane ownership is not verified',
        'foreign-owner': 'covered fixture worker/pane ownership is not verified',
        'foreign-process': 'covered fixture worker/pane ownership is not verified',
        'stop-error': 'covered fixture could not suspend its own worker', 'assertion-error': 'later-assertion',
        'row-read-error': 'later-read', 'row-changed-after-stop': 'changed-row', 'start-changed-after-stop': 'changed-process',
      }
      if (mutation !== 'owned') expect(readFileSync(join(root, 'failure'), 'utf8')).toBe(failure[mutation]!)
      expect(child.stdout.trim().split('\n').filter(Boolean)).toEqual(!stopped ? []
        : mutation === 'start-changed-after-stop' ? ['-STOP 420'] : ['-STOP 420', '-CONT 420'])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test.each(['empty', 'held', 'resume-next', 'kill-next', 'delete-next', 'foreign-caller', 'early-read', 'cleared', 'cleared-late'])(
  'actual rename hold requires its own completed rechecks despite connected peer: %s', mutation => {
    const root = mkdtempSync(join(process.env.HOME!, 'covered-hold-'))
    try {
      const child = spawnSync('bash', ['-c', `set -euo pipefail
fail() { exit 7; }
COV_ID=owned; COV_KEY=owned; COV_NAME=owned; COV_DIR="$HOME"; SERVER_PID=42
COV_HOLD_MARK=10; COV_HOLD_ROUNDS=0; COV_HOLD_ROUND_HEAD=round; COV_HOLD_OUTCOME=''
RECHECK_MS=120000; SETTLE_S=3; TICK=0; LATCH_CHECKS=0
covered_regression_rename_latched() {
  LATCH_CHECKS=$(( LATCH_CHECKS + 1 ))
  [[ '${mutation}' != cleared || "$TICK" == 0 ]] && [[ '${mutation}' != cleared-late || "$LATCH_CHECKS" -lt 3 ]]
}
count_log() { if [[ '${mutation}' == empty ]]; then printf 0; else printf '%s' "$TICK"; fi; }
window_calls() {
  WIN_VERBS=(); WIN_PPIDS=(); WIN_US=()
  [[ '${mutation}' != empty ]] || return 0
  WIN_VERBS=(status); WIN_PPIDS=(42); WIN_US=(1000000)
  if (( TICK >= 2 )); then
    WIN_VERBS+=(status); WIN_PPIDS+=(42); WIN_US+=(121000000)
    case '${mutation}' in resume-next) WIN_VERBS[1]=resume;; kill-next) WIN_VERBS[1]=kill;; delete-next) WIN_VERBS[1]=delete;;
      foreign-caller) WIN_PPIDS[1]=99;; early-read) WIN_US[1]=2000000;; esac
  fi
}
${helper('covered_regression_hold_observed')}
${helper('covered_regression_rename_recovered')}
wait_until() { printf 'OWN_READY\\n'; }
wait_for_count() { printf 'OWN_MCP\\n'; }
session_connected_match() { printf own; }
covered_lifecycle_snapshot() { printf 'OWN_SNAPSHOT\\n'; }
covered_lifecycle_assert() { printf 'FULL_VERIFIED_RECOVERY\\n'; }
# The peer was already up before the observation window; it is no proof of a target recheck.
PEER_CONNECTIONS=2
rc=1
for TICK in 1 2; do if covered_regression_hold_observed set relatch clear; then rc=0; break; fi; done
(( rc == 0 )) || exit 9
if [[ "$COV_HOLD_OUTCOME" == recovered ]]; then covered_regression_rename_recovered; else printf 'HELD_TWO_ROUNDS\\n'; fi`], {
        encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(root, { tools: ['bash'] }),
      })
      expect(child.error).toBeUndefined(); expect(child.stderr).toBe('')
      expect(child.status).toBe(mutation === 'empty' ? 9 : ['held', 'cleared', 'cleared-late'].includes(mutation) ? 0 : 7)
      expect(child.stdout).toBe(mutation === 'held' ? 'HELD_TWO_ROUNDS\n' : ['cleared', 'cleared-late'].includes(mutation)
        ? 'OWN_READY\nOWN_MCP\nOWN_SNAPSHOT\nFULL_VERIFIED_RECOVERY\n' : '')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })


// Execute the shell's actual jq programs: a weakened predicate must fail these
// controls, rather than being hidden by a second implementation of the oracle.
test.each(['valid', 'missing-intent', 'missing-successor', 'duplicate-intent', 'same-pair', 'head-delivered', 'successor-delivered', 'typed'])('covered idle queue predicate: %s', mode => {
  const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-queue-'))
  try {
    const journal = [{ seq: 1, kind: 'submitted', caller_uuid: 'caller', delivery_request_id: 'head' },
      { seq: 2, kind: 'submitted', caller_uuid: 'caller', delivery_request_id: 'next' }]
    if (mode === 'missing-intent') journal.shift()
    if (mode === 'missing-successor') journal.pop()
    if (mode === 'duplicate-intent') journal.push({ ...journal[0]! })
    if (mode === 'same-pair') journal[1]!.delivery_request_id = 'head'
    if (mode.endsWith('delivered')) journal.push({ ...journal[0]!, seq: mode === 'head-delivered' ? 1 : 2, kind: 'delivered' })
    if (mode === 'typed') journal.push({ ...journal[0]!, kind: 'sent' })
    const successor = join(home, 'next.json')
    writeFileSync(successor, '{"seq":2}')
    const program = helper('covered_regression_held_idle').match(/jq -es --argjson seq [\s\S]*?'([\s\S]*?)'\s*\\\n\s*"\$\{COV_JOURNAL\}"/)![1]
    const run = spawnSync('jq', ['-es', '--argjson', 'seq', '1', '--slurpfile', 'successor', successor, program], {
      input: journal.map(row => JSON.stringify(row)).join('\n'), encoding: 'utf8',
      env: hostSafeChildEnv(home, { tools: ['jq'] }),
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(mode === 'valid' ? 0 : 1)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['valid', 'one-message', 'extra-message', 'missing-pair', 'foreign-pair', 'foreign-instance', 'malformed', 'final', 'wrong-wait'])('covered idle custody predicate: %s', mode => {
  const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-custody-'))
  try {
    const journal = ['head', 'next'].map((request, i) => ({ kind: 'submitted', seq: i + 1, caller_uuid: 'caller', delivery_request_id: request }))
    const pairs = Object.fromEntries(journal.map(intent => [JSON.stringify([intent.caller_uuid, intent.delivery_request_id]), {
      instance_id: 'cscb_owned', result: { caller_uuid: intent.caller_uuid, request_id: intent.delivery_request_id,
        instance_id: mode === 'foreign-instance' ? 'foreign' : 'cscb_owned', class: 'held', final: mode === 'final', reason: 'readiness_unknown',
        wait: { reason: mode === 'wrong-wait' ? 'turn_running' : 'readiness_unknown' } },
    }]))
    if (mode === 'missing-pair') delete pairs[JSON.stringify(['caller', 'next'])]
    if (mode === 'foreign-pair') pairs[JSON.stringify(['caller', 'next'])]!.result.request_id = 'foreign'
    if (mode === 'malformed') delete (pairs[JSON.stringify(['caller', 'next'])]!.result as any).wait
    writeFileSync(join(home, 'journal.jsonl'), journal.map(r => JSON.stringify(r)).join('\n') + '\n')
    const config = { message_count: mode === 'one-message' ? 1 : mode === 'extra-message' ? 3 : 2, pairs }
    const program = helper('covered_regression_held_idle').match(/jq -e --slurpfile journal [^\n]*'(\.message_count[\s\S]*?)' "\$\{control\}"/)![1]
    const run = spawnSync('jq', ['-e', '--slurpfile', 'journal', join(home, 'journal.jsonl'), '--arg', 'id', 'cscb_owned', program], {
      input: JSON.stringify(config), encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['jq'] }) })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(mode === 'valid' ? 0 : 1)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each([0, 1, 2])('covered idle observer requires the actual lookup count: %s', count => {
  const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-polls-'))
  try {
    writeFileSync(join(home, 'control.json'), JSON.stringify({ lookup_count: count }))
    const run = spawnSync('bash', ['-c', `${helper('covered_regression_idle_polled')}\ncovered_regression_idle_polled "$HOME/control.json" 2`], {
      encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash', 'jq'] }),
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(count === 2 ? 0 : 1)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['own', 'wrong-method', 'wrong-label', 'wrong-channel', 'other-notice', 'duplicate'])('covered idle Slack observer: %s', mode => {
  const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-slack-'))
  try {
    const post = { event: 'api', method: mode === 'wrong-method' ? 'chat.update' : 'chat.postMessage',
      label: mode === 'wrong-label' ? 'other' : 'own', channel: mode === 'wrong-channel' ? 'OTHER' : 'CHANNEL',
      text: mode === 'other-notice' ? 'another notice' : 'fixture notice head: body' }
    writeFileSync(join(home, 'slack.jsonl'), JSON.stringify(post) + '\n' + (mode === 'duplicate' ? JSON.stringify(post) + '\n' : ''))
    const run = spawnSync('bash', ['-c', `COV_LABEL=own; COV_CHANNEL=CHANNEL; COV_IDLE_NOTICE_HEAD="fixture notice head: "; COV_SLACK_RECORD="$HOME/slack.jsonl"\n${helper('covered_regression_idle_notice_count')}\ncovered_regression_idle_notice_count`], {
      encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash', 'jq'] }),
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(Number(run.stdout.trim())).toBe(mode === 'own' ? 1 : mode === 'duplicate' ? 2 : 0)
  } finally { rmSync(home, { recursive: true, force: true }) }
})


test.each(['pass', 'setup-next', 'assert-next', 'alert-next', 'setup-after', 'both'])(
  'actual Test 42 orchestration reports both isolated timing legs after %s', mode => {
    const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-orchestration-'))
    try {
      writeFileSync(join(home, 'mode'), mode)
      let script = readFileSync(join(import.meta.dir, 'integration/test-42-fmk-displayed-current.sh'), 'utf8')
      const scenarioBoundary = `
require_ci_image() { :; }; require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$1" >&2; exit 1; }
assert_no_server_tmux() { :; }; assert_no_cscb_include_finished() { :; }; assert_no_cscb_delete() { :; }
`
      const coveredBoundary = `
${helper('covered_regression_run_idle_timings')}
run_covered_regression() {
    if [[ "$1" == current-state ]]; then printf 'current-state\\n' >> "$HOME/trace"; return 0; fi
    local fault
    timing="\${1#held-idle-}"
    fault="$(< "$HOME/mode")"
    trap 'rc=$?; printf "%s:%s\\n" "$timing" "$rc" >> "$HOME/cleanups"; exit "$rc"' EXIT
    printf '%s:start\\n' "$timing" >> "$HOME/trace"
    if [[ "$fault" == setup-next && "$timing" == next_step ]] || [[ "$fault" == setup-after && "$timing" == after_turn ]]; then
        fail 'inert setup failed'
    fi
    printf '%s:setup\\n' "$timing" >> "$HOME/trace"
    if [[ "$fault" == both ]] || [[ "$fault" == assert-next && "$timing" == next_step ]]; then
        false # This must stop this child: its errexit cannot be suppressed.
    fi
    if [[ "$fault" == alert-next && "$timing" == next_step ]]; then COV_IDLE_FAILURES=' next_step'; fi
    printf '%s:asserted\\n' "$timing" >> "$HOME/trace"
}
`
      // Replace every native boundary before writing/executing the copy. Only
      // the real script's dispatch and process-status loop execute on the host.
      for (const [name, replacement] of [['scenario.sh', scenarioBoundary],
        ['displayed-states.sh', 'run_displayed_states() { printf "typed\\n" >> "$HOME/trace"; }'],
        ['covered-regressions.sh', coveredBoundary]]) {
        const line = 'source "$(dirname "$0")/lib/' + name + '"'
        expect(script).toContain(line)
        script = script.replaceAll(line, replacement)
      }
      expect(script).not.toMatch(/^source /m)
      const path = join(home, 'test-42-control.sh')
      writeFileSync(path, script)
      const run = spawnSync('bash', [path], { encoding: 'utf8', timeout: 1000,
        env: hostSafeChildEnv(home, { tools: ['bash', 'jq'] }) })
      assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
      expect(run.error).toBeUndefined()
      expect(run.status).toBe(mode === 'pass' ? 0 : 1)
      const first = ['setup-next', 'assert-next', 'alert-next', 'both'].includes(mode) ? 1 : 0
      const second = ['setup-after', 'both'].includes(mode) ? 1 : 0
      expect(run.stdout).toContain(`recorded: covered idle leg result timing=next_step exit=${first}`)
      expect(run.stdout).toContain(`recorded: covered idle leg result timing=after_turn exit=${second}`)
      expect(readFileSync(join(home, 'cleanups'), 'utf8').trim().split('\n')).toEqual([`next_step:${first}`, `after_turn:${second}`])
      const trace = readFileSync(join(home, 'trace'), 'utf8').trim().split('\n')
      expect(trace.filter(line => line === 'typed')).toHaveLength(1)
      expect(trace.filter(line => line === 'current-state')).toHaveLength(1)
      expect(trace).toContain('next_step:start')
      expect(trace).toContain('after_turn:start')
      if (mode === 'assert-next' || mode === 'both') expect(trace).not.toContain('next_step:asserted')
      if (mode === 'setup-next') expect(trace).not.toContain('next_step:setup')
      if (second === 0) expect(trace).toContain('after_turn:asserted')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })


test.each(['explicit', 'bare', 'false', 'duplicate', 'text-only', 'none', 'two-sends', 'missing-successor', 'foreign-pair'])(
  'image wire observer requires two exact Pairs with native confirmations: %s', mode => {
    const home = mkdtempSync(join(process.env.HOME!, 'covered-idle-wire-'))
    try {
      writeFileSync(join(home, 'journal.jsonl'), ['head', 'next'].map(request => JSON.stringify({ kind: 'submitted', caller_uuid: 'caller', delivery_request_id: request })).join('\n') + '\n')
      const decode = scenarioSource.match(/^_scenario_eval_words\(\) \{[\s\S]*?^\}/m)![0]
      const code = `set -euo pipefail
mode="$1"
require_ci_image() { :; }; require_scenario_home() { :; }
fail() { printf 'FAIL: %s\\n' "$1" >&2; exit 1; }
ad_cscb_calls() {
    [[ "$mode" != none ]] || return 0
    local words argv=(--instance-id own --text head --send-mode steer_turn --caller-uuid caller --delivery-request-id head)
    case "$mode" in
        explicit|two-sends|missing-successor|foreign-pair) argv+=(--confirmed-delivery=true) ;;
        bare) argv+=(--confirmed-delivery) ;;
        false) argv+=(--confirmed-delivery=false) ;;
        duplicate) argv+=(--confirmed-delivery=true --confirmed-delivery=true) ;;
        text-only) argv=(--instance-id own --text --confirmed-delivery=true --send-mode steer_turn) ;;
    esac
    printf -v words '%q ' "\${argv[@]}"
    printf '1\\t1.0\\t123\\tget\\town\\t--instance-id own\\n'
    printf '2\\t2.0\\t123\\tsend-keys\\town\\t%s\\n' "\${words% }"
    if [[ "$mode" != missing-successor ]]; then
        if [[ "$mode" != two-sends ]]; then argv[9]=next; fi
        if [[ "$mode" == foreign-pair ]]; then argv[9]=foreign; fi
        printf -v words '%q ' "\${argv[@]}"
        printf '3\\t3.0\\t123\\tsend-keys\\town\\t%s\\n' "\${words% }"
    fi
}
${decode}
${helper('covered_regression_idle_wire')}
COV_ID=own; COV_KEY=own; COV_JOURNAL="$HOME/journal.jsonl"
covered_regression_idle_wire 0
`
      const run = spawnSync('bash', ['-c', code, 'wire-control', mode], { encoding: 'utf8', timeout: 1000,
        env: hostSafeChildEnv(home, { tools: ['bash', 'jq'] }) })
      assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
      expect(run.error).toBeUndefined()
      expect(run.status).toBe(mode === 'explicit' ? 0 : 1)
      if (mode === 'explicit') {
        expect(run.stderr).toBe('')
        expect(run.stdout).toContain('native serializer explicit confirmation verified persona=own')
      } else expect(run.stdout).toBe('')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
