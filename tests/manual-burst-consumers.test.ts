import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import ts from 'typescript'
import { textHash } from './integration/fixtures/stub-submission-audit.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

const base = join(import.meta.dir, 'integration')
const source = (name: string) => readFileSync(join(base, name), 'utf8')
function declaration(text: string, name: string): string {
  const found = text.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'))
  if (!found) throw Error(`missing declaration ${name}`)
  return found[0]
}

/** Only actual declarations execute. The stub entrypoint, image observer,
 * AD, tmux and lifecycle hooks never run. Each isolated observer invocation
 * uses the real receipt-selection/publication/observation block and advances
 * a persisted Bash fixture once, before another release may be published. */
function manualBatch() {
  const outer = mkdtempSync(join(tmpdir(), 'manual-consumers-')), root = join(outer, 'scenario')
  const home = join(outer, 'container-home'), bashHome = join(outer, 'bash-home')
  for (const path of [home, bashHome, root, ...['bin', 'work', 'state/queue', 'tmp'].map(n => join(root, n))]) mkdirSync(path, { recursive: true })
  const stub = source('fixtures/stub-claude.sh'), permission = source('fixtures/shared-stub-permission.ts')
  const scenario = source('lib/scenario.sh'), marker = join(outer, 'ci-image')
  writeFileSync(marker, '')
  writeFileSync(join(root, 'bin/claude'), stub)
  writeFileSync(join(root, 'bin/stub-mcp-session.ts'), '')
  writeFileSync(join(root, 'bin/stub-claude-modes'), `displayed-states\t${root}/work\n`)
  const setup = stub.slice(stub.indexOf('DISPLAY_TEXT=""'), stub.indexOf('display_record() {'))
  const shell = join(root, 'stub-declarations.sh'), controller = join(root, 'receipt-observer.ts')
  writeFileSync(shell, `set -euo pipefail
SESSION_ID=own; REALCWD="$ROOT/work"; TRANSCRIPT="$ROOT/transcript"; HOOK_FILE="$ROOT/payload"; STUB_DIR="$ROOT/bin"
AGENT_DIRECTOR_INSTANCE_ID=cscb_alpha
DISPLAY_CONTROL="$ROOT/bin/stub-claude-hooks.own"; DISPLAY_RECORD="$DISPLAY_CONTROL.jsonl"; DISPLAY_NEXT=0; DISPLAY_PERSIST_CURSOR=0
MODE=displayed-states; MODE_DISPLAYED_STATES=displayed-states; MODE_SILENT=silent; MODE_LINGER_ON_EXIT=linger; MODE_EXIT_ON_PAUSE=exit; MODE_SLOW_EXIT=slow
SENTINEL=fixture-sentinel; REPORTED=1; PROMPT_HOOKS=(prompt); STOP_HOOKS=(stop)
stub_self_exit() { printf '%s\\n' "$1" >&2; exit "$2"; }
fire_hooks() { if [[ "$1" == stop ]]; then printf 'Stop\\n' >> "$ROOT/stop-hooks"; fi; }
append_user_receipt() { jq -nc --arg text "$1" '{text:$text}' >> "$TRANSCRIPT"; }
${setup}
${['display_record', 'display_payload', 'display_controls', 'take_in', 'covered_take_body'].map(n => declaration(stub, n)).join('\n')}
if [[ "$1" == init ]]; then
  covered_take_body $'[agent-director: message 1 of 2]\\nfirst\\n\\n[agent-director: message 2 of 2]\\nsecond'
else
  source "$ROOT/state.sh"
  display_controls
fi
declare -p DISPLAY_TEXT DISPLAY_TEXT_HASH DISPLAY_TEXT_WAKE DISPLAY_PENDING_TEXTS DISPLAY_PENDING_HASHES DISPLAY_BATCH_HASHES DISPLAY_NEXT DISPLAY_STOP_DUE COVERED_PROMPT_ID COVERED_PROMPT_SEQUENCE > "$ROOT/state.sh"
jq -nc --arg text "$DISPLAY_TEXT" --arg hash "$DISPLAY_TEXT_HASH" '{text:$text,hash:$hash}' > "$ROOT/pending.json"
`)
  const rows = [1, 2].flatMap(seq => [
    { kind: 'accepted', seq, channel: 'CROOM', ts: `${seq}.001` },
    { kind: 'fixed', seq, parts: [seq === 1 ? 'first' : 'second'] },
    { kind: 'submitted', seq, part: 1, attempt: 1, at: 0, instance_id: 'cscb_alpha', session_id: 'own', caller_uuid: 'caller', delivery_request_id: `request-${seq}` },
    { kind: 'delivered', seq, part: 1, at: 1, receipt: { path: 'agent-director:get-delivery', uuid: `request-${seq}` }, ad: { session_id: 'own' } },
  ])
  writeFileSync(join(root, 'state/queue/alpha.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  const start = permission.indexOf("    const complete = command.startsWith('complete-')")
  const end = permission.indexOf('  } finally { await client.close() }', start)
  if (start < 0 || end < start) throw Error('missing actual receipt control block')
  const core = ts.transpile(permission.slice(start, end), { target: ts.ScriptTarget.ES2022 })
  const guards = permission.slice(permission.indexOf('function scratchPath('), permission.indexOf('function appendControl('))
  const prerequisites = permission.slice(permission.indexOf('  const [binArg, command, workArg'), permission.indexOf('  const pkg =', permission.indexOf('async function run()')))
    .replace("join(import.meta.dir, 'stub-claude.sh')", JSON.stringify(join(base, 'fixtures/stub-claude.sh')))
    // This composition uses its live journal; snapshot/compaction has separate
    // observer coverage. As before, the archive transport is outside this seam.
    .replace('key, token, archive]', 'key, token, _archive]')
  writeFileSync(controller, `import * as fs from 'node:fs'
import { readReceiptRow, isStoreBusyEnvelope } from ${JSON.stringify(join(base, 'fixtures/ad-read-retry.ts'))}
import { AgentDirectorError } from ${JSON.stringify(import.meta.resolve('agent-director'))}
import { join, resolve, dirname, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { redactSlackLogText } from ${JSON.stringify(join(import.meta.dir, '../src/slack-log-redaction.ts'))}
import { hostSafeChildEnv } from ${JSON.stringify(join(import.meta.dir, 'test-helpers/host-safe-env.ts'))}
import { pairReceipt, auditSubmissions, formatSubmissionIssues } from ${JSON.stringify(join(base, 'fixtures/stub-submission-audit.ts'))}
const {existsSync,realpathSync,lstatSync,openSync,closeSync,fstatSync,readSync,constants,readFileSync}=fs
const fixtureRoot=${JSON.stringify(root)}, session='own', id='cscb_alpha'
const first={busy_send:'covered',instance_id:id,session_id:session}
let failureStep='',failureFacts={},now=0
const Date={now:()=>now}, Bun={sleep:async ms=>{now+=ms}}
const requireFact=value=>{if(!value)throw Error('receipt control rejected')}
${ts.transpile(guards, { target: ts.ScriptTarget.ES2022 })}
const readStubHooks=async()=>boundedText(join(fixtureRoot,'bin/stub-claude-hooks.own.jsonl'),true).trim().split('\\n').filter(Boolean).map(line=>JSON.parse(line))
const client={get:async()=>({...first,state:fs.existsSync(join(fixtureRoot,'stop-hooks'))?'waiting':'working'})}
const bind=row=>row
const appendControl=(path,text)=>{
 fs.appendFileSync(path,text)
 const result=spawnSync('bash',[${JSON.stringify(shell)},'consume'],{encoding:'utf8',timeout:3000,env:hostSafeChildEnv(${JSON.stringify(bashHome)},{tools:['bash','jq','sha256sum'],extras:{ROOT:fixtureRoot}})})
 requireFact(result.status===0)
}
async function release(){${prerequisites}\nconst archive=undefined\n${core}}
release().catch(error=>{console.error(error.message);process.exitCode=1})
`)
  const run = (path: string, args: string[] = []) => spawnSync('bash', [path, ...args], { encoding: 'utf8', timeout: 10000,
    env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'sha256sum'], extras: { ROOT: root } }) })
  const initial = run(shell, ['init'])
  expect(initial.stderr).toBe(''); expect(initial.status).toBe(0)
  const compose = (body: string, extras: Record<string, string> = {}) => {
    const file = join(root, 'consumer.sh')
    writeFileSync(file, `set -euo pipefail
TEST_NAME=shared-consumer; SCENARIO_FIXTURES=fixtures; SCENARIO_STUB_MCP_SRC=stub-mcp-session.ts
${['fail', 'require_ci_image', 'require_scenario_home', '_scenario_stub_dir', 'shared_stub_permission'].map(n => declaration(scenario, n)).join('\n').replaceAll('/etc/cscb-ci-image', marker)}
_receipt_transport() {
 shift # fixture path: transport only, not an executable Bun launcher
 if [[ "$2" == reconnect-wait ]]; then [[ -f "$ROOT/stop-hooks" && $(jq -s length "$ROOT/transcript") == 2 ]]; printf 'reconnected\\n' >> "$ROOT/barriers"; return; fi
 jq -cn --args '$ARGS.positional' "$@" >&3
 local status payload
 IFS= read -r status
 IFS= read -r payload
 printf '%s\\n' "$payload"
 return "$status"
}
bun() { _receipt_transport "$@"; }
${body}`)
    // fd 3 carries receipt requests, leaving stdout available to the real
    // callers' command substitutions. The parent owns every Bun launch.
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn('bash', [file], { timeout: 10000, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'realpath'], extras: {
          ROOT: root, SCENARIO_ROOT: root, SCENARIO_STUB_DIR: join(root, 'bin'), TMPDIR: join(root, 'tmp'), SLACK_STATE_DIR: join(root, 'state'), ...extras,
        } }) })
      let stdout = '', stderr = '', requests = '', failure: unknown
      child.stdout!.on('data', data => { stdout += data })
      child.stderr!.on('data', data => { stderr += data })
      const transport = child.stdio[3] as import('node:stream').Readable
      transport.on('data', data => {
        requests += data
        while (requests.includes('\n')) {
          const end = requests.indexOf('\n'), line = requests.slice(0, end)
          requests = requests.slice(end + 1)
          try {
            const result = runInFakeHome({ home, scriptPath: controller, args: JSON.parse(line), timeoutMs: 3000,
              stateDir: extras.SLACK_STATE_DIR ?? join(root, 'state'), tools: ['bash', 'jq', 'sha256sum'],
              env: { SCENARIO_ROOT: extras.SCENARIO_ROOT ?? root, TMPDIR: extras.TMPDIR ?? join(root, 'tmp') } })
            expect(result.observedHomedir).toBe(home)
            stderr += result.stderr
            child.stdin!.write(`${result.status}\n${result.payloadStdout.trimEnd()}\n`)
          } catch (error) { failure = error; child.kill() }
        }
      })
      child.on('error', reject)
      child.on('close', (status, signal) => {
        if (failure) reject(failure)
        else if (signal) reject(Error(`composition killed: ${signal}`))
        else resolve({ status, stdout, stderr })
      })
    })
  }
  const release = () => compose('shared_stub_permission receipt "$ROOT/work" alpha')
  const records = () => readFileSync(join(root, 'bin/stub-claude-hooks.own.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  const receipts = () => {
    try { return readFileSync(join(root, 'transcript'), 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s).text) }
    catch { return [] }
  }
  const pending = () => JSON.parse(readFileSync(join(root, 'pending.json'), 'utf8'))
  const control = (text: string) => { appendFileSync(join(root, 'bin/stub-claude-hooks.own'), text + '\n'); return run(shell, ['consume']) }
  return { root, outer, marker, shell, controller, compose, release, records, receipts, pending, control, close: () => rmSync(outer, { recursive: true, force: true }) }
}

