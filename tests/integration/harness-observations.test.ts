/** Offline controls: extracted harness functions, inert replies, no AD/tmux/server. */
import { expectRejectionToThrow } from '../test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostSafeChildEnv } from '../test-helpers/host-safe-env.ts'
import { retryAdRead } from './fixtures/ad-read-retry.ts'
import * as killResumeProof from './fixtures/busy-kill-resume-proof.ts'

const scenario = readFileSync(join(import.meta.dir, 'lib/scenario.sh'), 'utf8')
const t23 = readFileSync(join(import.meta.dir, 'test-23-fmk-latch-recheck.sh'), 'utf8')
const driverSource = readFileSync(join(import.meta.dir, 'fixtures/busy-kill-resume-driver.ts'), 'utf8')
const declaration = (source: string, name: string) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]
const helper = (name: string) => declaration(scenario, name)
const guards = 'require_ci_image() { :; }; require_scenario_home() { :; }; fail() { echo "FAIL: $*" >&2; exit 1; }'
// b.o41 artifacts/shell-cases-history.txt: short cases peaked at 580.4 ms
// under host fork/exec load; 4 s leaves 1 s of Bun's default for assertions/cleanup.
const SHORT_SHELL_CHILD_LIMIT_MS = 4_000
// PN retains about 577 protective parser forks: at the guide's 30 ms/fork,
// about 17.3 s. b.o41 artifacts/shell-cases-history.txt: max 1,229.6 ms.
const PN_SHELL_CHILD_LIMIT_MS = 20_000
// Forty real jq fork/execs remain. b.o41 artifacts/shell-cases-history.txt:
// busy p99 855.4 ms, killed at 5,282.8 ms under host load (a lower bound).
const BUSY_SHELL_CHILD_LIMIT_MS = 15_000
// Leave room after spawnSync kills/reaps the child for output, assertions and
// scratch cleanup. The failing scheduler run returned the killed child promptly.
const SHELL_CASE_MARGIN_MS = 3_000
// b.o41 artifacts/shell-cases-history.txt and the host fork cost above size
// the child bound; this backstop leaves SHELL_CASE_MARGIN_MS after it returns.
const PN_SHELL_CASE_TIMEOUT_MS = PN_SHELL_CHILD_LIMIT_MS + SHELL_CASE_MARGIN_MS
// b.o41 artifacts/shell-cases-history.txt: the host fork/exec stall exceeded
// 5 s on forty jq launches; leave the named margin outside the child allowance.
const BUSY_SHELL_CASE_TIMEOUT_MS = BUSY_SHELL_CHILD_LIMIT_MS + SHELL_CASE_MARGIN_MS

