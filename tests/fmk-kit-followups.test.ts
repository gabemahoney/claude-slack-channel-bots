/** Execute the harness assertions with synthetic observations; no real AD or tmux. */
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS } from '../src/config.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import {
  AGENT_DELIVERY_VERSION, AGENT_DELIVERY_RC_VERSION, AGENT_DELIVERY_LATER_PATCH,
  AGENT_DELIVERY_LATER_MINOR, PRE_AGENT_DELIVERY_AD_VERSION,
} from './test-helpers/agent-director-versions.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import {
  conflictLatchSetLine, latchRowStateRead, LATCH_CASE_LAUNCH_START_NOT_RECORDED,
  LATCH_CASE_LEFTOVER, REFUSED_OPERATION_NONE, LATCH_CASE_ANOTHER_STORE, REFUSED_OPERATION_RESUME,
} from '../src/conflict-latch.ts'

const integration = join(import.meta.dir, 'integration')
const scenario = readFileSync(join(integration, 'lib/scenario.sh'), 'utf8')
const declaration = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

function run(script: string) {
  const root = mkdtempSync('/tmp/fmk-kit-followups-')
  try {
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail', 'SCENARIO_ROOT="$1"',
      'fail() { echo "$*" >&2; exit 1; }',
      script,
    ].join('\n'), 'fmk-kit-followups', root], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'mkdir', 'cp', 'awk', 'sed', 'date', 'cut', 'tail', 'grep', 'head', 'wc', 'tr', 'sort', 'cat'] }), encoding: 'utf8', timeout: 10000,
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
    return result
  } finally { rmSync(root, { recursive: true, force: true }) }
}

const deliveryPatch = AGENT_DELIVERY_LATER_PATCH.split('.').map(Number)

// Stable no-launch episodes have one optional tick, not test-16's pair.
// The pre-implementation P adapter below is the exact old inline block.
const stable0 = readFileSync(join(integration, 'test-0-fmk-harness-self-check.sh'), 'utf8')
const stable14 = readFileSync(join(integration, 'test-14-fmk-kill-fails.sh'), 'utf8')
const stableDeclaration = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0] ?? ''
const oldPStart = stable14.indexOf('        tick="$(ad_missing_tick "${P_ID}"')
const oldPEnd = stable14.indexOf('        done <<< "${caller}"', oldPStart)
const oldPBlock = oldPStart < 0 || oldPEnd < 0 ? '' : stable14.slice(oldPStart, oldPEnd + '        done <<< "${caller}"'.length)
const oldPAdapter = `t14_p_marked() {\n    local step="$1" tick caller pos time verb role\n${oldPBlock}\n}`
const stableEffects = new Set(['require_ci_image', 'require_scenario_home', '_scenario_query_prep',
  '_scenario_role_at', 'ad_capture', 'ad_store_peek', '_scenario_now_ms', 'now_ms', 'sleep', 'wait_until',
  '_scenario_poll_until', 'ad_mark_producer_gone', 's19_mark_producer_gone', 'pid_alive', 'trail_read', 'has_stop_line',
  'hold_row', 'refire_stub', 'make_workdir', 'stub_mode', 'ad_store_pending_no_launch', 'expect_one_stop_line', 'records_from_at_least'])
function stableDeclarations(script: string, entry: string) {
  const functions = new Map([scenario, script].flatMap(source => [...source.matchAll(/^([A-Za-z_]\w*)\(\) \{[\s\S]*?^\}/gm)]
    .map(match => [match[1]!, match[0]] as const)))
  if (entry === 't14_p_marked' && !functions.has(entry)) {
    expect(oldPBlock, 'baseline P adapter must contain the actual old tick/caller block').not.toBe('')
    functions.set(entry, oldPAdapter)
  }
  const chosen = new Map<string, string>()
  function select(name: string) {
    if (chosen.has(name) || stableEffects.has(name)) return
    const body = functions.get(name)
    if (!body) return
    chosen.set(name, body)
    for (const other of functions.keys()) if (new RegExp(`\\b${other}\\b`).test(body)) select(other)
  }
  select(entry)
  select('ad_trail_events')
  return [...chosen.values()].join('\n')
}
const stableEpoch = 1700000000000
const stableStamp = (offset: number) => new Date(stableEpoch + offset).toISOString()
type StableRecord = Record<string, unknown>
interface StableOptions {
  tick?: 'absent' | 'present'
  tickFields?: StableRecord
  extraTicks?: StableRecord[]
  finalTick?: 'valid' | 'wrong-state' | 'duplicate'
  confirmation?: StableRecord
  omitConfirmation?: string
  active?: StableRecord
  passive?: StableRecord
  seed?: StableRecord
  at?: number
  observedAt?: number
  producerEndAt?: number
  owners?: 'none' | 'foreign' | 'mixed' | 'wrong-stub' | 'cscb-stub' | 'wrong-id' | 'wrong-verb' | 'sweep' | 'read-and-sweep' | 'verifier-only'
  end?: 'exact' | 'absent' | 'offset' | 'duplicate' | 'partial'
  gone?: boolean
  hookAt?: number
  ignoredCount?: number
  firedCount?: number
  stop?: boolean
  alive?: boolean
}
function stableMark(kind: 'test0' | 'test14', options: StableOptions = {}) {
  const id = kind === 'test0' ? 't0-refire-nols' : 'cscb_stable_p'
  const session = kind === 'test0' ? 't0-nols-held' : 'slack_bot_stable_p'
  const at = options.at ?? 10, observedAt = options.observedAt ?? 30
  const base = kind === 'test14' ? cannedGetResult({ instance_id: id, tmux_session_name: session,
    session_id: 'native-conversation', state: 'missing', launch_started_at: undefined }) : {
    instance_id: id, tmux_session_name: session, session_id: 'native-conversation', state: 'missing', agent: 'claude',
    cwd: '/fixture/nols-work', labels: {},
  }
  // Only stored identity columns belong in the passive/seed projections;
  // get-only context, family and confirmation fields are not raw SQL fields.
  const identity = { instance_id: id, state: 'missing', tmux_session_name: session, session_id: base.session_id,
    cwd: base.cwd, labels: base.labels, row_version: 19 }
  const confirmation: StableRecord = { status: 'confirmed', source: 'tmux', reason: null,
    confirmed_at: stableStamp(at), checked_at: stableStamp(observedAt), ...options.confirmation }
  if (options.omitConfirmation) delete confirmation[options.omitConfirmation]
  const active = { ...base, row_version: 19, confirmations: { state: confirmation }, ...options.active }
  // ad_store_peek omits SQL NULLs; get and the retained seed stay separate.
  const passive = { ...Object.fromEntries(Object.entries(identity).filter(([, value]) => value != null)), ...options.passive }
  const seed = { ...identity, state: 'pending', launch_started_at: kind === 'test0' ? stableEpoch - 100 : null,
    launch_token: kind === 'test0' ? 'nols-before-edit-token' : null, pid: null, proc_starttime: null, pane_id: null,
    pane_pid: null, pane_starttime: null, ...options.seed }
  const reason = options.tickFields?.reconciliation_reason ?? 'tmux_absent'
  // AD 0.21.1 supplies the name on name-held reconciliation only.
  const tick = { event: 'ad.find_missing.tick', instance_id: id,
    ...(reason === 'tmux_name_held' ? { tmux_session_name: session } : {}),
    prior_state: 'pending', new_state: 'missing', reconciliation_reason: reason, source: 'ad_recovery',
    ts: stableStamp(at), ...options.tickFields }
  const events = [...(options.tick === 'absent' || options.finalTick ? [] : [tick]), ...(options.extraTicks ?? [])]
  const finalEvents = options.finalTick === 'duplicate' ? [tick, tick]
    : options.finalTick === 'wrong-state' ? [{ ...tick, new_state: 'waiting' }] : [tick]
  const start = ((stableEpoch - 5) / 1000).toFixed(6)
  const stubArgv = ['bash', '/fixture/stub-claude.sh', '--instance-id', id]
  const parent = kind === 'test0' ? 77 : 42
  const command = kind === 'test0' ? `status --instance-id ${id}` : `get --instance-id ${id}`
  const owner = options.owners
  const calls: string[] = []
  const add = (pid: number, ppid: number, words: string) => calls.push(`call\t${start}\t${pid}\t${ppid}\t${ppid === 77 ? stubArgv.map(quote).join(' ') : 'bash foreign'}\t${words}\n`)
  if (owner !== 'none' && owner !== 'verifier-only') add(700001,
    owner === 'foreign' ? 99 : owner === 'wrong-stub' ? 78 : owner === 'cscb-stub' ? 42 : parent,
    owner === 'wrong-id' ? command.replace(id, 'unrelated-row') : owner === 'wrong-verb' ? `get --instance-id ${id}`
      : owner === 'sweep' ? 'find-missing' : command)
  if (owner === 'mixed') add(700002, 99, command)
  if (owner === 'read-and-sweep') add(700002, parent, 'find-missing')
  let offset = 0
  const ends = calls.map(line => {
    offset += Buffer.byteLength(line)
    if (options.end === 'absent') return ''
    const fields = line.trimEnd().split('\t')
    const endMicros = (stableEpoch + (options.producerEndAt ?? Math.max(at, 20))) * 1000 + 500
    const stamp = `${Math.floor(endMicros / 1000000)}.${String(endMicros % 1000000).padStart(6, '0')}`
    const end = `end-v1\t${stamp}\t${options.end === 'offset' ? offset + 1 : offset}\t${fields[2]}\t${fields[3]}\t${start}\n`
    return options.end === 'duplicate' ? end + end : options.end === 'partial' ? end.trimEnd() : end
  }).join('')
  const ignored = [((stableEpoch - 2000) / 1000).toFixed(6), ((stableEpoch - 1000) / 1000).toFixed(6)]
  if (options.hookAt !== undefined) ignored.push(((stableEpoch + options.hookAt) / 1000).toFixed(6))
  const hookTimes = ignored.slice(0, options.ignoredCount ?? ignored.length)
  const firedTimes = Array.from({ length: options.firedCount ?? hookTimes.length }, (_, i) => hookTimes[i] ?? ignored[0]!)
  const realTrail = stableDeclaration(scenario, 'ad_trail_events').replace(/^ad_trail_events/, 'fixture_real_trail_events')
  const result = run([
    stableDeclarations(kind === 'test0' ? stable0 : stable14, kind === 'test0' ? 'stop_no_launch_start_marked' : 't14_p_marked'),
    realTrail,
    'require_ci_image() { :; }; require_scenario_home() { :; }; _scenario_query_prep() { :; }',
    '_scenario_role_at() { [[ "$1" == 42 ]]; }',
    `TEST_NAME=fixture SCENARIO_FMK=1 NOLS_ID=${quote(id)} P_ID=${quote(id)} P_SESSION=${quote(session)} NOLS_SESSION=${quote(session)}`,
    `NOLS_MARK_FROM=0 MARK_AD=0 MARK_TIME=${(stableEpoch / 1000).toFixed(6)} ROW_WAIT_S=10 REFIRE_QUIET_S=6`,
    `NOLS_SEED_ROW=${quote(JSON.stringify(seed))} T14_P_SEED_ROW=${quote(JSON.stringify(seed))}`,
    `NOLS_STUB_PID=77 NOLS_STUB_ARGV=(${stubArgv.map(quote).join(' ')})`,
    `NOLS_HOOK_WORDS=(hook SessionStart --instance-id ${quote(id)})`,
    'SCENARIO_AD_ROOT="$SCENARIO_ROOT" SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/shim"',
    `printf '%s' ${quote(calls.join(''))} > "$SCENARIO_AD_SHIM_LOG"`,
    `printf '%s' ${quote(ends)} > "$SCENARIO_AD_SHIM_LOG.ends"`,
    `printf '%s\\n' ${quote(JSON.stringify(active))} > "$SCENARIO_ROOT/get.json"`,
    `printf '%s\\n' ${quote(JSON.stringify(passive))} > "$SCENARIO_ROOT/passive.json"`,
    `printf '%s' ${quote(events.map(event => JSON.stringify(event) + '\n').join(''))} > "$SCENARIO_AD_ROOT/ad-trail.jsonl"`,
    `printf '%s' ${quote(finalEvents.map(event => JSON.stringify(event) + '\n').join(''))} > "$SCENARIO_ROOT/final-ticks"`,
    'printf \'0\\n\' > "$SCENARIO_ROOT/trail-reads"',
    `ad_trail_events() {
      local fixture_read; read -r fixture_read < "$SCENARIO_ROOT/trail-reads"; fixture_read=$(( fixture_read + 1 ))
      printf '%s\\n' "$fixture_read" > "$SCENARIO_ROOT/trail-reads"
      ${options.finalTick ? 'if (( fixture_read >= 2 )); then cp "$SCENARIO_ROOT/final-ticks" "$SCENARIO_AD_ROOT/ad-trail.jsonl"; fi' : ''}
      fixture_real_trail_events "$@"
    }`,
    'ad_store_peek() { printf \'observe=passive\\n\' >&2; jq -c . "$SCENARIO_ROOT/passive.json"; }',
    `ad_capture() {
      [[ "$*" == ${quote(`get --instance-id ${id}`)} ]] || fail "unexpected stable active call: $*"
      printf 'observe=get\\n' >&2
      printf '%s' ${quote(`call\t${((stableEpoch + observedAt) / 1000).toFixed(6)}\t800001\t99\tbash verifier\tget --instance-id ${id}\n`)} >> "$SCENARIO_AD_SHIM_LOG"
      AD_RC=0; AD_OUT="$SCENARIO_ROOT/get.json"; AD_ERR="$SCENARIO_ROOT/err"; : > "$AD_ERR"
    }`,
    `now_ms() { printf '%s\\n' ${stableEpoch + observedAt}; }; _scenario_now_ms() { now_ms; }`,
    'sleep() { printf \'quiet-request=%s\\n\' "$1"; }',
    `ad_mark_producer_gone() { [[ "$1" == 700001 || "$1" == 700002 ]] || fail "unexpected stable producer $1"; return ${options.gone === false ? 1 : 0}; }`,
    `s19_mark_producer_gone() { ad_mark_producer_gone "$@"; }`,
    `pid_alive() { return ${options.alive === false ? 1 : 0}; }`,
    `has_stop_line() { return ${options.stop ? 0 : 1}; }`,
    `TRAIL_IGNORED_FROM=ignored-from TRAIL_FIRED_FOR=fired-for TRAIL_IGNORED_FOR=ignored-for
    trail_read() {
      local -n fixture_times="$1"
      if [[ "$2" == ignored-from || "$2" == ignored-for ]]; then fixture_times=(${hookTimes.map(quote).join(' ')})
      elif [[ "$2" == fired-for ]]; then fixture_times=(${firedTimes.map(quote).join(' ')})
      else fail "unexpected stable hook query: $2"; fi
    }`,
    'wait_until() { local fixture_message="$2"; shift 2; local fixture_try; for fixture_try in 1 2 3; do if "$@"; then return 0; fi; done; fail "$fixture_message"; }',
    '_scenario_poll_until() { shift; local fixture_try; for fixture_try in 1 2 3; do if "$@"; then return 0; fi; done; return 1; }',
    kind === 'test0' ? `stop_no_launch_start_marked fixture 77 ${stableEpoch}` : 't14_p_marked fixture',
    'printf \'stable-mark-accepted\\n\'',
  ].join('\n'))
  expect(result.stderr).not.toMatch(/unbound variable|command not found|unexpected stable/)
  return { ...result, tickRecord: JSON.parse(JSON.stringify(tick)) as StableRecord,
    projections: { seed, passive, get: active } }
}