test('review CR1/TR2 actual observer releases one exact Message before the next invocation', async () => {
  const f = manualBatch()
  try {
    const first = await f.release()
    expect(first.stderr).toBe(''); expect(first.status).toBe(0)
    expect(JSON.parse(first.stdout).wake_ended).toBe(false)
    expect(f.receipts()).toEqual(['first'])
    expect(f.pending()).toEqual({ text: 'second', hash: textHash('second') })
    expect(f.records().filter(r => r.command === 'receipt-only').map(r => r.text_hash)).toEqual([textHash('first')])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(0)
    const second = await f.release()
    expect(second.stderr).toBe(''); expect(second.status).toBe(0)
    expect(JSON.parse(second.stdout).wake_ended).toBe(true)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(f.records().filter(r => r.event === 'Stop').map(r => r.text_hash)).toEqual([textHash('second')])
  } finally { f.close() }
})
test.each(['receipt-only', 'receipt:' + textHash('first')])('review TR2 staged actual %s branch retains the second Message', async command => {
  const f = manualBatch()
  try {
    expect(f.control(command).status).toBe(0)
    expect(f.receipts()).toEqual(['first'])
    expect(f.pending().text).toBe('second')
    expect(f.records().filter(r => r.command === 'receipt-only').map(r => r.text_hash)).toEqual([textHash('first')])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(0)
    expect((await f.release()).status).toBe(0)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(1)
  } finally { f.close() }
})
test('review TR2 explicit Stop cannot skip the remaining batch member', async () => {
  const f = manualBatch()
  try {
    expect(f.control('receipt-only').status).toBe(0)
    const stopped = f.control('stop')
    expect(stopped.status).toBe(1)
    expect(f.receipts()).toEqual(['first'])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(0)
  } finally { f.close() }
})
test.each(['unobserved-control', 'duplicate-receipt'])('review CR1 exact-release observer still rejects %s', async fault => {
  const f = manualBatch()
  try {
    expect((await f.release()).status).toBe(0)
    if (fault === 'unobserved-control') appendFileSync(join(f.root, 'bin/stub-claude-hooks.own'), 'receipt:' + textHash('second') + '\n')
    else appendFileSync(join(f.root, 'bin/stub-claude-hooks.own.jsonl'), JSON.stringify(f.records().find(r => r.command === 'receipt-only')) + '\n')
    expect((await f.release()).status).toBe(1)
    expect(f.receipts()).toEqual(['first'])
  } finally { f.close() }
})