function shell(body: string, files: Record<string, string> = {}, childLimitMs = SHORT_SHELL_CHILD_LIMIT_MS) {
  const root = mkdtempSync(join(process.env.HOME!, 'harness-observations-'))
  try {
    for (const [name, value] of Object.entries(files)) {
      const path = join(root, name)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, value, { mode: 0o700 })
    }
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${guards}\n${body}`], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'date', 'cat', 'cp', 'wc', 'tr', 'awk', 'head', 'grep'] }),
      encoding: 'utf8', timeout: childLimitMs,
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    return result
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test.each([42, 99])('PN retains the read at the old mark, owner=%s', parent => {
  const block = declaration(t23, 'p2_clearing_schedule').split('ROUND_END_MARK[${OI_KEY}]="$(ad_shim_mark)"')[1]!
    .split('    wait_rounds "part 2" "${PN_KEY}"')[0]!
  const result = shell(`
ad_release_at_least() { return 0; }; ad_shim_mark() { echo 576; }
${block}
_scenario_query_prep() { :; }; _scenario_role_at() { [[ "$1" == 42 ]]; }
ad_store_peek() { echo '{"labels":{"service":"cscb"}}'; }
SCENARIO_AD_SHIM_LOG="$HOME/shim"
${['_scenario_check_mark', '_scenario_in_window', '_scenario_to_us', '_scenario_split_line', '_scenario_read_log',
    '_scenario_shim_diagnostic', '_scenario_eval_words', '_scenario_decode_words', '_scenario_ad_verb', '_scenario_ad_id',
    '_scenario_us_text', '_scenario_mark_list_selects', 'ad_mark_caller'].map(helper).join('\n')}
calls="$(ad_mark_caller '{"instance_id":"row","prior_state":"waiting","source":"ad_recovery","ts":"2026-12-15T16:40:55.558Z"}' "$PN_END_MARK")"
[[ "$calls" == *$'576\\t1797352852.283666\\t${parent}\\tlist\\tcscb' ]] || fail 'unsafe or missing PN caller'
`, { shim: Array.from({ length: 575 }, (_, i) => `call\t1797352850.000000\t${1000 + i}\t42\tparent\tget --instance-id other`).concat([
    `call\t1797352852.283666\t110144\t${parent}\tparent\tlist --label service=cscb`,
    'call\t1797352855.632516\t110145\t42\tparent\tget --instance-id other',
  ]).join('\n') + '\n' }, PN_SHELL_CHILD_LIMIT_MS)
  expect(result.status).toBe(parent === 42 ? 0 : 1)
  if (parent === 99) expect(result.stderr).toContain('unsafe or missing PN caller')
}, PN_SHELL_CASE_TIMEOUT_MS)

test('dynamic Test 0 capture retains exactly one call for busy, then one for not-found', () => {
  const source = readFileSync(join(import.meta.dir, 'test-0-fmk-harness-self-check.sh'), 'utf8')
  // Execute the actual consumer through its exact count assertion. Its later
  // /proc/native parent assertions are covered by the image-only self-check.
  const consumer = declaration(source, 'leg_harness_call_log').split('    HARNESS_CALL_LINE=')[0] + '}\n'
  const result = shell(`
SCENARIO_ROOT="$HOME"; _SCENARIO_AD_COUNT=0
${fakeAd.replace('FAILURES', '1').replace('ERROR_REPLY', '{"err_name":"ErrStoreBusy"}')
    .replace('echo \'{"instance_id":"own","process_liveness":"alive"}\'', 'echo \'{"err_name":"ErrSpawnNotFound"}\' >&2; return 1')}
sleep() { :; }
call_count() { local count=0; [[ ! -f "$HOME/count" ]] || read -r count < "$HOME/count"; printf '%s\\n' "$count"; }
${helper('ad_capture')}
${consumer}
leg_harness_call_log
read -r count < "$HOME/count"
[[ "$count" == 1 ]] || fail 'first capture retried'
leg_harness_call_log
read -r count < "$HOME/count"
[[ "$count" == 2 ]] || fail 'second capture retried'
jq -e '.err_name=="ErrStoreBusy"' "$HOME/ad.1.err" >/dev/null
jq -e '.err_name=="ErrSpawnNotFound"' "$HOME/ad.2.err" >/dev/null
`)
  expect(result.status).toBe(0)
})

function timedDriver(replyDelay: number, start = 0, lateFinal = false) {
  const extract = (name: string, indent: number) => driverSource.match(new RegExp(`^${' '.repeat(indent)}async function ${name}\\([\\s\\S]*?^${' '.repeat(indent)}}`, 'm'))![0]
  const code = new Bun.Transpiler({ loader: 'ts' }).transformSync([
    extract('ad', 4), extract('until', 4), extract('observe', 6),
  ].join('\n')) + '\nreturn { ad, observe, until, answer: () => lastAnswer, launch: () => launch }'
  let now = start, gets = 0
  const events: any[] = []
  const take = { command: 'submitted', event: 'UserPromptSubmit', pid: 2, session_id: 's', text_hash: 'hash' }
  const fakeBun = {
    spawn(args: string[]) {
      const busy = args[1] === 'get' && ++gets === 1
      now += busy ? 1 : args[1] === 'get' ? replyDelay : lateFinal && gets >= 2 ? 500 : 1
      const delivered = now >= start + 250
      const answer = args[1] === 'get' ? { state: 'waiting', session_id: 's', busy_send: 'covered' } : {
        lookup: 'found', result: { final: delivered, class: delivered ? 'delivered_confirmed' : 'held', launch_token: 'token', session_id: 's' },
      }
      return { stdout: busy ? '' : JSON.stringify(answer), stderr: busy ? '{"err_name":"ErrStoreBusy"}' : '', exited: Promise.resolve(busy ? 1 : 0) }
    },
    async sleep(ms: number) { now += ms },
  }
  const context = new Function('retryAdRead', 'Bun', 'performance', 'record', 'proof', 'rows', 'takes', 'sleepUntil', `
    const binary='inert', identity=[], caller='caller', request='request', initial={pid:1,path:'old'}, session='s', delay=0, statFile='stat', control='control', textHash='hash';
    let lastAnswer=null, newWatch, launch, receipted=false;
    const observer={exitCode:null};
    const watches=()=>[{pid:2,session_id:'s',path:'/scratch/.config/agent-director/launch/token/wake'}];
    const checkWatch=()=>{};
    const resolve=x=>x, join=(...x)=>x.join('/'), basename=x=>x.split('/').at(-1), dirname=x=>x.slice(0,x.lastIndexOf('/'));
    const process={env:{HOME:'/scratch'}}, appendFileSync=()=>{};
    ${code}
  `)(retryAdRead, fakeBun, { now: () => now }, (event: string, fields: any) => events.push({ event, ...fields }),
    killResumeProof,
    () => [], () => now >= start + 250 ? [take] : [], async (at: number) => { now = Math.max(now, at) })
  return { context, events, clock: () => now, advance: (ms: number) => { now += ms } }
}

test.each(['before-force', 'after-force'])('timed %s consumer accepts in-window recovery and rejects late launch/take-in', async phase => {
  const origin = phase === 'after-force' ? 1000 : 0
  const good = timedDriver(1, origin)
  const accepted = await good.context.observe(origin, 500, phase)
  expect(good.context.answer()).not.toBeNull()
  expect(good.context.launch()).toBeDefined()
  expect(killResumeProof.classifyKillResume(accepted.answer, accepted.takes, accepted.launch)).toBe('delivered-new-launch')
  expect(good.clock()).toBe(origin + 500)
  const late = timedDriver(500, origin)
  const rejected = await late.context.observe(origin, 500, phase)
  // A late read can be kept in diagnostic events, but cannot publish launch
  // identity or late delivery/take-in into the consumer's accepted snapshot.
  expect(late.context.launch()).toBeUndefined()
  expect(late.events.filter(e => e.event === 'take-in' && e.consumed)).toHaveLength(0)
  expect(late.events.some(e => e.event === 'ad' && e.elapsed_ms >= 500 && e.late === true)).toBe(true)
  expect(killResumeProof.classifyKillResume(rejected.answer, rejected.takes, rejected.launch)).not.toBe('delivered-new-launch')
})

test.each(['before-force', 'after-force'])('timed %s consumer keeps an established launch but rejects a late Final', async phase => {
  const f = timedDriver(1, 0, true)
  const sample = await f.context.observe(0, 500, phase)
  expect(sample.launch).toBeDefined()
  expect(sample.answer.result.final).toBe(false)
  expect(f.events.some(e => e.event === 'ad' && e.answer?.result?.final === true && e.late === true)).toBe(true)
  expect(killResumeProof.classifyKillResume(sample.answer, sample.takes, sample.launch)).not.toBe('delivered-new-launch')
})

test('until rejects a callback that crosses its deadline after its AD read', async () => {
  const f = timedDriver(1)
  await expectRejectionToThrow(f.context.until('callback deadline', async () => { f.advance(30_001); return true }), 'callback deadline')
})

// Reviewed single-try exceptions from b.sfe Group B and the mixed helpers.
// Keys are file | enclosing function (or <top-level>) | complete verb.
const singleTryReads: Record<string, string> = {
  'test-0-fmk-harness-self-check.sh | row_state_is | get': 'Polled predicate tolerates an unavailable row.',
  'test-0-fmk-harness-self-check.sh | leg_operator_actions | get': 'Diagnostic read and b.npn negative read; neither fails on busy.',
  'test-0-fmk-harness-self-check.sh | leg_stop_status_failure | status': 'b.npn negative read expects failure.',
  'test-0-fmk-harness-self-check.sh | nested_seed_row_reported | get': 'Polled seeding predicate.',
  'test-0-fmk-harness-self-check.sh | nested_seed_row_quiescent | get': 'Polled quiescence predicate.',
  'test-13-fmk-switch-over.sh | row_state | get': 'Polled state predicate.',
  'test-14-fmk-kill-fails.sh | t14_upgrade_row_quiescent | get': 'Polled upgrade predicate.',
  'test-14-fmk-kill-fails.sh | t14_row_state | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-14-fmk-kill-fails.sh | t14_row_pending_launched | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-18-fmk-wedged.sh | t18_row_state | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-19-fmk-reuse.sh | t19_row_state | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-19-fmk-reuse.sh | t19_row_pending_launched | status': 'Polled pending predicate.',
  'test-19-fmk-reuse.sh | t19_row_waiting_new | get': 'Polled readiness predicate.',
  'test-20-fmk-old-binary.sh | row_state | get': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-21-fmk-teardown.sh | t21_row_state | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-21-fmk-teardown.sh | t21_row_pending_launched | status': 'Polled pending predicate.',
  'test-21-fmk-teardown.sh | t21_not_restarted_leg | list': 'b.npn negative read expects failure.',
  'test-24-fmk-stuck-launch.sh | end_worker_evidence | get': 'Diagnostic only; returns success with or without a row.',
  'test-26-fmk-timing-settings.sh | row_state | get': 'Polled state predicate.',
  'test-26-fmk-timing-settings.sh | t26_persona_states | get': 'Tolerant sampler inside the observation loop.',
  'test-26-fmk-timing-settings.sh | leg_call_timeout_low | get': 'Diagnostic row read.',
  'test-44-fmk-thread-burst.sh | seal_rows_finished | list': 'Polled finished predicate.',
  'test-49-fmk-model-effort.sh | t49_row_state | status': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-68-fmk-busy-send.sh | waiting | get': 'Polled waiting predicate.',
  'test-69-fmk-abandon-head.sh | row_waiting | get': 'Polled waiting predicate.',
  'test-72-fmk-agent-delivery.sh | t72_ready | get': 'Polled readiness predicate.',
  'test-72-fmk-agent-delivery.sh | t72_source_ready | get': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-72-fmk-agent-delivery.sh | t72_source_ended | get': 'Polled ended predicate.',
  'test-75-fmk-agent-delivery-upgrade.sh | t75_ready | get': 'Polled readiness predicate.',
  'test-75-fmk-agent-delivery-upgrade.sh | t75_stopped | get': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'test-76-fmk-typed-shutdown.sh | t76_row | get': 'Tolerant diagnostic row helper.',
  'test-76-fmk-typed-shutdown.sh | t76_finished | get': 'Polled finished predicate.',
  'test-77-fmk-persona-reactions.sh | t77_ready | get': 'Polled readiness predicate.',
  'lib/covered-regressions.sh | covered_regression_row | get': 'Mixed helper; one-shot callers use with_ad_read_retry.',
  'lib/membership-load.sh | reopen_ad_rows | get': 'Polled row readiness loop.',
}
const dynamicCaptures: Record<string, string> = {
  'lib/scenario.sh | ad_capture_retry | "$@"': 'Forward the retry policy to the raw capture.',
  'test-0-fmk-harness-self-check.sh | leg_harness_call_log | "${want[@]}"': 'Assert exactly one physical call; executable busy/not-found control above.',
}

function captureInventory(file: string, source: string) {
  const reads: { key: string; line: number }[] = [], dynamic: string[] = []
  const functions: { name: string; indent: string }[] = []
  const heredocs: { tag: string; tabs: boolean }[] = []
  for (const [index, line] of source.split('\n').entries()) {
    if (heredocs.length) {
      const doc = heredocs[0]!
      if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.tag) heredocs.shift()
      continue
    }
    const code = line.replace(/("(?:\\.|[^"\\])*"|'[^']*')|(^|\s)#.*$/g, (_, quoted: string | undefined) => quoted ?? '')
    const fn = code.match(/^(\s*)([a-zA-Z_][\w-]*)\(\)\s*[{(]/)
    if (fn) functions.push({ name: fn[2]!, indent: fn[1]! })
    const context = functions.at(-1)?.name ?? '<top-level>'
    for (const match of code.matchAll(/(?<!["'\w])ad_capture\s+(\S+)/g)) {
      const verb = match[1]!
      const key = `${file} | ${context} | ${verb}`
      if (['get', 'status', 'list', 'get-many'].includes(verb)) reads.push({ key, line: index + 1 })
      else if (!/^[a-z][a-z-]*$/.test(verb)) dynamic.push(key)
    }
    // Literal heredoc delimiters used by these scripts; <<< is a here-string.
    for (const match of code.matchAll(/(?<!<)<<(-?)(?!<)[ \t]*(['"]?)([a-zA-Z_][\w]*)\2/g)) {
      heredocs.push({ tag: match[3]!, tabs: match[1] === '-' })
    }
    if (functions.length && new RegExp(`^${functions.at(-1)!.indent}[})](?:\\s|$)`).test(line)) functions.pop()
    else if (fn && /[})]\s*$/.test(line.slice(fn[0].length))) functions.pop()
  }
  return { reads, dynamic }
}
const unsafeReads = (inventory: ReturnType<typeof captureInventory>) => inventory.reads
  .filter(read => !Object.hasOwn(singleTryReads, read.key)).map(read => `${read.key} (line ${read.line})`)

test('shell retry scope rejects unreviewed single-try reads and keeps dynamic argv explicit', () => {
  const unsafe: string[] = [], dynamic: string[] = []
  for (const file of readdirSync(import.meta.dir, { recursive: true }).filter(file => file.endsWith('.sh'))) {
    const inventory = captureInventory(file, readFileSync(join(import.meta.dir, file), 'utf8'))
    unsafe.push(...unsafeReads(inventory))
    dynamic.push(...inventory.dynamic)
  }
  expect(dynamic.sort()).toEqual(Object.keys(dynamicCaptures).sort())
  expect(unsafe.sort()).toEqual([])
})

test('shell retry scope rejects planted unsafe reads and accepts reviewed reads', () => {
  const source = [
    '# ad_capture get --instance-id comment',
    'true # ad_capture status --instance-id comment',
    "cat <<'BODY'", 'ad_capture list', 'BODY',
    'cat <<-BODY', '\tad_capture status', '\tBODY',
    'row_state_is() {', '    ad_capture get --instance-id polled', '}',
    'ad_capture get-many first second',
    'if ad_capture status --instance-id unsafe; then :; fi',
    'ad_capture get-delivery --instance-id one',
    'ad_capture_retry get --instance-id retried',
  ].join('\n')
  const inventory = captureInventory('test-0-fmk-harness-self-check.sh', source)
  expect(inventory.reads.map(read => read.key)).toEqual([
    'test-0-fmk-harness-self-check.sh | row_state_is | get',
    'test-0-fmk-harness-self-check.sh | <top-level> | get-many',
    'test-0-fmk-harness-self-check.sh | <top-level> | status',
  ])
  expect(unsafeReads(inventory)).toEqual([
    'test-0-fmk-harness-self-check.sh | <top-level> | get-many (line 12)',
    'test-0-fmk-harness-self-check.sh | <top-level> | status (line 13)',
  ])
})

test.each([1, 30_000])('until consumer enforces its own deadline after a %i ms recovery read', async delay => {
  const f = timedDriver(delay)
  const callback = async (deadline: number) => (await f.context.ad('get', [], deadline)).answer?.state === 'waiting'
  if (delay === 1) expect(await f.context.until('deadline', callback)).toBe(true)
  else await expectRejectionToThrow(f.context.until('deadline', callback), 'deadline')
})

// Match ad_capture's literal path invocation without starting an inert executable.
// Each call still writes its count and actual redirected stdout/stderr captures.
const fakeAd = `SCENARIO_AD_ROOT=/inert-ad
function /inert-ad/bin/agent-director {
local n=0; [[ ! -f "$HOME/count" ]] || read -r n < "$HOME/count"
n=$((n+1)); echo "$n" > "$HOME/count"
if (( n <= FAILURES )); then echo 'ERROR_REPLY' >&2; return 1; fi
echo '{"instance_id":"own","process_liveness":"alive"}'
}
`
test.each([
  ['get', 'ErrStoreBusy', 2, 3, 0], ['get-many', 'ErrStoreBusy', 2, 3, 0], ['list', 'ErrStoreBusy', 2, 3, 0], ['status', 'ErrStoreBusy', 2, 3, 0],
  ['get', 'ErrStoreBusy', 10, 5, 1], ['get', 'ErrInternal', 2, 1, 1],
  ['resume', 'ErrStoreBusy', 2, 1, 1], ['send-keys', 'ErrStoreBusy', 2, 1, 1],
] as const)('captured harness %s retries only %s (%i failures)', (verb, error, failures, calls, rc) => {
  const result = shell(`