for (const kind of ['test0', 'test14'] as const) {
  test(`b.3mw stable ${kind} dropped tick accepts confirmed authority and completed owners`, () => {
    const result = stableMark(kind, { tick: 'absent' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('stable-mark-accepted')
    expect(result.stderr.indexOf('observe=get')).toBeGreaterThan(result.stderr.indexOf('observe=passive'))
    if (kind === 'test0') expect(result.stdout).toContain('quiet-request=6')
  })
  test.each(['tmux_absent', 'tmux_name_held'].map(reason => ({ reason })))(`b.3mw stable ${kind} valid present tick schema: $reason`, ({ reason }) => {
    const result = stableMark(kind, { tickFields: { reconciliation_reason: reason } })
    expect(result.status, result.stderr).toBe(0)
    expect(Object.hasOwn(result.tickRecord, 'tmux_session_name')).toBe(reason === 'tmux_name_held')
    if (reason === 'tmux_name_held') expect(result.tickRecord.tmux_session_name).toBe(kind === 'test0' ? 't0-nols-held' : 'slack_bot_stable_p')
    expect(Object.hasOwn(result.projections.get, 'launch_started_at')).toBe(false)
    expect(Object.hasOwn(result.projections.get, 'launch_token')).toBe(false)
    expect(Object.hasOwn(result.projections.passive, 'confirmations')).toBe(false)
    expect(Object.hasOwn(result.projections.passive, 'context')).toBe(false)
    expect(result.stdout).toContain('stable-mark-accepted')
  })
  test.each([
    { label: 'matching', supplied: kind === 'test0' ? 't0-nols-held' : 'slack_bot_stable_p', status: 0 },
    { label: 'foreign', supplied: 'foreign-session', status: 1 },
    { label: 'explicit null', supplied: null, status: 1 },
  ])(`b.3mw TR6 ${kind} absent-reason supplied name: $label`, ({ supplied, status }) => {
    // Deliberate edge inputs; the ordinary emitted-shape positive omits it.
    const result = stableMark(kind, { tickFields: { reconciliation_reason: 'tmux_absent', tmux_session_name: supplied } })
    expect(result.status, result.stderr).toBe(status)
    if (status === 1) expect(result.stderr).toContain(kind === 'test0' ? 'contradictory recovery tick' : 'contradictory P recovery tick')
    else expect(result.stdout).toContain('stable-mark-accepted')
  })
  const badAuthority: { label: string; options: StableOptions }[] = [
    { label: 'unconfirmed', options: { confirmation: { status: 'not_confirmed' } } },
    { label: 'foreign source', options: { confirmation: { source: 'store' } } },
    { label: 'reason absent', options: { omitConfirmation: 'reason' } },
    { label: 'reason nonnull', options: { confirmation: { reason: 'tmux_absent' } } },
    { label: 'timestamp absent', options: { omitConfirmation: 'confirmed_at' } },
    { label: 'timestamp malformed', options: { confirmation: { confirmed_at: 'not-a-time' } } },
    { label: 'before edit', options: { at: -1 } },
    { label: 'after passive observation', options: { at: 31, observedAt: 30 } },
    { label: 'wrong active instance', options: { active: { instance_id: 'foreign-row' } } },
    { label: 'wrong active session', options: { active: { tmux_session_name: 'foreign-session' } } },
    { label: 'wrong conversation', options: { active: { session_id: 'changed-conversation' } } },
    { label: 'new active launch inside observation window', options: { active: { launch_started_at: stableStamp(10) } } },
    { label: 'launch start reappears', options: { active: { launch_started_at: stableStamp(-100) } } },
    { label: 'wrong retained seed', options: { seed: { instance_id: 'foreign-row' } } },
    { label: 'wrong retained session', options: { seed: { tmux_session_name: 'foreign-session' } } },
    { label: 'wrong retained conversation', options: { seed: { session_id: 'foreign-conversation' } } },
    { label: 'seed not pending', options: { seed: { state: 'waiting' } } },
    { label: 'wrong passive instance', options: { passive: { instance_id: 'foreign-row' } } },
    { label: 'wrong passive session', options: { passive: { tmux_session_name: 'foreign-session' } } },
    { label: 'wrong passive conversation', options: { passive: { session_id: 'foreign-conversation' } } },
    { label: 'passive launch start', options: { passive: { launch_started_at: stableStamp(-100) } } },
    { label: 'passive launch token', options: { passive: { launch_token: 'foreign-episode' } } },
  ]
  for (const tick of ['absent', 'present'] as const) {
    test.each(badAuthority)(`b.3mw stable ${kind} ${tick} tick rejects invalid authority: $label`, ({ options }) => {
      const result = stableMark(kind, { ...options, tick, ...(tick === 'present' ? { tickFields: { ts: stableStamp(10) } } : {}) })
      expect(result.status, result.stdout).toBe(1)
      const passiveFailure = options.passive !== undefined || options.seed !== undefined
      const expected = passiveFailure
        ? kind === 'test0' ? 'passive mark belongs to another no-launch episode' : 'passive P mark belongs to another no-launch episode'
        : options.confirmation?.confirmed_at === 'not-a-time' ? 'invalid UTC millisecond timestamp'
        : options.at !== undefined ? kind === 'test0' ? 'confirmed mark outside the edit window' : 'confirmed P mark outside the start window'
        : kind === 'test0' ? 'no confirmed tmux missing mark of the seeded row' : 'no confirmed tmux missing mark of the seeded P row'
      expect(result.stderr).toContain(expected)
      if (passiveFailure) expect(result.stderr).not.toContain('observe=get')
      else expect(result.stderr).toContain('observe=get')
    })
  }
  test(`b.3mw stable ${kind} pending passive row never calls the active verifier`, () => {
    const result = stableMark(kind, { passive: { state: 'pending' } })
    expect(result.status, result.stdout).toBe(1)
    expect(result.stderr).not.toContain('observe=get')
  })
  test.each([0, 30].map(at => ({ at })))(`b.3mw stable ${kind} inclusive confirmation endpoint $at`, ({ at }) => {
    expect(stableMark(kind, { tick: 'absent', at }).status).toBe(0)
  })
  test.each([
    { label: 'wrong prior state', fields: { prior_state: 'working' } },
    { label: 'wrong new state', fields: { new_state: 'waiting' } },
    { label: 'wrong reason', fields: { reconciliation_reason: 'no_launch_start' } },
    { label: 'wrong source', fields: { source: 'ad_spawn' } },
    { label: 'wrong session', fields: { reconciliation_reason: 'tmux_name_held', tmux_session_name: 'foreign-session' } },
    { label: 'name-held session absent', fields: { reconciliation_reason: 'tmux_name_held', tmux_session_name: undefined } },
    { label: 'malformed time', fields: { ts: 'not-a-time' } },
  ])(`b.3mw stable ${kind} does not hide contradictory state-bearing ticks: $label`, ({ fields }) => {
    const result = stableMark(kind, { tickFields: fields })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(fields.ts === 'not-a-time' ? 'malformed state-bearing tick'
      : kind === 'test0' ? 'contradictory recovery tick' : 'contradictory P recovery tick')
  })
  test(`b.3mw stable ${kind} duplicate state-bearing ticks fail`, () => {
    const id = kind === 'test0' ? 't0-refire-nols' : 'cscb_stable_p'
    const result = stableMark(kind, { extraTicks: [{ event: 'ad.find_missing.tick', instance_id: id,
      ts: stableStamp(11), prior_state: 'pending', new_state: 'missing', source: 'ad_recovery',
      reconciliation_reason: 'tmux_absent' }] })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(kind === 'test0' ? 'duplicate recovery ticks' : 'duplicate P recovery ticks')
  })
  for (const tick of ['absent', 'present'] as const) {
    test.each(['none', 'foreign', 'mixed', 'verifier-only'] as const)(`b.3mw stable ${kind} ${tick} tick rejects ineligible owners: %s`, owners => {
      expect(stableMark(kind, { tick, owners, observedAt: 10 }).status).toBe(1)
    })
  }
  test.each(['exact', 'absent'] as const)(`b.3mw stable ${kind} completion proof can be %s`, end => {
    expect(stableMark(kind, { tick: 'absent', end, gone: end === 'absent' }).status).toBe(0)
  })
  test.each(['absent', 'offset', 'duplicate', 'partial'] as const)(`b.3mw stable ${kind} unknown producer with %s end cannot establish loss`, end => {
    const result = stableMark(kind, { tick: 'absent', end, gone: false })
    expect(result.status, result.stdout).toBe(1)
    expect(result.stderr).toContain('observe=get')
    expect(result.stderr).toContain('recovery tick')
    expect(result.stderr).toContain('while a possible producer is still running')
  })
  test.each(['valid', 'wrong-state', 'duplicate'] as const)(`b.3mw stable ${kind} tick arriving on the final snapshot: %s`, finalTick => {
    const result = stableMark(kind, { finalTick })
    expect(result.status).toBe(finalTick === 'valid' ? 0 : 1)
    if (finalTick !== 'valid') expect(result.stderr).toContain(finalTick === 'duplicate'
      ? kind === 'test0' ? 'duplicate recovery ticks' : 'duplicate P recovery ticks'
      : kind === 'test0' ? 'contradictory recovery tick' : 'contradictory P recovery tick')
  })
  test(`b.3mw stable ${kind} unrelated instance and note-only ticks are not marks`, () => {
    const id = kind === 'test0' ? 't0-refire-nols' : 'cscb_stable_p'
    expect(stableMark(kind, { tick: 'absent', extraTicks: [
      { event: 'ad.find_missing.tick', instance_id: 'unrelated', new_state: 'missing', ts: stableStamp(10) },
      { event: 'ad.find_missing.tick', instance_id: id, ts: stableStamp(10), liveness_note: 'unreported' },
    ] }).status).toBe(0)
  })
  test(`b.3mw stable ${kind} a prior-life tick does not substitute for the current confirmed episode`, () => {
    const id = kind === 'test0' ? 't0-refire-nols' : 'cscb_stable_p'
    expect(stableMark(kind, { tick: 'absent', extraTicks: [{ event: 'ad.find_missing.tick', instance_id: id,
      ts: stableStamp(-100), prior_state: 'pending', new_state: 'missing', source: 'ad_recovery' }] }).status).toBe(0)
  })
  test(`b.3mw stable ${kind} omitted passive SQL NULL conversation agrees with empty get session`, () => {
    expect(stableMark(kind, { tick: 'absent', seed: { session_id: null }, passive: { session_id: undefined },
      active: { session_id: '' } }).status).toBe(0)
  })
  test(`b.3mw stable ${kind} delayed tick excludes the verifier at the same millisecond`, () => {
    expect(stableMark(kind, { finalTick: 'valid', tickFields: { ts: stableStamp(30) }, producerEndAt: 30 }).status).toBe(0)
  })
}

test.each(['wrong-stub', 'cscb-stub', 'wrong-id', 'wrong-verb', 'sweep'] as const)('b.3mw stable test0 requires the exact refiring stub status: %s', owners => {
  expect(stableMark('test0', { owners }).status).toBe(1)
})
test.each(['absent', 'present'] as const)('b.3mw stable test0 %s tick rejects a hook exactly at confirmed_at', tick => {
  expect(stableMark('test0', { tick, hookAt: 10, tickFields: { ts: stableStamp(20) } }).status).toBe(1)
})
test('b.3mw stable test0 rejects a hook between confirmation and delayed tick', () => {
  expect(stableMark('test0', { hookAt: 15, tickFields: { ts: stableStamp(20) } }).status).toBe(1)
})
test('b.3mw stable test0 retains the earlier tick cutoff when confirmation is later', () => {
  expect(stableMark('test0', { at: 20, hookAt: 15, tickFields: { ts: stableStamp(10) } }).status).toBe(1)
})
test('b.3mw stable test0 retains a hook strictly before both cutoffs and the six-second quiet interval', () => {
  const result = stableMark('test0', { hookAt: 9, tickFields: { ts: stableStamp(20) } })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('quiet-request=6')
})
test.each([{ stop: true }, { ignoredCount: 1 }, { firedCount: 3 }, { alive: false }])('b.3mw stable test0 keeps stop/count/accounting/liveness guards: %j', options => {
  expect(stableMark('test0', options).status).toBe(1)
})
test('b.3mw stable test14 attributes every read and explicit sweep candidate', () => {
  expect(stableMark('test14', { tick: 'absent', owners: 'read-and-sweep' }).status).toBe(0)
})
test('b.3mw stable test14 present explicit-sweep tick retains its source-specific attribution', () => {
  expect(stableMark('test14', { owners: 'sweep', tickFields: { source: 'ad_find_missing' } }).status).toBe(0)
})

test('b.3mw stable test0 copied settings change only the first hook command', () => {
  const helper = stableDeclaration(stable0, 't0_nols_refire_settings')
  expect(helper, 'new pure settings transformer must be declared').not.toBe('')
  const settings = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/fixture/original-ad',
    args: ['hook', 'SessionStart', '--instance-id', 't0-refire-nols'] }, { type: 'command', command: 'keep-other' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'keep-stop', args: ['keep'] }] }] }, permissions: { allow: ['keep-rule'] } }
  const result = run(`${helper}\nSCENARIO_AD_BIN=/fixture/scenario-shim\nt0_nols_refire_settings ${quote(JSON.stringify(settings))}`)
  expect(result.status, result.stderr).toBe(0)
  const copy = JSON.parse(result.stdout)
  expect(copy.hooks.SessionStart[0].hooks[0].command).toBe('/fixture/scenario-shim')
  copy.hooks.SessionStart[0].hooks[0].command = settings.hooks.SessionStart[0].hooks[0].command
  expect(copy).toEqual(settings)
})
test.each([{}, { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'shell command' }] }] } }])(
  'b.3mw stable test0 copied settings refuse a missing or non-exec hook: %j', settings => {
    const helper = stableDeclaration(stable0, 't0_nols_refire_settings')
    expect(helper).not.toBe('')
    expect(run(`${helper}\nSCENARIO_AD_BIN=/fixture/scenario-shim\nt0_nols_refire_settings ${quote(JSON.stringify(settings))}`).status).toBe(1)
  })