test.each(['recovery-lib', 'test-47'] as const)('review CR1 composed %s drains its wake before reconnect/drain', async caller => {
  const f = manualBatch()
  try {
    const lib = source('lib/shared-channel-recovery.sh')
    const body = `${declaration(source('lib/scenario.sh'), 'shared_stub_receipt_wake')}
${declaration(lib, 'reconnect_after_receipt')}
${declaration(caller === 'test-47' ? source('test-47-shared-channel-upgrade.sh') : lib, 'receipt')}
declare -A MANUAL=([p]=true [alpha]=true) WORK=([p]="$ROOT/work" [alpha]="$ROOT/work") KEY=([p]=alpha) RECONNECT_MARK=([p]=mark)
drain() { [[ $(jq -s length "$ROOT/transcript") == 2 && -f "$ROOT/stop-hooks" ]]; }
receipt ${caller === 'test-47' ? 'alpha' : 'p'}
`
    const result = await f.compose(body)
    expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(1)
  } finally { f.close() }
})

test.each(['outside-image', 'root', 'bin', 'work', 'tmp', 'state', 'control'] as const)(
  'review R2-CR1 whole-wake composition refuses unsafe %s', async fault => {
    const f = manualBatch()
    try {
      const extras: Record<string, string> = {}
      let work = join(f.root, 'work')
      if (fault === 'outside-image') rmSync(f.marker)
      else if (fault === 'root') extras.SCENARIO_ROOT = join(f.outer, 'missing')
      else if (fault === 'bin') extras.SCENARIO_STUB_DIR = f.outer
      else if (fault === 'work') work = f.outer
      else if (fault === 'tmp') extras.TMPDIR = f.outer
      else if (fault === 'state') extras.SLACK_STATE_DIR = f.outer
      else {
        const outside = join(f.outer, 'outside-control')
        writeFileSync(outside, '')
        symlinkSync(outside, join(f.root, 'bin/stub-claude-hooks.own'))
      }
      const result = await f.compose(`${declaration(source('lib/scenario.sh'), 'shared_stub_receipt_wake')}
shared_stub_receipt_wake ${JSON.stringify(work)} alpha`, extras)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(fault === 'outside-image' || fault === 'root' || fault === 'bin' ? 'refused:' : 'receipt control rejected')
      expect(f.receipts()).toEqual([])
      expect(f.pending().text).toBe('first')
      expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(0)
      if (fault === 'control') expect(readFileSync(join(f.outer, 'outside-control'), 'utf8')).toBe('')
    } finally { f.close() }
  })