SCENARIO_ROOT="$HOME"; _SCENARIO_AD_COUNT=0
${fakeAd.replace('FAILURES', String(failures)).replace('ERROR_REPLY', JSON.stringify({ err_name: error }))}
sleep() { :; }
${helper('ad_capture')}
${helper('ad_capture_retry')}
ad_capture_retry ${verb} --instance-id own
read -r count < "$HOME/count"
echo "rc=$AD_RC count=$count"
`)
  expect(result.status).toBe(0)
  expect(result.stdout).toContain(`rc=${rc} count=${calls}`)
})

test('captured get-many busy retries retain separate attempt evidence and final pointers', () => {
  const result = shell(`
SCENARIO_ROOT="$HOME"; _SCENARIO_AD_COUNT=0
${fakeAd.replace('FAILURES', '2').replace('ERROR_REPLY', '{"err_name":"ErrStoreBusy"}')}
sleep() { :; }
${helper('ad_capture')}
${helper('ad_capture_retry')}
ad_capture_retry get-many first second
[[ "$AD_RC" == 0 && "$_SCENARIO_AD_COUNT" == 3 ]]
[[ "$AD_OUT" == "$HOME/ad.3.out" && "$AD_ERR" == "$HOME/ad.3.err" ]]
for n in 1 2; do
    [[ ! -s "$HOME/ad.$n.out" ]]
    jq -e '.err_name=="ErrStoreBusy"' "$HOME/ad.$n.err" >/dev/null
