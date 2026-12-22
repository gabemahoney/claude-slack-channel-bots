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
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'date', 'cat', 'cp', 'wc', 'tr', 'awk'] }),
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

test('shell retry scope includes dynamic argv and opts in only the untimed Test 19 row snapshot', () => {
  const captures: string[] = [], retries: string[] = [], dynamic: string[] = []
  for (const file of readdirSync(import.meta.dir, { recursive: true }).filter(file => file.endsWith('.sh'))) {
    const source = readFileSync(join(import.meta.dir, file), 'utf8')
    for (const line of source.split('\n').filter(line => !line.trimStart().startsWith('#'))) {
      const match = line.match(/(?<!["\w])ad_capture\s+(\S+)/)
      if (match) { captures.push(file); if (!/^[a-z][a-z-]*$/.test(match[1]!)) dynamic.push(`${file}: ${match[1]}`) }
      if (line.trimStart().startsWith('ad_capture_retry ')) retries.push(file)
    }
  }
  expect(captures.length).toBeGreaterThan(80)
  expect(dynamic.sort()).toEqual(['lib/scenario.sh: "$@"', 'test-0-fmk-harness-self-check.sh: "${want[@]}"'])
  expect(retries).toEqual(['test-19-fmk-reuse.sh'])
  const t19 = readFileSync(join(import.meta.dir, 'test-19-fmk-reuse.sh'), 'utf8')
  expect(declaration(t19, 't19_row_get')).toContain('ad_capture_retry get --instance-id "$1"')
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
  ['get', 'ErrStoreBusy', 2, 3, 0], ['list', 'ErrStoreBusy', 2, 3, 0], ['status', 'ErrStoreBusy', 2, 3, 0],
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