test('review CR1 test-46 defers reconnect until both batch releases are observed', async () => {
  const f = manualBatch()
  try {
    const text = source('test-46-shared-channel-recovery.sh')
    const start = text.indexOf('head_release='), end = text.indexOf('\ndrain p', start)
    // Baseline has the same two controls but an unconditional barrier between
    // them. Execute that original span when this regression is run on a copy.
    const actual = start >= 0 ? text.slice(start, end) : text.slice(text.indexOf('shared_stub_permission receipt', text.indexOf("head_only || fail")), text.indexOf('\ndrain p', text.indexOf("head_only || fail")))
    const result = await f.compose(`${declaration(source('lib/shared-channel-recovery.sh'), 'reconnect_after_receipt')}
declare -A WORK=([p]="$ROOT/work") KEY=([p]=alpha) MANUAL=([p]=true) RECONNECT_MARK=([p]=mark)
restart_at=2000
${actual}`)
    expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(readFileSync(join(f.root, 'barriers'), 'utf8')).toBe('reconnected\n')
  } finally { f.close() }
})

test('review CR1 test-74 releases prebusy and postbusy before requiring their shared Stop', async () => {
  const f = manualBatch()
  try {
    const text = source('test-74-fmk-agent-delivery-switch.sh'), start = text.indexOf('t74_release prebusy receipt')
    const calls = text.slice(start, text.indexOf('\nt74_wait drained history', start))
    const result = await f.compose(`${declaration(text, 't74_release')}
EVIDENCE="$ROOT"
t74_adapter() { [[ "$1" == release ]]; shared_stub_permission receipt "$ROOT/work" alpha; }
t74_wait() { if [[ "$2" == received && "\${4:-}" != open ]]; then [[ -f "$ROOT/stop-hooks" ]]; fi; }
${calls}`)
    expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(1)
  } finally { f.close() }
})