test.each([
  { label: 'exact status', words: 'status --instance-id t0-refire-nols', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 0 },
  { label: 'copied hook args', words: 'hook SessionStart --instance-id t0-refire-nols', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 0 },
  { label: 'foreign parent', words: 'status --instance-id t0-refire-nols', parent: 99, argv: 'bash /fixture/stub-claude.sh', status: 1 },
  { label: 'another stub PID', words: 'status --instance-id t0-refire-nols', parent: 78, argv: 'bash /fixture/stub-claude.sh', status: 1 },
  { label: 'wrong retained argv', words: 'status --instance-id t0-refire-nols', parent: 77, argv: 'bash /fixture/other-stub.sh', status: 1 },
  { label: 'unrelated id', words: 'status --instance-id unrelated', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 1 },
  { label: 'get instead of status', words: 'get --instance-id t0-refire-nols', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 1 },
  { label: 'explicit sweep', words: 'find-missing', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 1 },
  { label: 'wrong hook args', words: 'hook Stop --instance-id t0-refire-nols', parent: 77, argv: 'bash /fixture/stub-claude.sh', status: 1 },
])('b.3mw stable test0 narrow stub-call predicate: $label', ({ words, parent, argv, status }) => {
  expect(stableDeclaration(stable0, 't0_nols_stub_call')).not.toBe('')
  const result = run([
    stableDeclarations(stable0, 't0_nols_stub_call'),
    'NOLS_ID=t0-refire-nols NOLS_STUB_PID=77',
    'NOLS_STUB_ARGV=(bash /fixture/stub-claude.sh) NOLS_HOOK_WORDS=(hook SessionStart --instance-id t0-refire-nols)',
    `t0_nols_stub_call fixture ${quote(`call\t1700000000.010000\t700001\t${parent}\t${argv}\t${words}`)}`,
  ].join('\n'))
  expect(result.status, result.stderr).toBe(status)
})

test.each([
  { label: 'scenario shell', parent: 'scenario', words: 'get --instance-id row', status: 0 },
  { label: 'identified stub status', parent: 'stub', words: 'status --instance-id t0-refire-nols', status: 0 },
  { label: 'identified copied hook', parent: 'stub', words: 'hook SessionStart --instance-id t0-refire-nols', status: 0 },
  { label: 'foreign parent', parent: 'foreign', words: 'status --instance-id t0-refire-nols', status: 1 },
  { label: 'stub wrong operation', parent: 'stub', words: 'get --instance-id t0-refire-nols', status: 1 },
])('b.3mw stable test0 log audit keeps narrow parent alternatives and zero CSCB counts: $label', ({ parent, words, status }) => {
  const body = [
    stableDeclarations(stable0, 'leg_stub_lines_not_cscb'),
    'require_ci_image() { :; }; require_scenario_home() { :; }; _scenario_query_prep() { :; }; _scenario_role_at() { return 1; }',
    'ad_release_at_least() { return 0; }',
    'SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/shim" SCENARIO_TMUX_SHIM_LOG="$SCENARIO_ROOT/tmux"',
    'REFIRE_AD_BEFORE=0 REFIRE_CSCB_BEFORE=0 SCENARIO_FMK=1 NOLS_ID=t0-refire-nols NOLS_STUB_PID=77 TEST_NAME=fixture',
    'NOLS_STUB_ARGV=(bash /fixture/stub-claude.sh) NOLS_HOOK_WORDS=(hook SessionStart --instance-id t0-refire-nols)',
    'mapfile -d \'\' -t fixture_shell < /proc/self/cmdline',
    'printf -v fixture_shell_words \'%q \' "${fixture_shell[@]}"',
    `fixture_parent=${parent === 'scenario' ? '"$fixture_shell_words"' : quote(parent === 'stub' ? 'bash /fixture/stub-claude.sh' : 'bash /fixture/foreign.sh')}`,
    `printf 'call\\t1700000000.010000\\t700001\\t${parent === 'stub' ? 77 : 99}\\t%s\\t%s\\n' "$fixture_parent" ${quote(words)} > "$SCENARIO_AD_SHIM_LOG"`,
    'printf \'stop\\t1700000000.020000\\t700001\\t99\\tparent\\tstop\\n\' >> "$SCENARIO_AD_SHIM_LOG"',
    ': > "$SCENARIO_TMUX_SHIM_LOG"',
    'window_copy() { mkdir -p "$1"; cp "$SCENARIO_AD_SHIM_LOG" "$1/agent-director-shim.log"; }',
    'on_files() { local fixture_dir="$1"; shift; local SCENARIO_AD_SHIM_LOG="$fixture_dir/agent-director-shim.log"; "$@"; }',
    'expect_on_files() { :; }',
    'leg_stub_lines_not_cscb',
    'printf \'stub-audit-zero-CSCB\\n\'',
  ].join('\n')
  const result = run(body)
  expect(result.status, result.stderr).toBe(status)
  if (status === 0) expect(result.stdout).toContain('stub-audit-zero-CSCB')
})

test('b.3mw stable test0 pre-0.18 NOLS setup retains original settings and stop-line branch', () => {
  const settings = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/fixture/original-ad', args: ['hook', 'SessionStart'] }] }] } })
  const result = run([
    stableDeclarations(stable0, 'leg_stop_no_launch_start'),
    'NOLS_ID=t0-refire-nols REFIRE_QUIET_S=6 TEST_NAME=fixture STABLE_EDITED=0 STUB_MODE_AT_ONCE=at-once',
    'ad_release_at_least() { return 1; }',
    `hold_row() { HELD_SETTINGS=${quote(settings)}; }`,
    'make_workdir() { printf \'%s/work\\n\' "$SCENARIO_ROOT"; }; stub_mode() { :; }',
    'refire_stub() { [[ "${!#}" == ' + quote(settings) + ' ]] || fail "legacy settings changed"; STUB_PID=77; printf "legacy-original-settings\\n"; }',
    't0_nols_refire_settings() { fail \'legacy settings were routed through the modern helper\'; }',
    'wait_until() { return 0; }; records_from_at_least() { return 0; }',
    `date() { [[ "$*" == +%s%3N ]] || fail 'unexpected legacy clock'; printf '%s\\n' ${stableEpoch}; }`,
    'ad_store_pending_no_launch() { STABLE_EDITED=1; }; has_stop_line() { (( STABLE_EDITED )); }',
    'sleep() { printf \'quiet-request=%s\\n\' "$1"; }',
    'expect_one_stop_line() { STOP_WHY=(the row reads pending with no launch start); STOP_T=1700000000.010; }',
    'TRAIL_IGNORED_FROM=ignored TRAIL_FIRED_FOR=fired',
    'trail_read() { local -n fixture_times="$1"; fixture_times=(1699999998.000000 1699999999.000000); }',
    'pid_alive() { return 0; }',
    'leg_stop_no_launch_start',
  ].join('\n'))
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('legacy-original-settings')
  expect(result.stdout).toContain('quiet-request=6')
})

// b.3mw: execute the actual mark verdict and its dependency graph. Effects
// alone are fixtures; new predicates added to either shell file are selected
// recursively, so the test cannot silently keep exercising an old copy.
const pendingSource = readFileSync(join(integration, 'test-16-fmk-conflict.sh'), 'utf8')
const pendingBoundaries = new Set(['require_ci_image', 'require_scenario_home', 'ad_capture', 'ad_capture_retry',
  'with_ad_read_retry', '_scenario_monotonic_ms', 'ad_store_peek',
  '_scenario_query_prep', '_scenario_cscb_after', '_scenario_poll_until', 'now_ms', 'sleep', 'pid_alive',
  '_scenario_pid_gone', '_scenario_tmux', 'ad_mark_producer_gone', 'latch_lines_of', 'ad_release_at_least'])
const pendingFunctions = new Map([scenario, pendingSource].flatMap(source =>
  [...source.matchAll(/^([A-Za-z_]\w*)\(\) \{[\s\S]*?^\}/gm)].map(match => [match[1]!, match[0]] as const)))