done
[[ ! -s "$AD_ERR" ]]
jq -e '.instance_id=="own" and .process_liveness=="alive"' "$AD_OUT" >/dev/null
`)
  expect(result.status).toBe(0)
})

// One coherent virtual clock drives monotonic admission and epoch evidence.
// The inert command runs in this shell, so its cost advances the same clock.
const virtualCapture = `
SCENARIO_ROOT="$HOME"; SCENARIO_AD_ROOT=/inert-ad; _SCENARIO_AD_COUNT=0
unset EPOCHREALTIME
fake_now_ms=0; physical_calls=0; busy_until=0; state=waiting
sleeps=(); starts=(); durations=(); argv=()
clock_set() {
    fake_now_ms="$1"
    printf -v EPOCHREALTIME '%d.%06d' "$(( 100 + fake_now_ms / 1000 ))" "$(( fake_now_ms % 1000 * 1000 ))"
}
_scenario_monotonic_ms() { printf '%s\\n' "$fake_now_ms"; }
sleep() {
    sleeps+=("$1")
    local fraction="\${1#*.}000"
    clock_set "$(( fake_now_ms + 10#\${fraction:0:3} ))"
}
function /inert-ad/bin/agent-director {
    physical_calls=$(( physical_calls + 1 )); starts+=("$fake_now_ms"); argv+=("$*")
    clock_set "$(( fake_now_ms + \${durations[physical_calls-1]:-0} ))"
    if (( physical_calls <= busy_until )); then echo '{"err_name":"ErrStoreBusy"}' >&2; return 1; fi
    printf '{"state":"%s"}\\n' "$state"
}
clock_set 0
${helper('ad_capture')}
${helper('ad_capture_retry')}
`

test('scoped read retry recovers once, leaves the default predicate and later dynamic capture single-try', () => {
  const result = shell(`${virtualCapture}
${helper('with_ad_read_retry')}
predicates=0
ready() {
    predicates=$(( predicates + 1 ))
    ad_capture "$@"
    [[ "$AD_RC" == 0 ]] && jq -e '.state=="waiting"' "$AD_OUT" >/dev/null
}
busy_until=1
if ready get --instance-id own; then fail 'default predicate unexpectedly passed'; fi
[[ "$physical_calls" == 1 && "$predicates" == 1 ]]
physical_calls=0
with_ad_read_retry ready get --instance-id own
[[ "$physical_calls" == 2 && "$predicates" == 2 ]]
physical_calls=0
if ready get --instance-id own; then fail 'scope leaked to predicate'; fi
[[ "$physical_calls" == 1 && "$predicates" == 3 ]]
physical_calls=0; want=(get --instance-id 'dynamic row')
ad_capture "\${want[@]}"
[[ "$physical_calls" == 1 && "$AD_RC" == 1 ]]
`)
  expect(result.status).toBe(0)
})

test('scoped read retry returns a wrong successful state without polling the predicate', () => {
  const result = shell(`${virtualCapture}
${helper('with_ad_read_retry')}
state=working; predicates=0
ready() {
    predicates=$(( predicates + 1 ))
    ad_capture get --instance-id own
    [[ "$AD_RC" == 0 ]] && jq -e '.state=="waiting"' "$AD_OUT" >/dev/null
}
if with_ad_read_retry ready; then fail 'wrong state passed'; fi
[[ "$physical_calls" == 1 && "$predicates" == 1 && "\${#sleeps[@]}" == 0 && "$AD_RC" == 0 ]]
jq -e '.state=="working"' "$AD_OUT" >/dev/null
`)
  expect(result.status).toBe(0)
})

test.each(['get-delivery', 'resume', 'send-keys'])('scoped read retry leaves %s single-try', verb => {
  const result = shell(`${virtualCapture}