test('review CR1 test-50 observes successive Message receipts and counts one wake Stop', async () => {
  const f = manualBatch()
  try {
    const text = source('test-50-reaction-notices.sh')
    const functions = ['hooks_at_least', 'alpha_typed', 'alpha_finish', 'alpha_stopped', 'expect_receipt'].map(n => declaration(text, n)).join('\n')
    const result = await f.compose(`${functions}
ALPHA_TURNS=0; ALPHA_RECEIPTS=0; ALPHA_ROUTE=legacy; TURN_WAIT_S=1; SCENARIO_FIXTURES=fixtures
ALPHA_KEY=alpha; ALPHA_DIR="$ROOT/work"; ALPHA_JOURNAL="$ROOT/state/queue/alpha.jsonl"; ALPHA_HOOK_RECORD="$ROOT/bin/stub-claude-hooks.own.jsonl"
ALPHA_HOOK_CONTROL="$ROOT/bin/stub-claude-hooks.own"; ALPHA_SESSION=own; ALPHA_TRANSCRIPTS="$ROOT/transcripts"; SCENARIO_ROOT="$ROOT"
SUBMITTED_COMMAND=submitted; RECEIPT_COMMAND=receipt; STOP_COMMAND=stop; TURN_ENDS=(receipt stop)
wait_until() { shift 2; "$@"; }
fail() { printf 'caller-failure\\n' >&2; exit 1; }
evidence() { :; }
has_kind() { jq -se --argjson seq "$1" --arg kind "$2" 'any(.[]; .seq==$seq and .kind==$kind)' "$ALPHA_JOURNAL" > /dev/null; }
expect_kind() { [[ $(jq -s --argjson seq "$2" --arg kind "$3" '[.[]|select(.seq==$seq and .kind==$kind)]|length' "$ALPHA_JOURNAL") == "$4" ]]; }
ev() { shift 2; jq -s --arg command "$1" '[.[]|select(.command==$command)]|length' "$ALPHA_HOOK_RECORD"; }
bun() {
 case "$2" in
 worker-route) printf covered ;;
 worker-typed) [[ $(jq -s '[.[]|select(.command=="submitted")]|length' "$ALPHA_HOOK_RECORD") == 2 ]] ;;
 worker-receipt)
   local content=first; [[ "$4" == 1 ]] || content=second
   jq -se --arg text "$content" '[.[]|select(.text==$text)]|length==1' "$ROOT/transcript" > /dev/null || return 1
   jq -nc --arg content "$content" --arg path "$ALPHA_TRANSCRIPTS/own.jsonl" '{content:$content,path:$path,type:"user",sessionId:"own",uuid:$content,part:1}' ;;
 *) _receipt_transport "$@" ;;
 esac
}
alpha_typed first 1
alpha_finish first 1 first
[[ "$ALPHA_TURNS" == 0 && "$ALPHA_RECEIPTS" == 1 && ! -f "$ROOT/stop-hooks" ]]
[[ $(jq -s length "$ROOT/transcript") == 1 && $(jq -r .text "$ROOT/pending.json") == second ]]
alpha_typed second 2
alpha_finish second 2 second
[[ "$ALPHA_TURNS" == 1 && "$ALPHA_RECEIPTS" == 2 ]]
`)
    expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(f.receipts()).toEqual(['first', 'second'])
    expect(f.records().filter(r => r.event === 'Stop')).toHaveLength(1)
  } finally { f.close() }
})