function pendingDeclarations() {
  const chosen = new Map<string, string>()
  function select(name: string) {
    if (chosen.has(name) || pendingBoundaries.has(name)) return
    const body = pendingFunctions.get(name)!
    chosen.set(name, body)
    for (const other of pendingFunctions.keys()) if (new RegExp(`\\b${other}\\b`).test(body)) select(other)
  }
  select('s19_pending_marked')
  // The record loader is the passive role-record boundary's real decoder.
  select('_scenario_record_load')
  return [...chosen.values()].join('\n')
}
const pendingLaunch = 1700000000000, pendingGrace = 60000, pendingBound = 300000, pendingSettle = 30000
const pendingId = 'cscb_pendleft', pendingSession = 'slack_bot_pendleft'
const pendingStamp = (offset: number) => new Date(pendingLaunch + offset).toISOString()
type PendingRecord = Record<string, unknown>
interface PendingCaller {
  pid: number
  parent?: number
  verb?: string
  end?: 'exact' | 'absent' | 'offset' | 'pid' | 'partial' | 'duplicate'
  endAt?: number
  gone?: boolean
}
interface PendingOptions {
  pair?: 'absent' | 'tick' | 'held' | 'both'
  tick?: PendingRecord
  held?: PendingRecord
  duplicate?: 'tick' | 'held'
  confirmation?: PendingRecord
  row?: PendingRecord
  passive?: PendingRecord
  seed?: PendingRecord
  at?: number
  observedAt?: number
  readCompletedAt?: number
  launchToken?: string
  callers?: PendingCaller[]
  caller?: 'foreign' | 'ambiguous' | 'none'
  holder?: 'id' | 'token' | 'pane'
  running?: boolean
  sequence?: boolean
  noEnds?: boolean
  externalSweep?: boolean
  kill?: boolean
}
function pendingMark(options: PendingOptions = {}) {
  const at = options.at ?? pendingGrace + 100
  const observedAt = options.observedAt ?? Math.max(at, pendingGrace + 2000)
  const launchToken = options.launchToken ?? 'seeded-row-token'
  // Pinned AD clears the launch start when marking missing. Passive SQL
  // drops that NULL and keeps the token; public get exposes neither field.
  const passive = { instance_id: pendingId, state: 'missing', tmux_session_name: pendingSession,
    launch_token: launchToken, ...options.passive }
  const row = {
    ...cannedGetResult({ instance_id: pendingId, state: 'missing', tmux_session_name: pendingSession,
      session_id: '', launch_started_at: undefined }),
    confirmations: { state: { status: 'confirmed', source: 'tmux', reason: null,
      confirmed_at: pendingStamp(at), checked_at: pendingStamp(at), ...options.confirmation } }, ...options.row,
  }
  const seed = { instance_id: pendingId, state: 'pending', launch_started_at: pendingLaunch,
    tmux_session_name: pendingSession, launch_token: launchToken, session_id: null, pid: null, proc_starttime: null, pane_id: null, pane_pid: null,
    pane_starttime: null, tmux_server_pid: null, tmux_server_started: null, tmux_server_starttime: null, ...options.seed }
  const reason = options.tick?.reconciliation_reason ?? 'tmux_name_held'
  const tick = { event: 'ad.find_missing.tick', instance_id: pendingId, source: 'ad_recovery',
    prior_state: 'pending', new_state: 'missing', reconciliation_reason: reason,
    ts: pendingStamp(at), ...(reason === 'tmux_name_held' ? { tmux_session_name: pendingSession } : {}), ...options.tick }
  const held = { event: 'ad.launch.name_held', instance_id: pendingId, source: 'ad_find_missing',
    row_result: 'marked_missing', launch: null, tmux_session_name: pendingSession,
    tmux_session_id: '$7', ts: pendingStamp(at), ...options.held }
  const pair = options.pair ?? 'absent'
  const events = [...(['both', 'tick'].includes(pair) ? [tick] : []), ...(['both', 'held'].includes(pair) ? [held] : [])]
  if (options.duplicate) events.push(options.duplicate === 'tick' ? tick : held)
  const callStart = ((pendingLaunch + pendingGrace - 10) / 1000).toFixed(6)
  const call = (pid: number, parent: number, verb = `get --instance-id ${pendingId}`) =>
    `call\t${callStart}\t${pid}\t${parent}\tbun server.ts\t${verb}\n`
  const producers: PendingCaller[] = options.callers ?? (options.caller === 'none' ? [] : [{ pid: 777001,
    parent: options.caller === 'foreign' ? 99 : 42,
    end: options.running || options.noEnds || options.sequence ? 'absent' : 'exact', gone: !options.running }])
  if (options.caller === 'ambiguous') producers.push({ pid: 777002, parent: 99 })
  if (options.externalSweep) producers.push({ pid: 777003, parent: 99, verb: 'find-missing' })
  if (options.kill) producers.push({ pid: 777004, verb: `kill --instance-id ${pendingId}` })
  const calls = producers.map(producer => call(producer.pid, producer.parent ?? 42, producer.verb))
  const probeCases = producers.map(producer => `${producer.pid}) ${producer.gone === false ? 'return 1' : 'return 0'} ;;`).join('\n')
  let offset = 0
  // Completion remains inside the confirmation's millisecond, including at
  // the upper endpoint where a later whole millisecond would miss the bound.
  const ends = calls.map((line, i) => {
    offset += Buffer.byteLength(line)
    const producer = producers[i]!, kind = producer.end ?? 'exact'
    if (kind === 'absent') return ''
    const endMicros = (pendingLaunch + (producer.endAt ?? at)) * 1000 + 500
    const endTime = `${Math.floor(endMicros / 1000000)}.${String(endMicros % 1000000).padStart(6, '0')}`
    const fields = line.split('\t')
    const end = `end-v1\t${endTime}\t${kind === 'offset' ? offset + 1 : offset}\t${kind === 'pid' ? producer.pid + 100 : fields[2]}\t${fields[3]}\t${callStart}\n`
    return kind === 'duplicate' ? end + end : kind === 'partial' ? end.trimEnd() : end
  }).join('')
  const result = run([
    pendingDeclarations(),
    declaration(scenario, 'ad_capture_retry'),
    declaration(scenario, 'with_ad_read_retry'),
    'require_ci_image() { :; }; require_scenario_home() { :; }; ad_release_at_least() { return 0; }',
    'latch_lines_of() { :; }',
    'TEST_NAME=fixture PEND_KEY=pendleft SCAN_KEY=scanleft LIFE2_MARK=0 SCENARIO_FMK=1 SCENARIO_POLL_S=0',
    `PEND_LAUNCH_MS=${pendingLaunch} GRACE_MS=${pendingGrace} BOUND_MS=${pendingBound} SETTLE_S=30`,
    `PEND_LAUNCH_TOKEN=${quote(launchToken)} PEND_LEFTOVER_TOKEN=leftover-token`,
    'PEND_LEFTOVER_STORE_ID=fixture-store',
    `PEND_SEED_ROW=${quote(JSON.stringify(seed))}`,
    `declare -A PERSONA_ID=([pendleft]=${pendingId}) PERSONA_NAMED=([pendleft]=${pendingSession})`,
    "declare -A S19_SID=([pendleft]='$7') S19_PANE=([pendleft]='%9') S19_SESSION=()",
    'declare -A S19_TOKEN=([pendleft]=leftover-token)',
    'SCENARIO_AD_ROOT="$SCENARIO_ROOT" SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/shim"',
    'SCENARIO_CSCB_RECORD="$SCENARIO_ROOT/roles" _SCENARIO_REAL_CSCB_RECORD=unused',
    'SCENARIO_SEP=$\'\\034\' SCENARIO_REAL_TMUX=fixture_tmux',
    `printf '%s' ${quote(calls.join(''))} > "$SCENARIO_AD_SHIM_LOG"`,
    `printf '%s' ${quote(options.sequence ? '' : ends)} > "$SCENARIO_AD_SHIM_LOG.ends"`,
    `printf '%s' ${quote('proc\tserver\t42\t1\t0.000000\tbun server.ts\n')} > "$SCENARIO_CSCB_RECORD"`,
    `printf '%s\\n' ${quote(JSON.stringify(row))} > "$SCENARIO_ROOT/row.json"`,
    `printf '%s\\n' ${quote(JSON.stringify(passive))} > "$SCENARIO_ROOT/passive.json"`,
    `printf '%s' ${quote(events.map(event => JSON.stringify(event) + '\n').join(''))} > "$SCENARIO_AD_ROOT/ad-trail.jsonl"`,
    `printf '%s\\n' ${quote(JSON.stringify(tick))} > "$SCENARIO_ROOT/tick"`,
    `printf '%s\\n' ${quote(JSON.stringify(held))} > "$SCENARIO_ROOT/held"`,
    '_scenario_query_prep() { _scenario_record_load "$SCENARIO_CSCB_RECORD"; }',
    'ad_store_peek() { [[ "$*" == cscb_pendleft ]] || fail "unexpected passive read: $*"; printf observed > "$SCENARIO_ROOT/passive-read"; jq -c . "$SCENARIO_ROOT/passive.json"; }',
    `ad_capture() {
      [[ "$*" == "get --instance-id cscb_pendleft" ]] || fail "unexpected active call: $*"
      [[ -f "$SCENARIO_ROOT/passive-read" ]] || fail "active read before passive observation"
      printf '%s' ${quote(`call\t${((pendingLaunch + observedAt) / 1000).toFixed(6)}\t888001\t99\tbash verifier\tget --instance-id ${pendingId}\n`)} >> "$SCENARIO_AD_SHIM_LOG"
      printf 'verifier-get\\n'
      AD_RC=0; AD_OUT="$SCENARIO_ROOT/row.json"; AD_ERR="$SCENARIO_ROOT/err"; : > "$AD_ERR"
      printf '%s' ${pendingLaunch + (options.readCompletedAt ?? observedAt)} > "$SCENARIO_ROOT/clock"
    }`,
    `pid_alive() { ${options.running || options.sequence ? 'return 0' : 'return 1'}; }`,
    '_scenario_pid_gone() { ! pid_alive "$1"; }',
    `ad_mark_producer_gone() {
      printf 'producer-probe=%s\\n' "$1"
      ${options.sequence ? '[[ "$(head -n 1 "$SCENARIO_ROOT/stage")" == 2 ]] || return 1' : ''}
      case "$1" in
        ${probeCases}
        *) fail "unexpected producer probe: $1" ;;
      esac
    }`,
    `fixture_tmux() {
      case "$*" in
        *'@ad_owner'*) printf '%s\\n' ${quote(`ad1 ${options.holder === 'token' ? 'changed-token' : 'leftover-token'} $7 ${pendingId} fixture-store`)} ;;
        *'@ad_pane'*) printf '%s\\n' ${quote(`${options.holder === 'token' ? 'changed-token' : 'leftover-token'} %9`)} ;;
        *'session_name} #{session_id} #{pane_id}'*) printf '%s\\n' ${quote(`${pendingSession} ${options.holder === 'id' ? '$8' : '$7'} ${options.holder === 'pane' ? '%10' : '%9'}`)} ;;
        *'pane_id'*) printf '%s\\n' ${quote(options.holder === 'pane' ? '%10' : '%9')} ;;
        *'session_id'*) printf '%s\\n' ${quote(options.holder === 'id' ? '$8' : '$7')} ;;
        *) fail "unexpected tmux metadata request: $*" ;;
      esac
    }`,
    '_scenario_tmux() { fixture_tmux "$@"; }',
    'timeout() { [[ "$1" == 3 && "$2" == fixture_tmux ]] || fail "unexpected timeout command: $*"; shift 2; fixture_tmux "$@"; }',
    `printf '%s' ${pendingLaunch + observedAt} > "$SCENARIO_ROOT/clock"`,
    'now_ms() { read -r fixture_now < "$SCENARIO_ROOT/clock" || :; printf \'%s\\n\' "$fixture_now"; }',
    '_scenario_monotonic_ms() { local fixture_clock; read -r fixture_clock < "$SCENARIO_ROOT/clock" || :; printf \'%s\\n\' "$(( fixture_clock - PEND_LAUNCH_MS ))"; }',
    `fixture_advance() {
      read -r fixture_stage < "$SCENARIO_ROOT/stage" || :
      fixture_stage=$(( fixture_stage + 1 )); printf '%s\\n' "$fixture_stage" > "$SCENARIO_ROOT/stage"
      ${options.sequence ? `
      if (( fixture_stage == 1 )); then
        jq -c . "$SCENARIO_ROOT/tick" > "$SCENARIO_AD_ROOT/ad-trail.jsonl"
      elif (( fixture_stage == 2 )); then
        jq -c . "$SCENARIO_ROOT/held" >> "$SCENARIO_AD_ROOT/ad-trail.jsonl"
        printf '%s' ${quote(ends)} > "$SCENARIO_AD_SHIM_LOG.ends"
      fi` : ''}
      if (( fixture_stage > 2 )); then printf '%s' $(( PEND_LAUNCH_MS + BOUND_MS + SETTLE_S * 1000 + 1 )) > "$SCENARIO_ROOT/clock"; fi
    }`,
    'printf \'0\\n\' > "$SCENARIO_ROOT/stage"',
    'sleep() { fixture_advance; }',
    `_scenario_poll_until() {
      shift
      local fixture_try
      for fixture_try in 0 1 2 3; do
        if "$@"; then return 0; fi
        fixture_advance
      done
      return 1
    }`,
    's19_pending_marked',
    'printf \'latch-session=%s\\n\' "${S19_SESSION[${PEND_KEY}]:-unset}"',
    'printf \'publication-stage=%s\\n\' "$(head -n 1 "$SCENARIO_ROOT/stage")"',
  ].join('\n'))
  expect(result.stderr).not.toMatch(/unbound variable|command not found|unexpected (?:active|passive|tmux|timeout)/)
  return { ...result, projections: { seed, passive, get: row, held } }
}

test.each(['absent', 'both'] as const)('b.3mw TR5 real missing projections pass with %s pair', pair => {
  const result = pendingMark({ pair })
  expect(result.status, result.stderr).toBe(0)
  const { seed, passive, get, held } = result.projections
  expect(seed.state).toBe('pending')
  expect(seed.launch_started_at).toBe(pendingLaunch)
  expect(seed.launch_token).toBe('seeded-row-token')
  expect(passive.state).toBe('missing')
  expect(passive.launch_token).toBe(seed.launch_token)
  expect(Object.hasOwn(passive, 'launch_started_at')).toBe(false)
  expect(Object.hasOwn(passive, 'session_id')).toBe(false)
  expect(get.session_id).toBe('')
  expect(Object.hasOwn(get, 'launch_started_at')).toBe(false)
  expect(Object.hasOwn(get, 'launch_token')).toBe(false)
  expect(held.launch).toBeNull()
  expect(result.stdout).toContain(`latch-session=${pendingSession}`)
})

for (const pair of ['absent', 'both'] as const) {
  test(`b.3mw TR5 ${pair} pair rejects a foreign passive launch token`, () => {
    const result = pendingMark({ pair, passive: { launch_token: 'another-launch-token' } })
    expect(result.status, result.stdout).toBe(1)
    expect(result.stderr).toContain('passive mark belongs to another launch')
    expect(result.stdout).not.toContain('verifier-get')
  })
  test(`b.3mw TR5 ${pair} pair rejects a seed from another launch`, () => {
    const result = pendingMark({ pair, seed: { launch_started_at: pendingLaunch - 1 } })
    expect(result.status, result.stdout).toBe(1)
    expect(result.stderr).toContain('invalid pending seed identity')
    expect(result.stdout).not.toContain('verifier-get')
  })
}

test('b.3mw test-16 accepts a strictly confirmed lost pair and initializes the later latch session', () => {
  const result = pendingMark()
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(`latch-session=${pendingSession}`)
  expect(result.stdout).toMatch(/(?:lost|unavailable|absent)/i)
})

test.each(['tick', 'held'] as const)('b.3mw test-16 rejects a settled partial pair: %s only', pair => {
  const result = pendingMark({ pair })
  expect(result.status, result.stdout).toBe(1)
})

test('b.3mw test-16 retains the complete valid pair path', () => {
  const result = pendingMark({ pair: 'both' })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(`latch-session=${pendingSession}`)
})

test('b.3mw test-16 can prove a lost pair after process exit without an optional completion sidecar', () => {
  const result = pendingMark({ noEnds: true })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(`latch-session=${pendingSession}`)
  expect(result.stdout).toContain('producer-probe=777001')
})

const invalidPendingSeeds: { label: string; seed: PendingRecord; launchToken?: string }[] = [
  { label: 'not pending', seed: { state: 'missing' } },
  { label: 'wrong instance', seed: { instance_id: 'cscb_foreign' } },
  { label: 'wrong launch', seed: { launch_started_at: pendingLaunch - 1 } },
  { label: 'wrong token', seed: { launch_token: 'different-launch-token' } },
  { label: 'same token as leftover', launchToken: 'leftover-token', seed: { launch_token: 'leftover-token' } },
  ...['session_id', 'pid', 'proc_starttime', 'pane_id', 'pane_pid', 'pane_starttime', 'tmux_server_pid',
    'tmux_server_started', 'tmux_server_starttime'].map(field => ({ label: `recorded ${field}`, seed: { [field]: 'recorded-identity' } })),
]
test.each(invalidPendingSeeds)('b.3mw TR1 invalid seed reaches and fails the seed gate: $label', ({ seed, launchToken }) => {
  const result = pendingMark({ seed, launchToken })
  expect(result.status, result.stdout).toBe(1)
  expect(result.stdout).not.toContain('verifier-get')
  expect(result.stderr).toContain('invalid pending seed identity')
})

test.each([
  { label: 'launch', row: { launch_started_at: pendingStamp(-1) }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'launch field null', row: { launch_started_at: null }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'instance', row: { instance_id: 'cscb_foreign' }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'state', row: { state: 'ended' }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'session ID', row: { session_id: 'old-session' }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'session ID null', row: { session_id: null }, error: 'no confirmed tmux missing mark of the seeded row' },
  { label: 'session name', row: { tmux_session_name: 'wrong-session' }, error: 'no confirmed tmux missing mark of the seeded row' },
])('b.3mw TR1 valid passive snapshot then invalid active $label reaches the get gate', ({ row, error }) => {
  const result = pendingMark({ row })
  expect(result.status, result.stdout).toBe(1)
  expect(result.stdout).toContain('verifier-get')
  expect(result.stderr).toContain(error)
})