${helper('with_ad_read_retry')}
busy_until=10
capture() { ad_capture "$@"; }
with_ad_read_retry capture ${verb} --instance-id own
[[ "$physical_calls" == 1 && "$AD_RC" == 1 && "\${#sleeps[@]}" == 0 ]]
`)
  expect(result.status).toBe(0)
})

test.each(['printf', ''])('scoped read retry refuses non-function argument %s', name => {
  const result = shell(`${virtualCapture}
${helper('with_ad_read_retry')}
with_ad_read_retry ${name}
`)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('FAIL: with_ad_read_retry: expected a shell function')
})

test.each([100, 101])('capture deadline starts no read at monotonic time %i and clears stale evidence', fake_now_ms => {
  const result = shell(`${virtualCapture}
clock_set ${fake_now_ms}
AD_RC=0; AD_OUT=stale; AD_ERR=stale; AD_STARTED_US=stale; AD_FINISHED_US=stale
_SCENARIO_AD_COUNT=7
rc=0; ad_capture_retry --deadline-ms 100 -- get --instance-id own || rc=$?
[[ "$rc" == 1 && "$AD_RC" == 124 && "$physical_calls" == 0 && "$_SCENARIO_AD_COUNT" == 7 ]]
[[ -z "$AD_OUT$AD_ERR$AD_STARTED_US$AD_FINISHED_US" && "\${#sleeps[@]}" == 0 ]]
`)
  expect(result.status).toBe(0)
})

test('capture deadline clamps retry sleep, admits no equality read and retains the final busy evidence', () => {
  const result = shell(`${virtualCapture}
busy_until=10; durations=(10 10)
ad_capture_retry --deadline-ms 300 -- get --instance-id own
[[ "$physical_calls" == 2 && "$fake_now_ms" == 300 && "$AD_RC" == 1 ]]
[[ "\${starts[*]}" == '0 260' && "\${sleeps[*]}" == '0.250 0.030' ]]
[[ "$AD_OUT" == "$HOME/ad.2.out" && "$AD_ERR" == "$HOME/ad.2.err" ]]
[[ "$AD_STARTED_US" == 100260000 && "$AD_FINISHED_US" == 100270000 ]]
jq -e '.err_name=="ErrStoreBusy"' "$AD_ERR" >/dev/null
[[ ! -s "$AD_OUT" && ! -e "$HOME/ad.3.out" ]]
`)
  expect(result.status).toBe(0)
})

test('capture deadline strips its options and timestamps the final physical successful attempt', () => {
  const result = shell(`${virtualCapture}
busy_until=1; durations=(5 7)
ad_capture_retry --deadline-ms 1000 -- get-many first second
[[ "$AD_RC" == 0 && "$physical_calls" == 2 && "$fake_now_ms" == 262 ]]
[[ "\${argv[*]}" == 'get-many first second get-many first second' ]]
[[ "$AD_STARTED_US" == 100255000 && "$AD_FINISHED_US" == 100262000 ]]
[[ "$AD_OUT" == "$HOME/ad.2.out" && "$AD_ERR" == "$HOME/ad.2.err" ]]
jq -e '.state=="waiting"' "$AD_OUT" >/dev/null
`)
  expect(result.status).toBe(0)
})

test('an expired capture deadline does not leak into a later plain retry call', () => {
  const result = shell(`${virtualCapture}
clock_set 100
rc=0; ad_capture_retry --deadline-ms 100 -- get --instance-id own || rc=$?
[[ "$rc" == 1 && "$physical_calls" == 0 ]]
busy_until=1
ad_capture_retry get --instance-id own
[[ "$physical_calls" == 2 && "$AD_RC" == 0 && "\${sleeps[*]}" == 0.25 ]]
`)
  expect(result.status).toBe(0)
})

test.each([
  '--deadline-ms', '--deadline-ms -1 -- get', '--deadline-ms 01 -- get',
  '--deadline-ms nope -- get', '--deadline-ms 1000000000000000 -- get',
  '--deadline-ms 100 get', '--deadline-ms 100 --',
])('capture deadline rejects malformed syntax %s', args => {
  const result = shell(`${virtualCapture}
ad_capture_retry ${args}
`)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('FAIL: ad_capture_retry: expected --deadline-ms <absolute monotonic integer ms> -- <AD argv>')
})

const timedShellCases = [
  ['busy recovery', 1, '10 10', 0, 2],
  ['late success', 0, '301', 1, 1],
  ['busy then late success', 1, '10 41', 1, 2],
  ['busy until the window ends', 10, '10 10', 1, 2],
] as const
const timedFailure = `
fail() {
    printf 'FAIL: %s; physical_calls=%s; starts=%s; sleeps=%s; now=%s\\n' "$*" "$physical_calls" "\${starts[*]}" "\${sleeps[*]}" "$fake_now_ms" >&2
    exit 1
}
`

test.each(timedShellCases)('test-16 pending verifier: %s stays inside B plus settle', (mode, busy, durations, rc, physical_calls) => {
  const source = readFileSync(join(import.meta.dir, 'test-16-fmk-conflict.sh'), 'utf8')
  // Run the real verifier through its read/completion guard; later mark/caller
  // qualification is unrelated to retry admission and is not replaced here.
  const verifier = declaration(source, 's19_pending_marked').split('    s19_pending_confirmation ')[0]! + '    echo accepted\n}\n'
  const result = shell(`${virtualCapture}