test.each([pendingGrace - 1, pendingBound + pendingSettle + 1].map(at => ({ at })))('b.3mw TR1 confirmation at $at is rejected with observation still inside the deadline', ({ at }) => {
  const result = pendingMark({ at, observedAt: pendingGrace + 2000 })
  expect(result.status, result.stdout).toBe(1)
  expect(result.stdout).toContain('verifier-get')
  expect(result.stderr).toContain('the confirmed mark is outside G to B plus settle')
})

test('b.3mw TR2 every eligible CSCB producer must finish, including the second caller', () => {
  const result = pendingMark({ callers: [
    { pid: 777001, end: 'exact', gone: false },
    { pid: 777002, end: 'absent', gone: false },
  ] })
  expect(result.status, result.stdout).toBe(1)
  expect(result.stdout).toContain('verifier-get')
  expect(result.stdout).toContain('producer-probe=777002')
  expect(result.stdout).not.toContain('producer-probe=777001')
  expect(result.stderr).toContain('partial recovery pair or producer completion unavailable inside B plus settle')
})

test('b.3mw TR2 two eligible CSCB producers with exact ends pass despite uncertain probes', () => {
  const result = pendingMark({ callers: [
    { pid: 777001, end: 'exact', gone: false },
    { pid: 777002, end: 'exact', gone: false },
  ] })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).not.toContain('producer-probe=')
  expect(result.stdout).toContain('CSCB candidate(s) 1 (get) or 2 (get)')
})

test('b.3mw TR2 one exact end is sufficient even when the PID probe is uncertain', () => {
  const result = pendingMark({ callers: [{ pid: 777001, end: 'exact', gone: false }] })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).not.toContain('producer-probe=')
})

test.each(['offset', 'pid', 'partial', 'duplicate'] as const)('b.3mw TR2 unusable %s end plus an uncertain producer cannot pass', end => {
  const result = pendingMark({ callers: [{ pid: 777001, end, gone: false }] })
  expect(result.status, result.stdout).toBe(1)
  expect(result.stdout).toContain('producer-probe=777001')
  expect(result.stderr).toContain('partial recovery pair or producer completion unavailable inside B plus settle')
})

test('b.3mw TR2 per-PID exit proof completes the second CSCB producer independently', () => {
  const result = pendingMark({ callers: [
    { pid: 777001, end: 'exact', gone: false },
    { pid: 777002, end: 'absent', gone: true },
  ] })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('producer-probe=777002')
  expect(result.stdout).not.toContain('producer-probe=777001')
})

test.each([false, true].map(foreign => ({ foreign })))('b.3mw TR3 delayed tick excludes the verifier get but retains foreign calls before the cut: foreign=$foreign', ({ foreign }) => {
  const result = pendingMark({ sequence: true, observedAt: pendingGrace + 101,
    tick: { ts: pendingStamp(pendingGrace + 101) }, held: { ts: pendingStamp(pendingGrace + 101) },
    callers: [{ pid: 777001, end: 'absent', gone: false },
      ...(foreign ? [{ pid: 777002, parent: 99, end: 'absent' as const, gone: false }] : [])],
  })
  expect(result.stdout).toContain('verifier-get')
  if (foreign) {
    expect(result.status, result.stdout).toBe(1)
    expect(result.stderr).toContain('no unambiguous caller could have made the confirmed mark')
    expect(result.stderr).toContain('ambiguous mark')
  } else {
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('publication-stage=2')
    expect(result.stdout).toContain('corroborated by the recovery tick/name-held pair')
  }
})

test.each([
  { pair: 'tick', tick: { reconciliation_reason: 'tmux_absent' } },
  { pair: 'tick', tick: { new_state: 'waiting' } },
  { pair: 'held', held: { source: 'ad_spawn' } },
  { pair: 'held', held: { row_result: 'not_inserted' } },
] satisfies PendingOptions[])('b.3mw test-16 cannot filter contradictory lone evidence into an absent pair: %j', options => {
  const result = pendingMark(options)
  expect(result.status, result.stdout).toBe(1)
})

test.each([
  { tick: { reconciliation_reason: 'tmux_absent' } }, { tick: { new_state: 'waiting' } },
  { tick: { prior_state: 'working' } }, { tick: { source: 'ad_spawn' } },
  { held: { source: 'ad_spawn' } }, { held: { row_result: 'not_inserted' } },
  { held: { tmux_session_id: '$8' } }, { held: { tmux_session_name: 'wrong-session' } },
  { duplicate: 'tick' }, { duplicate: 'held' },
] satisfies PendingOptions[])('b.3mw test-16 rejects contradictory or duplicate recovery evidence: %j', options => {
  const result = pendingMark({ pair: 'both', ...options })
  expect(result.status, result.stdout).toBe(1)
})

test.each([
  { confirmation: { status: 'not_confirmed' } }, { confirmation: { status: 'pending' } },
  { confirmation: { source: 'store' } }, { confirmation: { reason: 'tmux_name_held' } },
  { confirmation: { confirmed_at: null } }, { confirmation: { confirmed_at: 'not-a-time' } },
  { passive: { launch_started_at: pendingStamp(-1) } },
  { caller: 'foreign' }, { caller: 'ambiguous' }, { caller: 'none' },
  { holder: 'id' }, { holder: 'token' }, { holder: 'pane' }, { running: true },
  { externalSweep: true }, { kill: true },
] satisfies PendingOptions[])('b.3mw test-16 never accepts an unproven absent pair: %j', options => {
  const result = pendingMark(options)
  expect(result.status, result.stdout).toBe(1)
})

test.each([pendingGrace, pendingBound + pendingSettle])('b.3mw test-16 accepts confirmation exactly at the inclusive %s ms endpoint', at => {
  // Admit the verifier before the boundary; keep its completion exactly on it.
  const result = pendingMark({ at, observedAt: at - 1, readCompletedAt: at })
  expect(result.status, result.stderr).toBe(0)
})

test('b.3mw test-16 waits through 0/0 then 1/0 publication and accepts only the full 1/1 pair', () => {
  const result = pendingMark({ sequence: true })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('publication-stage=2')
  expect(result.stdout).toMatch(/corroborat/i)
  expect(result.stdout).toContain(`latch-session=${pendingSession}`)
})

test.each([
  [AGENT_DELIVERY_VERSION, 0],
  [AGENT_DELIVERY_RC_VERSION, 0],
  [AGENT_DELIVERY_LATER_PATCH, 0],
  [[deliveryPatch[0], deliveryPatch[1], deliveryPatch[2]! + 1].join('.'), 0],
  [AGENT_DELIVERY_LATER_MINOR, 0],
  [PRE_AGENT_DELIVERY_AD_VERSION, 1],
] as const)('test 75 runtime qualification on %s exits %s', (version, status) => {
  const source = readFileSync(join(integration, 'test-75-fmk-agent-delivery-upgrade.sh'), 'utf8')
  const check = source.match(/^CLIENT_RECORD=.*\n([^\n]+)/m)![1]!
  const result = run([
    declaration(scenario, 'ad_release_at_least'),
    'CLIENT_RECORD="$SCENARIO_ROOT/release.json" SCENARIO_FIXTURES=fixtures',
    `printf '%s\\n' ${quote(JSON.stringify({ version }))} > "$CLIENT_RECORD"`,
    // Only the image-only value printer is substituted; run the actual
    // qualification line and comparison helper with the exported floor.
    `bun() { [[ "$#" == 2 && "$1" == "$SCENARIO_FIXTURES/fmk-texts.ts" && "$2" == AGENT_DELIVERY_FLOOR_VERSION ]] || return 1; printf '%s' ${quote(AGENT_DELIVERY_VERSION)}; }`,
    check,
  ].join('\n'))
  expect(result.status, result.stderr).toBe(status)
})

test.each([
  { release: '0.18.0', count: 1, status: 0 },
  { release: '0.17.4', count: 2, status: 0 },
  { release: '0.18.0', count: 2, status: 1 },
  { release: '0.17.4', count: 1, status: 1 },
])('stub stop-line total on $release is version-specific ($count)', ({ release, count, status }) => {
  const source = readFileSync(join(integration, 'test-0-fmk-harness-self-check.sh'), 'utf8')
  const result = run([
    `ad_release_at_least() { [[ '${release}' == 0.18.0 ]]; }`,
    'SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/ad.log"',
    'SCENARIO_TMUX_SHIM_LOG="$SCENARIO_ROOT/tmux.log"',
    'REFIRE_AD_BEFORE=0 REFIRE_CSCB_BEFORE=0',
    `for (( i=0; i<${count}; i++ )); do printf 'stop\\t1.000000\\t100\\t99\\tparent\\tstop\\n'; done > "$SCENARIO_AD_SHIM_LOG"`,
    'line_count() { echo 1; }',
    'window_copy() { mkdir -p "$1"; cp "$SCENARIO_AD_SHIM_LOG" "$1/agent-director-shim.log"; }',
    'on_files() { [[ "$2" != cscb_ad_count ]] || echo 0; }',
    'cscb_ad_count() { echo 0; }',
    'expect_on_files() { :; }',
    ...['_scenario_to_us', '_scenario_split_line'].map(name => declaration(scenario, name)),
    declaration(source, 'leg_stub_lines_not_cscb'),
    'leg_stub_lines_not_cscb',
  ].join('\n'))
  expect(result.status).toBe(status)
})

test('test 23 postpones permission discovery only for the Part 2 latch life', () => {
  const source = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
  // Stop before any server/AD work; execute the real config call in its caller.
  const configureLatchLife = declaration(source, 'p2_latch_life').split('    n=$(( ')[0] + '}\n'
  const pollValue = source.match(/^POLL_INTERVAL_MS=.*$/m)
  expect(pollValue).not.toBeNull()
  const result = run([
    'P1_KEYS=(labelnote); P2_KEYS=(nostart); REFUSAL_KEYS=(noadapter goalhelper)',
    'declare -A PERSONA_NAME=() PERSONA_CREDS=() PERSONA_WORK=() PERSONA_CHANNEL=() POSTS_BEFORE=()',
    'for key in "${P1_KEYS[@]}" "${P2_KEYS[@]}" "${REFUSAL_KEYS[@]}"; do',
    '  PERSONA_NAME[$key]="$key"; PERSONA_CREDS[$key]="$SCENARIO_ROOT/$key.json"',
    '  PERSONA_WORK[$key]="$SCENARIO_ROOT/$key"; PERSONA_CHANNEL[$key]="channel-$key"',
    'done',
    'SCENARIO_PORT=12345 TEST_TIMER_BLOCK=\'{"latch_recheck_interval_ms":45000}\'',
    `fmk_text() { [[ "$*" == MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS ]] || fail 'wrong poll interval export'; echo ${MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS}; }`,
    declaration(source, 'fmk_value'), pollValue![0],
    'write_config() { jq -c .; }; post_count() { echo 0; }',
    'reset_state_dir() { [[ "$1" == latch-life ]]; }',
    declaration(source, 'write_personas_config'), configureLatchLife,
    'write_personas_config "${P1_KEYS[@]}"',
    'p2_latch_life',
    'write_personas_config "${P1_KEYS[@]}"',
  ].join('\n'))
  expect(result.status, result.stderr).toBe(0)
  const configs = result.stdout.trim().split('\n').map(line => JSON.parse(line))
  expect(configs).toHaveLength(3)
  expect(configs[0].agent_director_poll_interval_ms).toBeUndefined()
  expect(configs[1].agent_director_poll_interval_ms).toBe(MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS)
  expect(configs[2]).toEqual(configs[0])
  expect(configs[1].personas.map((persona: { name: string }) => persona.name)).toEqual(['labelnote', 'nostart', 'noadapter', 'goalhelper'])
  expect(configs[1].health_check_interval).toBe(0)
  expect(configs[1].test_timer_overrides).toEqual(configs[0].test_timer_overrides)
})

test.each(['noadapter', 'goalhelper'] as const)('test 23 %s keeps its exact refusal budget on the saved startup order', key => {
  const source = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
  // Projected call order from j20261222115955-23a46c's saved shim, including
  // the poller list and extra get at 380/359. Keep only relevant argv flags;
  // no external evidence file or live process is needed to replay the checker.
  const id = `cscb_${key}`, parent = 14777
  const calls = key === 'noadapter' ? [
    [322, '1797941049.075966', 'get', 15017], [336, '1797941049.241983', 'get', 15129],
    [380, '1797941051.486331', 'get', 15617], [392, '1797941051.650586', 'spawn', 15725],
    [395, '1797941051.708924', 'get', 15770], [397, '1797941051.733082', 'resume', 15797],
  ] as const : [
    [313, '1797941048.962914', 'get', 14864], [337, '1797941049.251347', 'get', 15137],
    [359, '1797941051.257612', 'get', 15434], [399, '1797941051.737865', 'spawn', 15803],
    [400, '1797941051.945850', 'get', 15816], [402, '1797941052.280798', 'resume', 15836],
  ] as const
  const action = key === 'noadapter' ? 'resume-refuse-adapter' : 'resume-refuse-cleanup'
  const row = (pos: number, time: string, verb: string, pid: number, target = id, args = `--instance-id ${id}`) =>
    [pos, time, parent, verb, target, args, pid].join('\t')
  const lists = [row(309, '1797941048.895643', 'list', 14827, '-', '--label service=cscb'),
    row(353, '1797941051.122934', 'list', 15364, '-', '--label service=cscb')]
  const fault = Array.from({ length: calls[5][0] }, () => '').concat([
    `fault\t1797941052.284375\t${calls[5][3]}\t${parent}\tparent\tresume instance=${id} ${action} 1`,
  ]).join('\n')
  for (const mode of ['without-poll-get', 'saved-poll-get', 'batch-read', 'after-refusal'] as const) {
    const rows = [...lists, ...calls.filter((_, index) => index !== 2 || mode === 'saved-poll-get')
      .map(([pos, time, verb, pid]) => row(pos, time, verb, pid)),
      ...(mode === 'batch-read' ? [row(381, '1797941051.495521', 'get-many', 1, '-', id)] : []),
      ...(mode === 'after-refusal' ? [row(404, '1797941052.949871', 'get', 1)] : []),
    ].sort((a, b) => Number(a.split('\t')[0]) - Number(b.split('\t')[0])).join('\n')
    const result = run([
      'SLACK_STATE_DIR="$SCENARIO_ROOT" SCENARIO_AD_SHIM_LOG="$SCENARIO_ROOT/shim"',
      'CALL_RESUME=resume CALL_PLAIN_SPAWN=plain-spawn',
      `declare -A PERSONA_ID=([${key}]=${id}) REFUSAL_ACTION=([${key}]=${action})`,
      'fmk_value() { echo summary; }; expect_count() { [[ "$2" == 1 ]]; }',
      '_scenario_scan() { echo "[2026-12-22T12:04:09.086Z] summary"; }',
      `_scenario_cscb_ad_rows() { printf '%s\n' ${quote(rows)}; }`,
      `_scenario_complete_log() { printf '%s\n' ${quote(fault)}; }`,
      ...['us_of', 'log_line_us', 'round_call_is', 'check_refusal_calls'].map(name => declaration(source, name)),
      `check_refusal_calls ${key} server ${parent} 303 410 1`,
    ].join('\n'))
    expect(result.status, `${mode}: ${result.stderr}`).toBe(mode === 'without-poll-get' ? 0 : 1)
    if (mode === 'saved-poll-get') expect(result.stderr).toContain(`expected plain collision spawn at ${calls[2][0]}`)
    if (mode === 'batch-read') expect(result.stderr).toContain('unexpected batch read')
    if (mode === 'after-refusal') expect(result.stderr).toContain('after refused resume')
  }
})