${timedFailure}
busy_until=${busy}; durations=(${durations})
PEND_KEY=pending; PEND_LAUNCH_MS=100000; BOUND_MS=300; SETTLE_S=0
PEND_LAUNCH_TOKEN=new; PEND_LEFTOVER_TOKEN=old; LIFE2_MARK=0
declare -A PERSONA_ID=([pending]=own) PERSONA_NAMED=([pending]=session)
PEND_SEED_ROW='{"instance_id":"own","state":"pending","launch_started_at":100000,"launch_token":"new","session_id":null,"pid":null,"proc_starttime":null,"pane_id":null,"pane_pid":null,"pane_starttime":null,"tmux_server_pid":null,"tmux_server_started":null,"tmux_server_starttime":null}'
S19_PENDING_PASSIVE_ROW='{"instance_id":"own","state":"missing","launch_token":"new","tmux_session_name":"session"}'
ad_release_at_least() { return 0; }
_scenario_poll_until() { :; }
ad_shim_mark() { echo 0; }
now_ms() { echo "$(( 100000 + fake_now_ms ))"; }
${verifier}
s19_pending_marked
echo "physical_calls=$physical_calls starts=\${starts[*]} now=$fake_now_ms"
`)
  expect(result.status).toBe(rc)
  if (rc === 0) {
    expect(result.stdout).toContain('accepted')
    expect(result.stdout).toContain(`physical_calls=${physical_calls} starts=0 260 now=270`)
  } else {
    expect(result.stdout).not.toContain('accepted')
    expect(result.stderr).toContain(`physical_calls=${physical_calls};`)
    expect(result.stderr).toContain(mode === 'busy until the window ends' ? 'the verifier get failed' : 'the verifier get finished after B plus settle')
    if (mode === 'busy until the window ends') expect(result.stderr).toContain('starts=0 260; sleeps=0.250 0.030; now=300')
  }
})

for (const phase of ['restart-running', 'restart-finished'] as const) {
  test.each(timedShellCases)(`test-13 ${phase} leg-B read: %s stays inside its existing window`, (mode, busy, durations, rc, physical_calls) => {
    const source = readFileSync(join(import.meta.dir, 'test-13-fmk-switch-over.sh'), 'utf8')
    // The read is top-level shell code: wrap the exact block inside a test-only
    // function, from phase-bound selection through evidence publication.
    const start = '        if [[ -z "${restart_done_us}" ]] && ! pid_alive "${restart_pid}"; then'
    const from = source.indexOf(start)
    const end = source.indexOf('    done\n    (( left > 0 ))', from)
    expect(from).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(from)
    const read = `leg_b_read_control() {\n${source.slice(from, end)}\n}\n`
    const result = shell(`${virtualCapture}
${timedFailure}
busy_until=${busy}; durations=(${durations})
id=own; restart_pid=42; LEG_B_RESTART_BOUND_S=1; LEG_B_WAIT_S=1
restart_from_us=${phase === 'restart-running' ? 99300000 : 0}
restart_done_us=${phase === 'restart-running' ? "''" : 99300000}
declare -A RESUMED_US=([own]=100000000) WAITING_B_US=()
LEG_B_READS="$HOME/leg-b-reads"
pid_alive() { return 0; }
now_us() { echo "$(( 100000000 + fake_now_ms * 1000 ))"; }
${read}
leg_b_read_control
echo "accepted physical_calls=$physical_calls starts=\${starts[*]} now=$fake_now_ms"
[[ "$read_from_us" == 100260000 && "$read_us" == 100270000 ]]
[[ "\${WAITING_B_US[own]}" == 100270000 ]]
read -r from to row state launch < "$LEG_B_READS"
[[ "$from $to $row $state $launch" == '100260000 100270000 own waiting -' ]]
`)
    expect(result.status).toBe(rc)
    if (rc === 0) expect(result.stdout).toContain(`accepted physical_calls=${physical_calls} starts=0 260 now=270`)
    else {
      expect(result.stdout).not.toContain('accepted')
      expect(result.stderr).toContain(`physical_calls=${physical_calls};`)
      expect(result.stderr).toContain(mode === 'busy until the window ends' ? 'a harness status read of row own exited 1' : 'status read finished after its observation window')
      if (mode === 'busy until the window ends') expect(result.stderr).toContain('starts=0 260; sleeps=0.250 0.030; now=300')
    }
  })
}

const legacyReaders = [
  ['test-17 read_row_of', 'test-17-fmk-launch-pending.sh', 'read_row_of'],
  ['test-17 poll_row_of', 'test-17-fmk-launch-pending.sh', 'poll_row_of'],
  ['test-24 poll_row_of', 'test-24-fmk-stuck-launch.sh', 'poll_row_of'],
] as const
const legacyRowCapture = `${virtualCapture}
${helper('_scenario_us_text')}
release=legacy; final_kind=row; passive_kind=row; busy_until=1; durations=(10 10)
fixture_row='{"state":"waiting","session_id":"native","launch_started_at":100000,"tmux_session_name":"named","tmux_socket":"/inert/socket"}'
${declaration(readFileSync(join(import.meta.dir, 'test-17-fmk-launch-pending.sh'), 'utf8'), 'now_s')}
ad_release_at_least() { [[ "$release" == modern ]]; }
ad_store_peek() {
    [[ "$*" == own ]] || fail 'unexpected passive argv'
    printf 'peek\\n' >> "$HOME/peeks"
    [[ "$passive_kind" == absent ]] || printf '%s\\n' "$fixture_row"
}
function /inert-ad/bin/agent-director {
    [[ "$*" == 'get --instance-id own' ]] || fail 'unexpected native argv'
    physical_calls=$(( physical_calls + 1 )); starts+=("$fake_now_ms")
    clock_set "$(( fake_now_ms + \${durations[physical_calls-1]:-0} ))"
    if (( physical_calls <= busy_until )); then echo '{"err_name":"ErrStoreBusy"}' >&2; return 1; fi
    case "$final_kind" in
        absent) echo '{"err_name":"ErrSpawnNotFound"}' >&2; return 1 ;;
        error) echo '{"err_name":"ErrInternal"}' >&2; return 1 ;;
        row) printf '%s\\n' "$fixture_row" ;;
    esac
}
trap 'printf "physical=%s at=%s start=%s end=%s fields=%s|%s|%s|%s|%s\\n" "$physical_calls" "\${ROW_READ_AT:-unset}" "\${AD_STARTED_US:-unset}" "\${AD_FINISHED_US:-unset}" "\${ROW_STATE:-}" "\${ROW_SID:-}" "\${ROW_LAUNCH:-}" "\${ROW_SESSION:-}" "\${ROW_SOCKET:-}"' EXIT
`
function legacyReaderGraph(file: string, name: string) {
  const source = readFileSync(join(import.meta.dir, file), 'utf8')
  return (name === 'read_row_of' ? declaration(source, 'poll_row_of') + '\n' : '') + declaration(source, name)
}

test.each(legacyReaders)('CR1 %s dates the successful row at the final physical attempt', (_, file, name) => {
  const result = shell(`${legacyRowCapture}
${legacyReaderGraph(file, name)}
${name} own fixture
[[ "$ROW_STATE" == waiting && "$ROW_SID" == native && "$ROW_LAUNCH" == 100000 && "$ROW_SESSION" == named ]]
${file.startsWith('test-24') ? '[[ "$ROW_SOCKET" == /inert/socket ]]' : ':'}
`)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('physical=2 at=100.260000 start=100260000 end=100270000 fields=waiting|native|100000|named|')
})

test.each(legacyReaders)('CR1 %s preserves non-not-found failure after a busy retry', (_, file, name) => {
  const result = shell(`${legacyRowCapture}
${legacyReaderGraph(file, name)}
final_kind=error
${name} own fixture
`)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('the harness get of own exited 1: {"err_name":"ErrInternal"}')
  expect(result.stdout).toContain('physical=2 at=100.260000 start=100260000 end=100270000')
})

test.each(legacyReaders.slice(1))('CR1 %s dates tolerated absence at the final physical attempt and clears owned fields', (_, file, name) => {
  const result = shell(`${legacyRowCapture}
${legacyReaderGraph(file, name)}
final_kind=absent
ROW_STATE=stale; ROW_SID=stale; ROW_LAUNCH=stale; ROW_SESSION=stale
${file.startsWith('test-24') ? 'ROW_SOCKET=stale' : ':'}
${name} own fixture
`)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.trim()).toBe('physical=2 at=100.260000 start=100260000 end=100270000 fields=absent||||')
})

for (const kind of ['row', 'absent'] as const) {
  test.each(legacyReaders)(`CR1 %s keeps modern passive ${kind} evidence on its original clock with no native read`, (_, file, name) => {
    const result = shell(`${legacyRowCapture}
${legacyReaderGraph(file, name)}
release=modern; passive_kind=${kind}; clock_set 500
AD_STARTED_US=999000000; AD_FINISHED_US=999010000
ROW_STATE=stale; ROW_SID=stale; ROW_LAUNCH=stale; ROW_SESSION=stale
${file.startsWith('test-24') ? 'ROW_SOCKET=stale' : ':'}
${name} own fixture
[[ "$(wc -l < "$HOME/peeks")" == 1 ]]
`)
    const rejectsAbsent = name === 'read_row_of' && kind === 'absent'
    expect(result.status).toBe(rejectsAbsent ? 1 : 0)
    if (rejectsAbsent) expect(result.stderr).toContain('the store has no row own')
    else expect(result.stderr).toBe('')
    expect(result.stdout).toContain('physical=0 at=100.500000 start=999000000 end=999010000')
    expect(result.stdout).toContain(kind === 'absent' ? 'fields=absent||||' : 'fields=waiting|native|100000|named|')
    if (file.startsWith('test-24') && kind === 'row') expect(result.stdout).toContain('|/inert/socket')
  })
}

test.each([false, true])('CR1 test-24 retains the post-kill missing sample and rejects genuinely pre-kill missing=%s', preKillMissing => {
  const source = readFileSync(join(import.meta.dir, 'test-24-fmk-stuck-launch.sh'), 'utf8')
  const result = shell(`${legacyRowCapture}