test.each(['latched', 'relatched', 'leftover', 'other-persona'] as const)('test 23 launch-start guard detects %s using real latch lines', kind => {
  const source = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
  const key = 'nostart'
  const record = {
    sessionName: `slack_bot_${key}`, latchCase: LATCH_CASE_LAUNCH_START_NOT_RECORDED,
    refusedOperation: REFUSED_OPERATION_NONE, rowState: latchRowStateRead('pending'),
  } as const
  const latched = conflictLatchSetLine(key, record)
  const relatched = conflictLatchSetLine(key, record, LATCH_CASE_LEFTOVER)
  const line = kind === 'latched' ? latched : kind === 'relatched' ? relatched
    : kind === 'leftover' ? conflictLatchSetLine(key, { ...record, latchCase: LATCH_CASE_LEFTOVER })
    : conflictLatchSetLine('someone_else', record)
  assertNoLeak({ line, latched, relatched })
  const result = run([
    'TEST_NAME=fixture SLACK_STATE_DIR="$SCENARIO_ROOT"',
    `NS_KEY=${key} CASE_LAUNCH_START=${LATCH_CASE_LAUNCH_START_NOT_RECORDED}`,
    `declare -A PERSONA_ID=([${key}]=cscb_${key}) PERSONA_CHANNEL=([${key}]=channel) POSTS_BEFORE=([${key}]=0)`,
    'LATCH_LIFE_MS=1 LATCH_LIFE_MARK=0 LAUNCH_START_HEAD=notice SCENARIO_SEP=$\'\\034\'',
    `HEAD_LATCHED=${quote(latched.slice(0, latched.indexOf('case=') + 5))}`,
    `HEAD_RELATCHED=${quote(relatched.slice(0, relatched.indexOf('case=') + 5))}`,
    `printf '%s\\n' ${quote(line)} > "$SLACK_STATE_DIR/server.log"`,
    `ad_missing_tick() { printf '%s\\n' '{"source":"ad_recovery"}'; }`,
    `ad_mark_caller() { printf '1\\t1.000000\\t42\\tget\\tcscb\\n2\\t1.000500\\t43\\tstatus\\tcscb\\n'; }`,
    'fmk_text() { [[ "$1" == conflictLatchSetLineHead ]] || exit 1; if [[ "$3" == latched ]]; then echo "$HEAD_LATCHED"; else echo "$HEAD_RELATCHED"; fi; }',
    'latch_lines_of() { :; }',
    'posts_holding() { HOLDING=(); }',
    ...['matcher', '_scenario_scan', 'count_log'].map(name => declaration(scenario, name)),
    declaration(source, 'check_launch_start_marked'),
    'check_launch_start_marked',
  ].join('\n'))
  if (kind === 'latched' || kind === 'relatched') {
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${key} ${kind} on a missing launch start`)
  } else {
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
  }
})

type SweepGetFault = 'none' | 'missing' | 'duplicate' | 'before-list' | 'position-before-list' | 'wrong-parent' | 'wrong-id' | 'at-list' | 'at-latch' | 'only-after-latch' | 'other-call-before-latch' | 'list-after-latch' | 'confirmation-position' | 'confirmation-time'

/** Execute only the real ordering assertion over synthetic shim rows; no scenario/AD/tmux execution. */
function sweepLatchOrdering(key: 'labelnote' | 'nostart', fault: SweepGetFault) {
  const source = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
  const id = `cscb_${key}`, expectedGets = key === 'nostart' ? 2 : 1
  const row = (pos: number, time: string, parent = 42, verb = 'get', args = `--instance-id ${id}`) => [pos, time, parent, verb, id, args].join('\t')
  const early = row(fault === 'before-list' || fault === 'position-before-list' ? 9 : 11,
    fault === 'before-list' ? '1.900000' : fault === 'at-list' ? '2.000000' : fault === 'at-latch' ? '3.000000' : '2.500000',
    fault === 'wrong-parent' ? 99 : 42, 'get', `--instance-id ${fault === 'wrong-id' ? `${id}_other` : id}`)
  const beforeLatch = [early, ...(expectedGets === 2 ? [row(fault === 'confirmation-position' ? 11 : 12,
    fault === 'confirmation-time' ? '2.400000' : '2.600000')] : [])]
  const rows = [
    ...(fault === 'only-after-latch' ? [] : fault === 'missing' ? beforeLatch.slice(0, expectedGets - 1) : beforeLatch),
    ...(fault === 'duplicate' ? [row(11 + expectedGets, '2.650000')] : []),
    ...(fault === 'other-call-before-latch' ? [row(11 + expectedGets, '2.700000', 42, 'send-keys')] : []),
    ...(fault === 'missing' ? [] : [row(12 + expectedGets, '3.500000')]),
  ].join('\n')
  return run([
    'TEST_NAME=fixture SLACK_STATE_DIR="$SCENARIO_ROOT" LATCH_PID=42 LATCH_LIFE_MARK=0',
    'INTERVAL_US=45000000 INTERVAL_S=45 SETTLE_S=30',
    `CASE_LAUNCH_START=${quote(LATCH_CASE_LAUNCH_START_NOT_RECORDED)}`,
    `declare -A PERSONA_ID=([${key}]=${id}) CASE_OF=([${key}]=${key === 'nostart' ? quote(LATCH_CASE_LAUNCH_START_NOT_RECORDED) : 'conflicting-labels'})`,
    `declare -A SESSION_OF=([${key}]=session) OP_OF=([${key}]=none) LATCH_ROW_OF=([${key}]=pending) LATCH_MARK=([${key}]=20) LATCH_US=() PERSONA_NAME=([${key}]=${key})`,
    `declare -A LATCH_SET_US=([${key}]=${fault === 'list-after-latch' ? 1900000 : 3000000})`,
    'printf "%s\\n" SET-LATCH > "$SLACK_STATE_DIR/server.log"',
    'fmk_text() { printf "%s\\n" SET-LATCH; }',
    `log_line_us() { echo ${fault === 'list-after-latch' ? 1900000 : 3000000}; }`,
    `ad_cscb_verb_between() { printf '%s\\n' ${quote('10\t2.000000\t42\tlist\t-\t--label service=cscb')}; }`,
    '_scenario_store_read() { printf ""; }',
    ...['us_of', 'secs_of', 'check_sweep_latch', 'check_cadence'].map(name => declaration(source, name)),
    `check_sweep_latch fixture ${key} ${quote(rows)}`,
    `echo "anchor=\${LATCH_US[${key}]}"`,
    `check_cadence fixture "\${LATCH_US[${key}]}" 47000000 47000000 none`,
  ].join('\n'))
}

test.each(['labelnote', 'nostart'] as const)('test 23 %s sweep latch requires its exact Full Row get count and retains the list timer', key => {
  const result = sweepLatchOrdering(key, 'none')
  expect(result.status).toBe(0)
  const count = key === 'nostart' ? 2 : 1
  expect(result.stdout).toContain(`accepted ${count} Full Row get(s) of cscb_${key}, last at shim line ${10 + count} (${count === 2 ? '2.600' : '2.500'}), parent 42`)
  expect(result.stdout).toContain('anchor=2000000')
})

const SWEEP_GET_FAULTS: ReadonlyArray<readonly [SweepGetFault, string]> = [
  ['missing', 'expected exactly'],
  ['duplicate', 'CSCB get(s)'],
  ['before-list', 'not strictly after its sweep list'],
  ['position-before-list', 'not strictly after its sweep list'],
  ['wrong-parent', "not a bot-server Full Row get with --instance-id"],
  ['wrong-id', "not a bot-server Full Row get with --instance-id"],
  ['at-list', 'not strictly after its sweep list'],
  ['at-latch', 'not strictly after its sweep list'],
  ['only-after-latch', 'expected exactly'],
  ['other-call-before-latch', "not a bot-server Full Row get with --instance-id"],
  ['list-after-latch', 'no CSCB list of the bot server'],
]

test.each((['labelnote', 'nostart'] as const).flatMap(key => SWEEP_GET_FAULTS.map(([fault, reason]) => [key, fault, reason] as const)))('test 23 %s sweep latch rejects %s', (key, fault, reason) => {
  const result = sweepLatchOrdering(key, fault)
  expect(result.status).toBe(1)
  const count = key === 'nostart' ? 2 : 1
  const exactReason = fault === 'missing' ? `${count - 1} bot-server Full Row get(s) of cscb_${key} between sweep list and latch, expected exactly ${count}`
    : fault === 'only-after-latch' ? `0 bot-server Full Row get(s) of cscb_${key} between sweep list and latch, expected exactly ${count}`
    : fault === 'duplicate' ? `more than ${count} CSCB get(s) of cscb_${key} before its latch` : reason
  expect(result.stderr).toContain(exactReason)
})

test.each(['confirmation-position', 'confirmation-time'] as const)('test 23 nostart rejects %s before the initial get', fault => {
  const result = sweepLatchOrdering('nostart', fault)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('the confirmation get of cscb_nostart does not follow its initial Full Row get')
})

test.each(['0.18.0', '0.17.4'])('test 19 leg G reads its pending launch without contaminating attribution on %s', release => {
  const source = readFileSync(join(integration, 'test-19-fmk-reuse.sh'), 'utf8')
  const leg = declaration(source, 't19_leg_missing_row')
  const reads = leg.slice(leg.indexOf('    wait_until "${ROW_WAIT_S}"'), leg.indexOf('    launch_s='))
  const row = JSON.stringify({ state: 'pending', launch_started_at: '2026-11-10T23:00:00.000Z' })
  const result = run([
    `ad_release_at_least() { [[ '${release}' == 0.18.0 ]]; }`,
    'AD_OUT="$SCENARIO_ROOT/read.json" AD_RC=0 ROW_WAIT_S=1 id=fixture step=fixture',
    `ad_store_peek() { printf '%s\\n' ${quote(row)}; }`,
    `ad_capture() { printf '%s\\n' "$1" >> "$SCENARIO_ROOT/calls"; printf '%s\\n' ${quote(row)} > "$AD_OUT"; }`,
    `ad_capture_retry() { [[ "$*" == 'get --instance-id fixture' ]] || fail 'unexpected retry read'; printf 'retry:%s\\n' "$1" >> "$SCENARIO_ROOT/calls"; printf '%s\\n' ${quote(row)} > "$AD_OUT"; }`,
    'wait_until() { shift 2; "$@"; }',
    ...['t19_row_state', 't19_row_is', 't19_row_get', 't19_row_pending_launched'].map(name => declaration(source, name)),
    reads,
    't19_row_is "$id" pending',
    '[[ "$launch_start" == 2026-11-10T23:00:00.000Z ]] || fail "lost launch timestamp"',
    release === '0.18.0' ? '[[ ! -s "$SCENARIO_ROOT/calls" ]] || fail "active harness read contaminated attribution"'
      : `[[ "$(< "$SCENARIO_ROOT/calls")" == ${quote('status\nretry:get\nstatus')} ]] || fail "legacy read order/helper/count changed"`,
  ].join('\n'))
  expect(result.status).toBe(0)
})

test('test 19 mark window retains epoch milliseconds under mawk', () => {
  const source = readFileSync(join(integration, 'test-19-fmk-reuse.sh'), 'utf8')
  const tickRead = source.split('\n').find(line => line.includes('tick="$(ad_missing_tick'))!.trim().replace(/\\$/, '')
  const result = run([
    'id=fixture MARK_TIME=1794351500.0001',
    `ad_missing_tick() { [[ "$2" == 1794351500000 ]] || fail "wrong epoch bound: $2"; echo '{}'; }`,
    tickRead,
  ].join('\n'))
  expect(result.status).toBe(0)
})

test.each([
  { kind: 'direct-status', error: '' },
  { kind: 'rule', error: '' },
  { kind: 'late-rule', error: "pending-row rule's missing line came after" },
  { kind: 'missing-get', error: 'no bot-server get' },
  { kind: 'harness-mark', error: "not the bot server's" },
  { kind: 'late-mark', error: "not from G" },
  { kind: 'early-mark', error: "not from G" },
  { kind: 'server-candidates', error: '' },
  { kind: 'other-server-candidate', error: "not the bot server's" },
])('test 17 scenario 11 accepts authoritative read recovery: $kind', ({ kind, error }) => {
  const source = readFileSync(join(integration, 'test-17-fmk-launch-pending.sh'), 'utf8')
  const leg = declaration(source, 'leg_fail_create')
  const start = leg.indexOf('        fc_marked_by_server "${step}"')
  const block = leg.slice(start, leg.indexOf('\n    else', start))
  const launch = 1794351500, next = launch + 90.064
  const mark = kind === 'late-mark' ? next + 1 : kind === 'early-mark' ? launch + 59 : launch + 90.05
  const ruleAt = kind === 'late-rule' ? next + 1 : next - 0.002
  const tick = JSON.stringify({ instance_id: 'row', source: 'ad_recovery', ts: new Date(mark * 1000).toISOString() })
  const hasRule = ['rule', 'late-rule', 'missing-get'].includes(kind)
  const result = run([
    'step=fixture TEST_NAME=fixture F_ID=row G_S=60 FC_POLL_S=1 F_REF=persona PENDING_ROW_HEAD=rule',
    `l_ms=${launch * 1000} l_s=${launch} g_at=${launch + 60} next_at=${next} spawn0=${launch}`,
    'srv=42 mark0=0 first_missing="" table=fixture log0=0',
    `ad_missing_tick() { printf '%s\\n' ${quote(tick)}; }`,
    // Every candidate is printed; a second one started after the first but inside the tick's millisecond.
    `ad_mark_caller() { printf '290\\t${mark.toFixed(6)}\\t${kind === 'harness-mark' ? 99 : 42}\\tstatus\\t${kind === 'harness-mark' ? 'other' : 'cscb'}\\n'; ${
      kind === 'server-candidates' || kind === 'other-server-candidate'
        ? `printf '291\\t${(mark + 0.0005).toFixed(6)}\\t${kind === 'other-server-candidate' ? 43 : 42}\\tget\\tcscb\\n';` : ''} }`,
    'calls() { :; }', // The observed direct-read path has no find-missing.
    `first_call_at() { ${kind === 'missing-get' ? ':' : `echo ${mark + 0.001}`}; }`,
    `log_hits() { ${hasRule ? `printf '1\\t${ruleAt}\\tget: missing\\n'` : ':'}; }`,
    declaration(source, 'seconds_between'),
    declaration(source, 'fc_marked_by_server'),
    block,
  ].join('\n'))
  if (error) {
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(error)
  } else {
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("by the bot server's status")
  }
})

test.each(['14-fmk-kill-fails', '21-fmk-teardown'])('test-%s passive pending read publishes its launch timestamp', name => {
  const source = readFileSync(join(integration, `test-${name}.sh`), 'utf8')
  const helper = `t${name.slice(0, 2)}_row_pending_launched`
  const result = run([
    'ad_release_at_least() { return 0; }',
    'AD_OUT="$SCENARIO_ROOT/stale.json"',
    `printf '%s\\n' '{"state":"pending","launch_started_at":"stale"}' > "$AD_OUT"`,
    `ad_store_peek() { printf '%s\\n' '{"state":"pending","launch_started_at":"2026-11-10T23:00:00.000Z"}'; }`,
    'ad_capture() { fail "a passive read called AD"; }',
    declaration(source, helper),
    `${helper} fixture`,
    `jq -e '.launch_started_at == "2026-11-10T23:00:00.000Z"' "$AD_OUT" > /dev/null`,
  ].join('\n'))
  expect(result.status).toBe(0)
})

test.each([
  { verb: 'status', parent: 42, role: 'cscb', status: 0 },
  { verb: 'get', parent: 42, role: 'cscb', status: 0 },
  { verb: 'list', parent: 42, role: 'cscb', status: 0 },
  { verb: 'find-missing', parent: 42, role: 'cscb', status: 0 },
  { verb: 'get', parent: 99, role: 'other', status: 1 },
  { verb: 'get', parent: 43, role: 'cscb', status: 1 },
  { verb: 'ambiguous', parent: 42, role: 'cscb', status: 1 },
  { verb: 'status', parent: 42, role: 'cscb', status: 0, second: 42 },
  { verb: 'status', parent: 42, role: 'cscb', status: 1, second: 43 },
  { verb: 'status', parent: 42, role: 'cscb', status: 1, second: 99 },
].map(c => ({ second: 'none' as number | 'none', ...c })))('pending-persona mark requires this server: $verb parent=$parent role=$role, second candidate $second', ({ verb, parent, role, status, second }) => {
  const source = readFileSync(join(integration, 'test-21-fmk-teardown.sh'), 'utf8')
  const result = run([
    'D_ID=row SERVER_PID=42 TEST_NAME=fixture',
    `ad_missing_tick() {
      [[ "$1" == row && "$2" == 1794351500000 ]] || fail 'wrong tick window or id'
      printf '%s\\n' '{"instance_id":"row","prior_state":"pending","new_state":"missing"}'
    }`,
    `ad_mark_caller() {
      [[ "$2" == 7 ]] || fail 'wrong shim window'
      ${verb === 'ambiguous' ? 'return 1' : `printf '8\\t1.100000\\t${parent}\\t${verb}\\t${role}\\n'`}
      ${second === 'none' ? '' : `printf '9\\t1.100500\\t${second}\\tget\\t${second === 99 ? 'other' : 'cscb'}\\n'`}
    }`,
    declaration(source, 't21_check_missing_mark'),
    't21_check_missing_mark fixture 1794351500.0001 7',
  ].join('\n'))
  expect(result.status).toBe(status)
})

// b.mve: the tick is stamped in millisecond .010 (it ends at .011000); the
// marking call M is the bot server's status at .010200.
const markTick = JSON.stringify({ instance_id: 'row', prior_state: 'waiting', source: 'ad_recovery', ts: '2023-11-14T22:13:20.010Z' })
const candidate = (pos: number, us: number, parent: number, verb: string, role = 'cscb') =>
  [pos, `1700000000.${us.toString().padStart(6, '0')}`, parent, verb, role].join('\t')

test.each([
  { parent: 42, role: 'cscb', status: 0 },
  { parent: 43, role: 'cscb', status: 1 },
  { parent: 99, role: 'other', status: 1 },
])('test 28 missing mark requires every candidate to be this server: second parent=$parent role=$role', ({ parent, role, status }) => {
  const source = readFileSync(join(integration, 'test-28-fmk-provenance.sh'), 'utf8')
  const start = source.lastIndexOf('if ad_release_at_least 0.18.0; then', source.indexOf('tick="$(ad_missing_tick "${ID_B}"'))
  const block = `${source.slice(start, source.indexOf('\n    sleep "${SETTLE_S}"', start))}\nfi`
  const rows = [candidate(5, 10200, 42, 'status'), candidate(6, 10600, parent, 'get', role)]
  const result = run([
    'ad_release_at_least() { return 0; }',
    'ID_B=row EDIT_MS_P=1700000000000 MARK_P=3 SERVER_PID=42 STEP=fixture TEST_NAME=fixture',
    `ad_missing_tick() {
      [[ "$1" == "$ID_B" && "$2" == "$EDIT_MS_P" ]] || fail 'wrong tick window or id'
      printf '%s\\n' ${quote(markTick)}
    }`,
    `ad_mark_caller() {
      [[ "$1" == ${quote(markTick)} && "$2" == "$MARK_P" ]] || fail 'wrong tick or shim window'
      printf '%s\\n' ${rows.map(quote).join(' ')}
    }`,
    block,
  ].join('\n'))
  expect(result.status).toBe(status)
  if (status === 1) {
    expect(result.stderr).toContain(`shim line 6, get at 1700000000.010600, parent ${parent}`)
    expect(result.stderr).toContain("not the bot server 42's")
  } else {
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('marked row missing')
  }
})

test.each([
  { name: 'the marking call alone', rows: [candidate(5, 10200, 42, 'status')], error: '', named: 'status at 1700000000.010200' },
  { name: 'two CSCB candidates', rows: [candidate(5, 10200, 42, 'status'), candidate(6, 10600, 43, 'get')], error: '', named: 'status or get at 1700000000.010200 or 1700000000.010600' },
  { name: 'a harness candidate', rows: [candidate(5, 10200, 99, 'status', 'other')], error: "is not CSCB's" },
  { name: 'a candidate after te', rows: [candidate(5, 10200, 42, 'status'), candidate(6, 10800, 42, 'get')], error: 'before a call that could have marked it (get at 1700000000.010800)' },
])('test 19 leg G bounds every candidate by the first missing read\'s return: $name', ({ rows, error, named }) => {
  const source = readFileSync(join(integration, 'test-19-fmk-reuse.sh'), 'utf8')
  const leg = declaration(source, 't19_leg_missing_row')
  const start = leg.lastIndexOf('    if ad_release_at_least 0.18.0; then', leg.indexOf('tick="$(ad_missing_tick "${id}"'))
  const block = `${leg.slice(start, leg.indexOf('\n    else', start))}\n    fi`
  const result = run([
    'ad_release_at_least() { return 0; }',
    'id=row step=fixture MARK_TIME=1700000000.000100 MARK_AD=3 missing_t=1700000000.010300 missing_te=1700000000.010700',
    `ad_missing_tick() { printf '%s\\n' ${quote(markTick)}; }`,
    `ad_mark_caller() {
      [[ "$2" == 3 && "\${3:-}" == "$missing_te" ]] || fail "ad_mark_caller: not bounded by te: $*"
      printf '%s\\n' ${rows.map(quote).join(' ')}
    }`,
    declaration(source, 't19_at_or_before'),
    block,
    'echo "named: $verb at $fm_t"',
  ].join('\n'))
  if (error) {
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(error)
  } else {
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`named: ${named}`)
  }
})

test.each([
  // The tick's millisecond ends by the status's start (.011000): every candidate must precede the status.
  { name: 'a read before the status', status: 11000, rows: [candidate(5, 10200, 42, 'list')], error: '' },
  { name: 'two reads before the status', status: 11000, rows: [candidate(5, 10200, 42, 'list'), candidate(6, 10600, 42, 'get')], error: '' },
  { name: 'a candidate logged after the status', status: 11000, rows: [candidate(5, 10200, 42, 'list'), candidate(10, 10600, 42, 'get')], error: 'is not before its clearing round\'s status (shim line 9)' },
  // The status began inside the tick's millisecond (.010900): it must be the only candidate.
  { name: 'the status alone', status: 10900, rows: [candidate(9, 10900, 42, 'status')], error: '' },
  { name: 'a read beside the status', status: 10900, rows: [candidate(5, 10200, 42, 'list'), candidate(9, 10900, 42, 'status')], error: 'shim line 5 (list at 1700000000.010200) could have made it beside the status' },
  { name: 'a read after the status', status: 10900, rows: [candidate(9, 10900, 42, 'status'), candidate(10, 10950, 42, 'get')], error: 'shim line 10 (get at 1700000000.010950) could have made it beside the status' },
  { name: 'one read that is not the status', status: 10900, rows: [candidate(5, 10200, 42, 'list')], error: 'not proven written before' },
  { name: 'a pause', status: 11000, rows: [candidate(5, 10200, 42, 'pause')], error: 'is not a CSCB active read' },
  { name: 'a harness read', status: 11000, rows: [candidate(5, 10200, 99, 'get', 'other')], error: 'is not a CSCB active read' },
])('test 23 pane-not-found mark holds for every candidate: $name', ({ status, rows, error }) => {
  const source = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
  const result = run([
    'TEST_NAME=fixture PN_CLEAR_MS=1700000000000 PN_END_MARK=4',
    `ad_missing_tick() { [[ "$1" == row && "$2" == "$PN_CLEAR_MS" ]] || fail 'wrong tick window or id'; printf '%s\\n' ${quote(markTick)}; }`,
    `ad_mark_caller() {
      [[ "$2" == "$PN_END_MARK" && -z "\${3:-}" ]] || fail "ad_mark_caller: wrong window: $*"
      printf '%s\\n' ${rows.map(quote).join(' ')}
    }`,
    'state_writes_of() { :; }',
    declaration(source, 'us_of'),
    declaration(source, 'check_pn_marked'),
    `check_pn_marked fixture row 9 1700000000.${status.toString().padStart(6, '0')} 1700000000.012000`,
  ].join('\n'))
  if (error) {
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(error)
  } else {
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('read it missing')
  }
})

// Preserve the cadence fixtures' helper names and contracts in their own scope.
{
/** Real test-23 assertions over synthetic records; no AD, server or timers. */
const integration = join(import.meta.dir, 'integration')
const script = readFileSync(join(integration, 'test-23-fmk-latch-recheck.sh'), 'utf8')
const scenario = readFileSync(join(integration, 'lib/scenario.sh'), 'utf8')
const declaration = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0] ?? ''
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const shim = (time: string, verb: string) => `call\t${time}\t100\t42\tparent\t${verb} --instance-id cscb_otherstore`
const decoder = ['_scenario_to_us', '_scenario_record_load', '_scenario_role_at', '_scenario_split_line', '_scenario_eval_words',
  '_scenario_decode_words', '_scenario_ad_verb', '_scenario_ad_id', '_scenario_us_text', '_scenario_read_log',
  '_scenario_shim_diagnostic', '_scenario_check_mark', '_scenario_in_window', '_scenario_cscb_ad_rows', 'ad_cscb_calls',
  '_scenario_log_mark', 'ad_shim_mark'].map(name => declaration(scenario, name))

function run(root: string, body: string[]) {
  const result = spawnSync('bash', ['-c', [
    'set -euo pipefail', 'fail() { echo "$*" >&2; exit 23; }',
    'require_ci_image() { :; }; require_scenario_home() { :; }',
    ...decoder,
    '_scenario_query_prep() { _scenario_record_load "$SCENARIO_CSCB_RECORD"; }',
    ...body,
  ].join('\n')], {
    env: hostSafeChildEnv(root, { tools: ['bash', 'awk', 'date', 'tail', 'cut', 'wc', 'tr', 'grep', 'sed', 'head', 'bun', 'rm'], extras: {
      SCENARIO_ROOT: join(root, 'scenario'), SCENARIO_AD_ROOT: join(root, 'scenario'), SCENARIO_AD_SHIM_LOG: join(root, 'scenario', 'shim'),
      SCENARIO_CSCB_RECORD: join(root, 'scenario', 'roles'), SCENARIO_FMK: '0',
      SCENARIO_FIXTURES: join(integration, 'fixtures'), CSCB_PKG_DIR: join(import.meta.dir, '..'),
      LATCH_EVIDENCE_DIR: join(root, 'results'),
    } }), encoding: 'utf8', timeout: 10000,
  })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  assertNoLeak([result.stdout, result.stderr])
  return result
}

function fixture() {
  const root = mkdtempSync('/tmp/fmk-latch-cadence-')
  mkdirSync(join(root, 'scenario'))
  writeFileSync(join(root, 'scenario', 'roles'), 'proc\tserver\t42\t1\t0.000000\n')
  return root
}

const latch = (session: string) => conflictLatchSetLine('otherstore', {
  sessionName: session, latchCase: LATCH_CASE_ANOTHER_STORE,
  refusedOperation: REFUSED_OPERATION_RESUME, rowState: latchRowStateRead('ended'),
})

function bringup({ late = false, read = '145.000000', noAnchor = false, stamp = '1970-01-01T00:01:40.000Z', mode = 'rounds' }: {
  late?: boolean, read?: string, noAnchor?: boolean, stamp?: string, mode?: 'rounds' | 'startup',
} = {}) {
  const root = fixture()
  try {
    const before = [shim(noAnchor ? '100.010000' : '99.990000', 'resume'), ...(late ? [shim('100.016000', 'get')] : [])]
    writeFileSync(join(root, 'scenario', 'shim'), before.join('\n') + '\n')
    writeFileSync(join(root, 'scenario', 'server.log'), `[${stamp}] ${latch('session')}\n`)
    return run(root, [
      'TEST_NAME=fixture LATCH_PID=42 LATCH_LIFE_MARK=0 START_WAIT_S=1 INTERVAL_US=45000000 INTERVAL_S=45 SETTLE_S=30',
      'SLACK_STATE_DIR="$SCENARIO_ROOT" SCENARIO_SEP=$\'\\034\' OI_KEY=ownid PN_KEY=panegone NS_KEY=nostart MIN_LATCHED_ROUNDS=2 CALL_NONE=none',
      'CALL_RESUME=resume CALL_PLAIN_SPAWN=plain-spawn CALL_REUSE_SPAWN=reuse-spawn CALL_PROBE=probe CALL_PENDING_READ=pending-read',
      'declare -A PERSONA_ID=([otherstore]=cscb_otherstore) CASE_OF=([otherstore]=another-store) OP_OF=([otherstore]=resume)',
      'declare -A LATCH_ROW_OF=([otherstore]=ended) REFUSED_OF=([otherstore]=resume) LATCH_MARK=() LATCH_US=() LATCH_SET_US=() SESSION_OF=() ROUNDS_FROM=()',
      'declare -A FREE_ROUNDS=([otherstore]=2) FREE_MARK=([otherstore]=99) FREE_POSTS=([otherstore]=1) POSTS_BEFORE=([otherstore]=0)',
      'declare -A CALL_OF=([otherstore]=none) READ_OF=() PREV_US=()',
      ...['matcher', '_scenario_scan'].map(name => declaration(scenario, name)),
      ...['us_of', 'secs_of', 'rows_count', 'check_cadence', 'round_call_is', 'latch_rounds', 'wait_latch_set',
        'log_line_us', 'p2_check_bringup_refusal', 'check_latched_rounds', 'skip_early_reads'].map(name => declaration(script, name)),
      `_scenario_poll_until() { return 0; }; fmk_text() { printf '%s\\n' ${quote(latch('SESSIONSLOT'))}; }`,
      'latch_lines_of() { :; }; calls_of() { :; }',
      'SCENARIO_FMK=1; wait_latch_set otherstore',
      'rows="$(ad_cscb_calls cscb_otherstore 0 "${LATCH_MARK[otherstore]}")"',
      'p2_check_bringup_refusal fixture otherstore "$rows"',
      'echo "anchor=${LATCH_US[otherstore]}"',
      ...(mode === 'startup' ? [
        `printf '%s\\n' ${quote(shim('101.000000', 'get'))} ${quote(shim('145.000000', 'status'))} >> "$SCENARIO_AD_SHIM_LOG"`,
        'skip_early_reads fixture otherstore',
        'echo "from=${ROUNDS_FROM[otherstore]}"',
      ] : [
        `printf '%s\\n' ${quote(shim(read, 'status'))} ${quote(shim((Number(read) + 45).toFixed(6), 'status'))} >> "$SCENARIO_AD_SHIM_LOG"`,
        'check_latched_rounds otherstore',
      ]),
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('test 23 on-time round ignores a post-arm pre-mark get as an anchor', () => {
  const result = bringup({ late: true })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('anchor=99990000')
  expect(result.stdout).toContain('round 1: read 45.010 s')
})

test('test 23 no late call retains the original anchor and cadence margin', () => {
  const result = bringup()
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('anchor=99990000')
  expect(result.stdout).toContain('round 1: read 45.010 s')
})

test.each([
  ['144.500000', 'less than the 45 s interval'],
  ['174.990001', 'more than the 45 s interval plus the 30 s settle'],
] as const)('test 23 first round at %s still fails its unchanged bound', (read, error) => {
  const result = bringup({ read })
  expect(result.status).toBe(23)
  expect(result.stderr).toContain(error)
})

test('test 23 first round just inside the original upper bound passes that round', () => {
  const result = bringup({ read: '174.989999' })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('round 1: read 74.999 s')
})

test.each([
  [{ noAnchor: true }, 'no CSCB call at or before the latch-set line'],
  [{ stamp: 'not-a-time' }, 'is not a time'],
] as const)('test 23 rejects missing pre-latch call or malformed latch time: %j', (options, error) => {
  const result = bringup(options)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(error)
})

test('test 23 startup exemption retains its boundary on a valid anchor', () => {
  const result = bringup({ mode: 'startup' })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain('anchor=99990000')
  expect(result.stdout).toContain('from=2')
})

test.each(['failure', 'pass', 'missing-shim'] as const)('test 23 Part 2 %s keeps only redacted failure artifacts outside cleanup', mode => {
  const root = fixture()
  const results = join(root, 'results')
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'latch-evidence')
  try {
    const first = shim('99.990000', 'resume') + ' --label note=🙂'
    const byteEnd = String(Buffer.byteLength(first + '\n' + shim('100.016000', 'get') + '\n'))
    const input = [first, shim('100.016000', 'get'), secret,
      `call\t100.020000\t100\t42\tparent\tget --instance-id ${secret}`, shim('100.021000', 'send-keys')].join('\n') + '\n'
    writeFileSync(join(root, 'scenario', 'shim'), input)
    const resumeEnd = String(Buffer.byteLength(first + '\n')), sendEnd = String(Buffer.byteLength(input))
    writeFileSync(join(root, 'scenario', 'shim.ends'), `end-v1\t100.019999\t${byteEnd}\t100\t42\t100.016000\n` +
      `end-v1\t100.019999\t${resumeEnd}\t100\t42\t99.990000\nend-v1\t100.022000\t${sendEnd}\t100\t42\t100.021000\n` +
      `${secret}\nend-v1\tpartial`)
    const trail = { event: 'ad.find_missing.tick', instance_id: 'cscb_otherstore', source: 'ad_recovery',
      prior_state: 'waiting', new_state: 'missing', ts: '1970-01-01T00:01:40.020Z', extra: secret }
    writeFileSync(join(root, 'scenario', 'ad-trail.jsonl'), [JSON.stringify(trail), secret,
      JSON.stringify({ ...trail, source: secret, prior_state: sentinelInMessage('latch-trail') })].join('\n') + '\n')
    writeFileSync(join(root, 'scenario', 'server.log'), `first ${sentinelInMessage('latch-evidence')}\n`)
    writeFileSync(join(root, 'scenario', 'server.log.1'), 'rotated latch line\n')
    mkdirSync(join(root, 'scenario', 'second'))
    writeFileSync(join(root, 'scenario', 'second', 'server.log'), 'second latch line\n')
    if (mode === 'missing-shim') {
      for (const name of ['shim', 'shim.ends', 'ad-trail.jsonl']) rmSync(join(root, 'scenario', name))
    }
    const result = run(root, [
      ...['_scenario_cleanup', 'on_failure'].map(name => declaration(scenario, name)),
      ...['pn_evidence_rows', 'latch_failure_evidence', 'pn_failure_evidence'].map(name => declaration(script, name)),
      'TEST_NAME=fixture SCENARIO_LOG_TAIL_LINES=0 LATCH_LIFE_MARK=0 LATCH_PID=42 INTERVAL_US=45000000',
      'RELABEL_EVENTS_MARK=3 RELABEL_EVENTS_MS=100010 RELABEL_CALLERS_MARK=1',
      'SLACK_STATE_DIR="$SCENARIO_ROOT"; _scenario_stop_dir() { :; }',
      '_SCENARIO_BEFORE_CLEANUP_HOOKS=(); _SCENARIO_SERVER_PIDS=(); _SCENARIO_TRACKED_PIDS=(); _SCENARIO_EXIT_HOOKS=(); _SCENARIO_FAILURE_HOOKS=()',
      '_SCENARIO_STATE_DIRS=("$SCENARIO_ROOT" "$SCENARIO_ROOT/second")',
      'declare -A LATCH_MARK=([otherstore]=2) LATCH_US=([otherstore]=99990000) LATCH_SET_US=([otherstore]=100000000)',
      'declare -A PERSONA_ID=([otherstore]=cscb_otherstore)',
      `LATCH_US[unsafe]=${quote(secret)}; LATCH_MARK[${quote(secret)}]=3; PERSONA_ID[unsafe]=${quote(sentinelInMessage('latch-id'))}`,
      script.match(/^on_failure pn_failure_evidence$/m)?.[0] ?? 'false',
      'trap _scenario_cleanup EXIT',
      mode === 'pass' ? 'exit 0' : 'fail "part 2 cadence failed"',
    ])
    expect(result.status).toBe(mode === 'pass' ? 0 : 23)
    expect(existsSync(join(root, 'scenario'))).toBe(false)
    if (mode === 'pass') expect(existsSync(results)).toBe(false)
    else {
      expect(existsSync(join(results, 'latch-records.json'))).toBe(true)
      const records = JSON.parse(readFileSync(join(results, 'latch-records.json'), 'utf8'))
      expect(records).toMatchObject({ LATCH_MARK: { otherstore: '2' }, LATCH_US: { otherstore: '99990000' }, LATCH_SET_US: { otherstore: '100000000' } })
      expect(records).toMatchObject({ RELABEL_EVENTS_MARK: '3', RELABEL_EVENTS_MS: '100010', RELABEL_CALLERS_MARK: '1' })
      expect(records.LATCH_US.unsafe).toMatch(/^invalid:sha256:[a-f0-9]{64}:bytes:[0-9]+$/)
      expect(records.PERSONA_ID.unsafe).toMatch(/^invalid:sha256:[a-f0-9]{64}:bytes:[0-9]+$/)
      expect(readFileSync(join(results, 'server-1.log'), 'utf8')).toContain('<redacted-token> <redacted-url>')
      expect(readFileSync(join(results, 'server-1.log.1'), 'utf8')).toBe('rotated latch line\n')
      expect(readFileSync(join(results, 'server-2.log'), 'utf8')).toBe('second latch line\n')
      const rows = readFileSync(join(results, 'agent-director-shim.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      if (mode === 'failure') {
        expect(rows[1]).toMatchObject({ line: '2', time: '100.016000', verb: 'get', id: 'cscb_otherstore', ppid: '42', role: 'cscb' })
        expect(rows[1].byte_end).toBe(byteEnd)
        expect(rows[2].invalid).toMatch(/^invalid:sha256:[a-f0-9]{64}:bytes:[0-9]+$/)
        expect(rows[3].id).toMatch(/^invalid:sha256:[a-f0-9]{64}:bytes:[0-9]+$/)
      } else expect(rows).toEqual([])
      const readRows = (name: string) => readFileSync(join(results, name), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      const ends = readRows('agent-director-shim.ends.jsonl'), ticks = readRows('ad-trail.jsonl')
      if (mode === 'failure') {
        expect(ends[0]).toEqual({ line: '1', kind: 'end-v1', end_upper: '100.019999', byte_end: byteEnd,
          pid: '100', ppid: '42', start: '100.016000', complete: true })
        expect(rows[0]).toMatchObject({ verb: 'resume', byte_end: resumeEnd })
        expect(rows[4]).toMatchObject({ verb: 'send-keys', byte_end: sendEnd })
        expect(ends[1]).toEqual({ line: '2', kind: 'end-v1', end_upper: '100.019999', byte_end: resumeEnd,
          pid: '100', ppid: '42', start: '99.990000', complete: true })
        expect(ends[2]).toEqual({ line: '3', kind: 'end-v1', end_upper: '100.022000', byte_end: sendEnd,
          pid: '100', ppid: '42', start: '100.021000', complete: true })
        expect(ends[3]).toMatchObject({ line: '4', invalid: expect.stringMatching(/^invalid:sha256:/), complete: true })
        expect(ends[4]).toMatchObject({ line: '5', invalid: expect.stringMatching(/^invalid:sha256:/), complete: false })
        expect(ticks[0]).toEqual({ line: '1', event: trail.event, instance_id: trail.instance_id, source: trail.source,
          prior_state: trail.prior_state, new_state: trail.new_state, ts: trail.ts })
        expect(ticks[1]).toMatchObject({ line: '2', invalid: expect.stringMatching(/^invalid:sha256:/) })
        expect(ticks[2].source).toMatch(/^invalid:sha256:/)
        expect(ticks[2].prior_state).toMatch(/^invalid:sha256:/)
      } else {
        expect(ends).toEqual([{ unavailable: true }])
        expect(ticks).toEqual([{ unavailable: true }])
      }
      assertNoLeak(writtenFile(results))
    }
    expect(result.stderr).not.toContain('panegone-evidence:')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
}