${legacyReaderGraph('test-24-fmk-stuck-launch.sh', 'poll_row_of')}
${['reads_before_kill_pending', 'launch_ms', 'seconds_between'].map(name => declaration(source, name)).join('\n')}
fixture_row='{"state":"missing","session_id":"","launch_started_at":99000,"tmux_session_name":"named"}'
poll_row_of own fixture
printf '99.990000\\tpending\\t1970-01-01T00:01:39.000Z\\n' > "$HOME/reads"
${preKillMissing ? "printf '100.100000\\tmissing\\t99000\\n' >> \"$HOME/reads\"" : ':'}
printf '%s\\t%s\\t%s\\n' "$ROW_READ_AT" "$ROW_STATE" "$ROW_LAUNCH" >> "$HOME/reads"
[[ "$(wc -l < "$HOME/reads")" == ${preKillMissing ? 3 : 2} ]]
cat "$HOME/reads"
HOLD_READ_GAP_S=1
reads_before_kill_pending fixture "$HOME/reads" 100.200000 99000 99.000000 own
echo accepted
`)
  expect(result.status).toBe(preKillMissing ? 1 : 0)
  expect(result.stdout).toContain('99.990000\tpending\t1970-01-01T00:01:39.000Z')
  expect(result.stdout).toContain('100.260000\tmissing\t99000')
  if (preKillMissing) {
    expect(result.stderr).toContain('before the abort kill, reads missing')
    expect(result.stdout).not.toContain('accepted')
  } else expect(result.stdout).toContain('accepted')
})

const t17Windows = [
  ['live_at', 'leg_launch_pending', 'read_row_of', 'live_at="${ROW_READ_AT}"', 4, '"${resume_at}" "${live_at}"'],
  ['timeout out_at', 'leg_launch_timeouts', 'poll_row_of', 'out_at[${role}]="${ROW_READ_AT}"', 8, '"${launch_at[${role}]}" "${out_at[${role}]}"'],
  ['restart out_at', 'leg_restart_mid_launch', 'read_row_of', 'out_at="${ROW_READ_AT}"', 4, '"${leg_start}" "${out_at}"'],
] as const
for (const [window, leg, reader, assignment, indent, selector] of t17Windows) {
  test.each(['read-pane', 'send-keys'].flatMap(verb => [100, 300].map(at => [verb, at] as const)))(
    `CR1 test-17 ${window} checks %s at +%i ms through the final read`, (verb, at) => {
      const source = readFileSync(join(import.meta.dir, 'test-17-fmk-launch-pending.sh'), 'utf8')
      // The live leg contains a JSON heredoc with an unindented closing brace.
      const body = source.split(`${leg}() {`)[1]!.split(/\n(?=[A-Za-z_]\w*\(\) \{)/)[0]!
      const publish = body.split('\n').find(line => line.trim() === assignment)
      expect(publish).toBeDefined()
      const loops = [...body.matchAll(new RegExp(`^${' '.repeat(indent)}for verb in read-pane send-keys; do\\n[\\s\\S]*?^${' '.repeat(indent)}done`, 'gm'))]
        .map(match => match[0]).filter(loop => loop.includes(selector))
      expect(loops).toHaveLength(1)
      const result = shell(`${legacyRowCapture}
${legacyReaderGraph('test-17-fmk-launch-pending.sh', reader)}
${['calls', 'count_calls', 'server_calls', 'server_calls_of', 'server_count'].map(name => declaration(source, name)).join('\n')}
${reader} own fixture
step=fixture; resume_at=99; leg_start=99; P_ID=own; Q_ID=own; SERVER_PID=42; srv=42; id=own; role=fixture
${leg === 'leg_launch_timeouts' ? 'declare -A out_at=() launch_at=([fixture]=99)' : ':'}
${publish}
table="$HOME/calls"
printf '%s\\t42\\t%s\\town\\t%s --instance-id own\\n' '${(100 + at / 1000).toFixed(6)}' '${verb}' '${verb}' > "$table"
cscb_ad_calls() {
    [[ "$1" == '${verb}' ]] || return 0
    printf 'call\\t%s\\t11\\t42\\tbun server.ts\\t%s --instance-id own\\n' '${(100 + at / 1000).toFixed(6)}' '${verb}'
}
${loops[0]}
echo accepted
`)
      expect(result.status).toBe(at === 100 ? 1 : 0)
      if (at === 100) {
        expect(result.stderr).toContain(leg === 'leg_launch_timeouts' ? `automatic startup ${verb} call(s)` : `automatic ${verb} call(s)`)
        expect(result.stdout).not.toContain('accepted')
      } else {
        expect(result.stderr).toBe('')
        expect(result.stdout).toContain('accepted')
      }
    })
}

test.each([100.2, 100.3])('CR1 test-17 keeps the legacy first-missing read ordered after find-missing at %s', fmAt => {
  const source = readFileSync(join(import.meta.dir, 'test-17-fmk-launch-pending.sh'), 'utf8')
  const publish = source.match(/missing\) \[\[ -n "\$\{first_missing\}" \]\] \|\| (first_missing="\$\{ROW_READ_AT\}") ;;/)![1]!
  const check = source.match(/^\s*awk -v m="\$\{first_missing\}" -v f="\$\{fm_at\}"[^\n]*\n[^\n]*/m)![0]
  const result = shell(`${legacyRowCapture}
${legacyReaderGraph('test-17-fmk-launch-pending.sh', 'poll_row_of')}
${declaration(source, 'seconds_between')}
fixture_row='{"state":"missing","session_id":"","launch_started_at":100000,"tmux_session_name":"named"}'
poll_row_of own fixture
${publish}
step=fixture; l_s=100; fm_at=${fmAt}
${check}
echo accepted
`)
  expect(result.status).toBe(fmAt === 100.2 ? 0 : 1)
  expect(result.stdout).toContain('at=100.260000 start=100260000 end=100270000')
  if (fmAt === 100.2) expect(result.stdout).toContain('accepted')
  else expect(result.stderr).toContain("before the bot server's find-missing")
})

function checkCoveredRowLiveness(mode: 'recovers' | 'busy' | 'dead' | 'foreign', childLimitMs = SHORT_SHELL_CHILD_LIMIT_MS) {
  const result = shell(`
_scenario_tmux_check() { :; }; _scenario_check_instance_id() { :; }
n=0; sleeps=0
sleep() { sleeps=$((sleeps+1)); }
ad_capture() {
 n=$((n+1)); AD_RC=0; AD_OUT="$HOME/row"
 if [[ '${mode}' != dead && ( '${mode}' == busy || "$n" == 1 ) ]]; then
   echo '{"instance_id":"own","session_id":"s","tmux_session_name":"t","process_liveness":"unknown","confirmation":{"status":"not_confirmed","reason":"busy"}}' > "$AD_OUT"
 else
   echo '{"instance_id":"own","session_id":"s","tmux_session_name":"t","process_liveness":"${mode === 'dead' ? 'dead' : 'alive'}"}' > "$AD_OUT"
 fi
}
_scenario_store_read() { echo '[{"instance_id":"${mode === 'foreign' ? 'foreign' : 'own'}","session_id":"s","tmux_session_name":"t","pid":123,"pane_pid":123,"proc_starttime":"456","pane_starttime":"456","pane_id":"%1","launch_token":"0123456789abcdef"}]'; }
covered_lifecycle_process_matches() { [[ "$1" == 123 && "$2" == 456 ]]; }
_scenario_tmux() {
 case "$1" in
 list-panes) echo '$1 t %1 123';;
 show-options) if [[ "$*" == *'@ad_owner' ]]; then echo 'ad1 0123456789abcdef $1 own store'; else echo '0123456789abcdef %1'; fi;;
 esac
}
ad_store_id() { echo store; }
ad_capture_retry() { ad_capture "$@"; }
${helper('covered_lifecycle_row_snapshot')}
covered_lifecycle_row_snapshot own "$HOME/snapshot" || fail "snapshot: \${COVERED_LIFECYCLE_FAILURE:-unavailable}; calls=$n sleeps=$sleeps"
echo "calls=$n sleeps=$sleeps"
`, {}, childLimitMs)
  expect(result.status).toBe(mode === 'recovers' ? 0 : 1)
  if (mode === 'recovers') expect(result.stdout).toContain('calls=2 sleeps=1')
  else {
    expect(result.stderr).toContain(mode === 'busy' ? 'alive required (attempt 40/40)' : mode === 'dead' ? 'dead' : 'identity')
    expect(result.stderr).toContain(mode === 'busy' ? 'calls=40 sleeps=39' : mode === 'dead' ? 'calls=1 sleeps=0' : 'calls=2 sleeps=1')
  }
}

test.each(['recovers', 'dead', 'foreign'] as const)('covered row liveness: %s', mode => {
  checkCoveredRowLiveness(mode)
})

test('covered row liveness: busy', () => {
  checkCoveredRowLiveness('busy', BUSY_SHELL_CHILD_LIMIT_MS)
}, BUSY_SHELL_CASE_TIMEOUT_MS)

test.each([
  ['get', 'ErrStoreBusy', 2, 3], ['list', 'ErrStoreBusy', 2, 3], ['status', 'ErrStoreBusy', 2, 3],
  ['get', 'ErrStoreBusy', 10, 5], ['get', 'ErrInternal', 2, 1], ['get', 'malformed', 2, 1],
  ['resume', 'ErrStoreBusy', 2, 1], ['send-keys', 'ErrStoreBusy', 2, 1], ['get-delivery', 'ErrStoreBusy', 2, 1],
] as const)('driver %s retains every %s reply (%i failures)', async (verb, error, failures, expected) => {
  const driver = readFileSync(join(import.meta.dir, 'fixtures/busy-kill-resume-driver.ts'), 'utf8')
  const body = driver.match(/    async function ad\([\s\S]*?^    }/m)![0]
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(body)
  const events: any[] = []
  let attempts = 0, sleeps = 0
  const fakeBun = {
    spawn() {
      attempts++
      return { stdout: attempts <= failures ? '' : '{}\n', stderr: attempts <= failures ? error === 'malformed' ? 'not-json' : JSON.stringify({ err_name: error }) : '', exited: Promise.resolve(attempts <= failures ? 1 : 0) }
    },
    async sleep() { sleeps++ },
  }
  const ad = new Function('retryAdRead', 'Bun', 'binary', 'record', `${js}\nreturn ad`)(retryAdRead, fakeBun, 'inert', (_: string, event: any) => events.push(event))
  if (failures < expected) await ad(verb)
  else await expectRejectionToThrow(ad(verb), 'failed')
  expect(attempts).toBe(expected)
  expect(sleeps).toBe(expected - 1)
  expect(events).toHaveLength(attempts)
})
