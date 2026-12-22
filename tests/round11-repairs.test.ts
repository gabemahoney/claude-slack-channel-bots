/** Actual shell declarations with inert IO; no native AD, tmux or network. */
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { reconnectHolders } from './integration/fixtures/reconnect-completion.ts'

const script = (name: string) => readFileSync(join(import.meta.dir, 'integration', name), 'utf8')
function declaration(source: string, name: string) {
  const body = source.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))?.[0]
  if (!body) throw new Error('missing declaration ' + name)
  return body
}
const root = () => mkdtempSync(join(process.env.HOME!, 'round11-'))
const guards = 'require_ci_image() { :; }; require_scenario_home() { :; }\n'

test.each([
  [['new-session', '-d', '-s', 'owned', 'shell'], true],
  [['new-session', '-d', '-s', 'predecessor', 'shell'], false],
  [['-S', '/private/socket', 'new-session', '-dsowned', '-c', '/private/work', 'shell'], true],
  [['-S/private/socket', 'new', '-sowned', 'shell'], true],
  [['new-session', '-s', 'predecessor', 'owned'], false],
  [['new-session', '-c', 'owned', '-s', 'predecessor', 'shell'], false],
  [['new-session', '-s', 'predecessor', ';', 'set-option', '-t', 'owned', '@ad_owner', 'owned'], false],
  [['display-message', '-p', 'owned', ';', 'new-session', '-ds', 'owned', 'shell'], true],
  [['new-session', '--', '-s', 'owned'], false],
  [['new-session', '-s', 'owned-other', 'shell'], false],
] as const)('slow-create real command parser selects only the named fresh session: %j', (argv, selected) => {
  const home = root()
  try {
    const source = script('fixtures/tmux-shim.sh')
    const parser = source.slice(source.indexOf('args=("$@")'), source.indexOf('# Act.'))
    const result = spawnSync('bash', ['-c', `set -euo pipefail
targets=(owned)
${parser}
new_session_is_listed`, 'selector', ...argv], { encoding: 'utf8', env: hostSafeChildEnv(home, { tools: ['bash'] }) })
    expect(result.status).toBe(selected ? 0 : 1); expect(result.stderr).toBe(''); expect(result.stdout).toBe('')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

// The reader tracks every own call, irrespective of its verb. Exercise the
// real selector for the full CLI/admin catalog and unknown/empty syntax.
const completionVerbs = ['help', 'spawn', 'status', 'get', 'get-many', 'send-keys', 'read-pane', 'kill', 'decide',
  'get-permission', 'record-pane-answer', 'resume', 'sweep', 'find-missing', 'expire', 'make-template', 'list',
  'list-subagents', 'pause', 'serve', 'version', 'hook', 'trail-emit', 'cursor-host', 'force-delivery', 'get-force', 'get-delivery',
  'delete', 'kill-finished', 'future-verb', '']
test.each(completionVerbs)('real shim selects completion for every tracked verb: %s', verb => {
  const home = root()
  try {
    const result = spawnSync('bash', ['-c', declaration(script('fixtures/agent-director-shim.sh'), 'call_needs_end') + '\ncall_needs_end "$@"', 'selector', verb], {
      encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(home, { tools: ['bash'] }),
    })
    if (verb) expect(reconnectHolders(mainCall(verb), '', '42', 0)).toHaveLength(1)
    else expect(() => reconnectHolders(mainCall("''"), '', '42', 0)).toThrow('missing shim verb')
    expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['send-keys', 'resume'].flatMap(verb => ['completed', 'unobserved'].map(state => ({ verb, state }))))(
  'real shim process-exit evidence: $verb $state', async ({ verb, state }) => {
    const home = root(), shim = join(home, 'agent-director'), log = join(home, 'agent-director-shim.log')
    // Execute the unmodified shim and its actual selector, observer and exec.
    // The sandbox's /proc has host PIDs. At the real selection boundary only,
    // supply the owned log's actual byte length in place of fdinfo's position.
    // The negative case models that position being unavailable. No end record
    // or process-exit verdict is synthesized by this seam.
    writeFileSync(shim, script('fixtures/agent-director-shim.sh'), { mode: 0o700 })
    writeFileSync(shim + '.real', `#!/bin/bash
printf '{"pid":%s,"ppid":%s}\\n' "$$" "$PPID"
IFS= read -r release
[[ "$release" == finish ]] || exit 19
exit 0
`, { mode: 0o700 })
    const bootstrap = `set -T
trap 'if [[ "$BASH_COMMAND" == call_needs_end* ]]; then ${state === 'unobserved' ? 'call_offset=' : 'call_offset=$(/usr/bin/stat -c %s -- "$log")'}; fi' DEBUG
source "$1" "\${@:2}"`
    const child = spawn('bash', ['-p', '-c', bootstrap, shim, shim, verb, '--instance-id', 'cscb_own'], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'stat'] }), stdio: ['pipe', 'pipe', 'pipe'],
    })
    let error = ''
    child.stderr.on('data', data => { error += data })
    const ended = new Promise<number | null>(resolve => child.on('exit', resolve))
    const events = watch(home)
    const until = (check: () => boolean) => new Promise<void>((resolve, reject) => {
      const changed = () => { if (check()) { clearTimeout(timer); events.off('change', changed); resolve() } }
      const timer = setTimeout(() => { events.off('change', changed); reject(new Error('real shim completion evidence did not arrive')) }, 1500)
      events.on('change', changed); changed()
    })
    const ends = () => existsSync(log + '.ends') ? readFileSync(log + '.ends', 'utf8') : ''
    try {
      let stdout = ''
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('owned fake executable did not report ready')), 1500)
        child.stdout.on('data', data => { stdout += data; if (stdout.endsWith('\n')) { clearTimeout(timer); resolve() } })
      })
      expect(JSON.parse(stdout)).toEqual({ pid: child.pid, ppid: process.pid })
      expect(child.exitCode).toBeNull()
      const calls = readFileSync(log, 'utf8'), holders = reconnectHolders(calls, ends(), String(process.pid), 0)
      expect(holders).toHaveLength(1)
      expect(holders[0]).toMatchObject({ pid: String(child.pid), ppid: String(process.pid), verb })
      // The real pidfd observer must not call a still-running process complete.
      expect(ends()).toBe('')
      const releasedAt = Date.now()
      child.stdin.end('finish\n')
      expect(await ended).toBe(0); expect(error).toBe('')
      if (state === 'unobserved') {
        expect(ends()).toBe('')
        expect(reconnectHolders(calls, ends(), String(process.pid), 0)).toHaveLength(1)
      } else {
        await until(() => ends().endsWith('\n'))
        expect(reconnectHolders(calls, ends(), String(process.pid), 0)).toEqual([])
        const fields = ends().trimEnd().split('\t'), call = calls.trimEnd().split('\t')
        expect(fields.slice(2)).toEqual([String(Buffer.byteLength(calls)), String(child.pid), String(process.pid), call[1]!])
        expect(Number(fields[1]) * 1000).toBeGreaterThanOrEqual(releasedAt)
      }
    } finally {
      events.close()
      if (child.exitCode === null) { child.kill('SIGTERM'); await ended }
      rmSync(home, { recursive: true, force: true })
    }
  })

test.each(['local', 'online', 'partial-local', 'bad-binary', 'bad-admin', 'bad-installer', 'online-bad-installer'])(
  'historical assets verify the same metadata hashes on both routes: %s', mode => {
    const home = root()
    try {
      const assets = ['agent-director-linux-amd64', 'agent-director-admin-linux-amd64', 'install.sh']
      const record: any = { version: '0.18.8' }
      const kit = join(home, 'kit/v0.18.8'), target = join(home, 'target'), remote = join(home, 'remote')
      mkdirSync(target); mkdirSync(remote)
      if (!mode.startsWith('online')) mkdirSync(kit, { recursive: true })
      for (let i = 0; i < assets.length; i++) {
        const asset = assets[i]!, bytes = 'inert historical fixture ' + asset
        record[['binary_sha256', 'admin_sha256', 'installer_sha256'][i]!] = createHash('sha256').update(bytes).digest('hex')
        writeFileSync(join(remote, asset), mode === 'online-bad-installer' && i === 2 ? 'wrong' : bytes)
        if (!mode.startsWith('online') && !(mode === 'partial-local' && i === 2)) {
          const corrupt = mode === ['bad-binary', 'bad-admin', 'bad-installer'][i]
          writeFileSync(join(kit, asset), corrupt ? 'wrong' : bytes)
        }
      }
      writeFileSync(join(home, 'record.json'), JSON.stringify(record))
      const result = spawnSync('bash', ['-c', `set -euo pipefail
${guards}
SCENARIO_ROOT="$HOME"
curl() {
    printf '%s\\n' "$6" >> "$HOME/urls"
    local asset="\${6##*/}"
    cp "$HOME/remote/$asset" "\${8}"
}
${declaration(script('lib/historical-ad.sh'), 'historical_ad_asset_failure')}
${declaration(script('lib/historical-ad.sh'), 'historical_ad_assets')}
historical_ad_assets "$HOME/record.json" "$HOME/target" "$HOME/kit"`], {
        encoding: 'utf8', timeout: 3000, env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'cp', 'sha256sum', 'chmod'] }),
      })
      expect(result.error).toBeUndefined()
      if (['local', 'online'].includes(mode)) expect(result.stderr).toBe('')
      else expect(result.stderr).toContain(`historical-assets: stage=${mode === 'partial-local' ? 'local-file' : 'hash-equality'} asset=`)
      expect(result.status).toBe(['local', 'online'].includes(mode) ? 0 : 1)
      if (mode === 'online') {
        expect(readFileSync(join(home, 'urls'), 'utf8').trim().split('\n')).toEqual([
          'https://github.com/gabemahoney/agent-director/releases/download/v0.18.8/agent-director-linux-amd64',
          'https://github.com/gabemahoney/agent-director/releases/download/v0.18.8/agent-director-admin-linux-amd64',
          'https://raw.githubusercontent.com/gabemahoney/agent-director/v0.18.8/skills/install-agent-director/install.sh',
        ])
      } else if (!mode.startsWith('online')) {
        expect(() => readFileSync(join(home, 'urls'))).toThrow()
      }
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

const mainCall = (verb = 'pause', ppid = '42') => `call\t1.000000\t20\t${ppid}\tbun\t${verb} --instance-id cscb_own\n`
const endCall = (log: string) => `end-v1\t2.000000\t${Buffer.byteLength(log)}\t20\t42\t1.000000\n`
test.each(['complete', 'pending', 'foreign-server', 'foreign-end', 'wrong-start', 'wrong-offset', 'duplicate', 'malformed', 'partial-end', 'before-boundary'])(
  'passive completion binds physical call, process, server and start: %s', mode => {
    const log = mainCall('send-keys', mode === 'foreign-server' ? '43' : '42')
    let end = endCall(log)
    if (mode === 'pending') end = ''
    if (mode === 'foreign-end') end = end.replace('\t20\t42\t', '\t21\t42\t')
    if (mode === 'wrong-start') end = end.replace('1.000000', '1.000001')
    if (mode === 'wrong-offset') end = end.replace('\t' + Buffer.byteLength(log) + '\t', '\t1\t')
    if (mode === 'duplicate') end += end
    if (mode === 'malformed') end += 'end-v1\tinvalid\n'
    if (mode === 'partial-end') end = end.trimEnd()
    const holders = reconnectHolders(log, end, '42', mode === 'before-boundary' ? 1 : 0)
    expect(holders).toHaveLength(['complete', 'foreign-server', 'before-boundary'].includes(mode) ? 0 : 1)
    if (holders.length) expect(holders[0]).toMatchObject({ pid: '20', ppid: '42', verb: 'send-keys', start: '1.000000' })
  })
test('completion keeps reconnect reads and all concurrent own writers, ignoring only proven ends', () => {
  const first = mainCall(), second = mainCall('get').replace('\t20\t', '\t21\t')
  expect(reconnectHolders(first + second, endCall(first), '42', 0)).toEqual([
    { byte_end: Buffer.byteLength(first + second), pid: '21', ppid: '42', start: '1.000000', verb: 'get', line: 2 },
  ])
})
test('an incomplete main append cannot pass the completion barrier', () => {
  expect(() => reconnectHolders(mainCall() + 'call\t3.000000\t', endCall(mainCall()), '42', 0)).toThrow('incomplete call append')
})
test.each([0, 1])('actual completion predicate preserves the observer status: %s', status => {
  const home = root()
  try {
    const result = spawnSync('bash', ['-c', `set -euo pipefail
${guards}
SCENARIO_FIXTURES=fixtures; SCENARIO_AD_SHIM_LOG=shim.log; SCENARIO_ROOT="$HOME"
T21_COMPLETION_SERVER=42; T21_COMPLETION_FROM=7
bun() { [[ "$1" == fixtures/reconnect-completion.ts && "$2" == shim.log && "$3" == 42 && "$4" == 7 && "$5" == "$HOME/teardown-reconnect-holders.json" ]]; return ${status}; }
${declaration(script('test-21-fmk-teardown.sh'), 't21_reconnect_complete')}
t21_reconnect_complete`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(home, { tools: ['bash'] }) })
    expect(result.error).toBeUndefined(); expect(result.status).toBe(status); expect(result.stderr).toBe('')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['owned', 'no-record', 'foreign-session', 'foreign-name', 'wrong-start', 'foreign-owner', 'foreign-pane', 'duplicate-pane', 'dead', 'foreign-process'])(
  'lifecycle snapshot verifies fixture launch independently of get.pid: %s', mode => {
    const home = root()
    try {
      const row = cannedGetResult({ instance_id: 'cscb_own', session_id: 'native', tmux_session_name: 'private',
        busy_send: 'covered', process_liveness: mode === 'dead' ? 'exited' : 'alive' })
      expect(row).not.toHaveProperty('pid')
      const identity = { instance_id: 'cscb_own', session_id: mode === 'foreign-session' ? 'other' : 'native',
        tmux_session_name: mode === 'foreign-name' ? 'other' : 'private', launch_token: '1234567890abcdef', pid: 420,
        proc_starttime: mode === 'wrong-start' ? 11 : 10, pane_pid: 420, pane_starttime: 10, pane_id: '%7' }
      writeFileSync(join(home, 'row'), JSON.stringify(row))
      writeFileSync(join(home, 'store'), JSON.stringify(mode === 'no-record' ? [] : [identity]))
      const result = spawnSync('bash', ['-c', `set -euo pipefail
${guards}
_scenario_tmux_check() { :; }; _scenario_check_instance_id() { :; }
${declaration(script('lib/scenario.sh'), 'ad_capture_retry')}
ad_capture() { AD_RC=0; AD_OUT="$HOME/row"; }
_scenario_store_read() { cat "$HOME/store"; }
covered_lifecycle_process_matches() { [[ "$1" == 420 && "$2" == 10 && '${mode}' != foreign-process ]]; }
ad_store_id() { printf store; }
_scenario_tmux() {
    case "$1" in
        list-panes) printf '%s\\n' '$1 private %7 420'; ${mode === 'duplicate-pane' ? "printf '%s\\n' '$2 private %7 420'" : ':'} ;;
        show-options) if [[ "$2" == -p ]]; then printf '%s' '${mode === 'foreign-pane' ? 'foreign' : '1234567890abcdef %7'}';
          else printf '${mode === 'foreign-owner' ? 'foreign' : 'ad1 1234567890abcdef $1 cscb_own store'}'; fi ;;
    esac
}
${declaration(script('lib/scenario.sh'), 'covered_lifecycle_row_snapshot')}
rc=0; covered_lifecycle_row_snapshot cscb_own "$HOME/snapshot" || rc=$?
printf '%s' "$COVERED_LIFECYCLE_FAILURE" > "$HOME/failure"
exit "$rc"`], {
        encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'cat'] }),
      })
      expect(result.error).toBeUndefined(); expect(result.stderr).toBe('')
      expect(result.status).toBe(mode === 'owned' ? 0 : 1)
      if (mode !== 'owned') expect(readFileSync(join(home, 'failure'), 'utf8')).toContain(mode === 'dead'
        ? 'malformed or foreign authoritative row' : 'recorded identity or process/pane ownership mismatch')
      if (mode === 'owned') {
        const captured = JSON.parse(readFileSync(join(home, 'snapshot'), 'utf8'))
        expect(captured).not.toHaveProperty('pid'); expect(captured.fixture_process_identity).toEqual(identity)
      }
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

test('R future mode changes once after the original manual-start Enter/report assertions', () => {
  const source = script('test-26-fmk-timing-settings.sh')
  const start = source.indexOf('    stub_press_enter "${session}"', source.indexOf('# R, added'))
  const finish = source.indexOf('    t26_r_future_launches', start)
  expect(start).toBeGreaterThan(0); expect(finish).toBeGreaterThan(start)
  const region = source.slice(start, finish)
  expect(region.match(/stub_press_enter/g)).toHaveLength(1)
  expect(region).toContain('"change: R never reported in after the Enter"')
  const home = root()
  try {
    const result = spawnSync('bash', ['-c', `set -euo pipefail
declare -A WORK=([r]="$HOME/r")
STUB_MODE_AT_ONCE=at-once
stub_mode() { printf '%s:%s' "$1" "$2"; }
${declaration(source, 't26_r_future_launches')}
t26_r_future_launches`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(home, { tools: ['bash'] }) })
    expect(result.status).toBe(0); expect(result.stderr).toBe(''); expect(result.stdout).toBe(home + '/r:at-once')
  } finally { rmSync(home, { recursive: true, force: true }) }
})


// Deterministic boundary check: no read, clock, sleep or native worker runs.
test('stored timeout keys use the real composer and consumption barrier exactly once', () => {
  const home = root(), consumed = join(home, 'consumed')
  writeFileSync(consumed, '')
  try {
    const worker = script('fixtures/stub-claude.sh')
    const result = spawnSync('bash', ['-c', `set -euo pipefail
${declaration(worker, 'handle_key')}
${declaration(worker, 'stub_handle_read')}
composer=''; REPORTED=0
INPUT_CONSUMED_RECORD="$HOME/consumed"
handle_line() { printf 'submitted:%s\\n' "$1"; }
stub_handle_read 129 a
stub_handle_read 142 b
stub_handle_read 255 c
stub_handle_read 142 ''
[[ "$composer" == abc ]]
stub_handle_read 0 d
[[ "$composer" == abcd ]]
stub_handle_read 142 $'\\r'
[[ -z "$composer" ]]
if stub_handle_read 1 z; then exit 9; fi
[[ -z "$composer" ]]
`], { encoding: 'utf8', timeout: 2000, env: hostSafeChildEnv(home, { tools: ['bash'] }) })
    expect(result.error).toBeUndefined(); expect(result.stderr).toBe(''); expect(result.status).toBe(0)
    expect(result.stdout).toBe('submitted:abcd\n')
    expect(readFileSync(consumed, 'utf8')).toBe('consumed\n'.repeat(5))
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('every timed key read reaches the shared handler without a timeout discard', () => {
  const worker = script('fixtures/stub-claude.sh')
  const loop = worker.slice(worker.lastIndexOf('\nwhile :; do'))
  const timed = /^\s*IFS= read -r -N 1 -t .* key$/gm
  const lossless = (text: string) => {
    const code = text.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
    return [...code.matchAll(/^\s*IFS= read -r -N 1 -t .* key\n\s*rc=\$\?\n\s*(?:elif|else|fi)\b/gm)].length === 4
      && /\n    fi\n\s*stub_handle_read "\$\{rc\}" "\$\{key\}" \|\| break\ndone/.test(code)
  }
  expect([...worker.matchAll(timed)]).toHaveLength(4)
  expect([...loop.matchAll(timed)]).toHaveLength(4)
  expect(lossless(loop)).toBe(true)
  // Each previous discard site independently makes the guard fail.
  for (const match of loop.matchAll(timed)) {
    const end = match.index! + match[0].length
    const rcEnd = loop.indexOf('rc=$?', end) + 'rc=$?'.length
    expect(lossless(loop.slice(0, rcEnd) + '\n        (( rc > 128 )) && continue' + loop.slice(rcEnd))).toBe(false)
  }
})

test.each(['absent', 'installer-only', 'new-launch', 'new-args'] as const)(
  'historical floor compares both records after installer: %s', mode => {
    const home = root(), source = script('test-20-fmk-old-binary.sh')
    try {
      const begin = source.indexOf("    install_ad_release 'real pre-Delivery release in fresh HOME'")
      const end = source.indexOf('    echo "recorded: actual ', begin)
      const leg = source.slice(begin, end)
      expect(begin).toBeGreaterThan(0)
      expect(leg.indexOf('t20_worker_baseline')).toBeGreaterThan(leg.indexOf('install_ad_release'))
      expect(leg.indexOf('t20_worker_baseline')).toBeLessThan(leg.indexOf('begin_refused_start'))
      expect(leg.indexOf('t20_no_new_workers')).toBeGreaterThan(leg.indexOf('expect_refused_start'))
      const result = spawnSync('bash', ['-c', `set -euo pipefail
SCENARIO_BIN="$HOME"; SCENARIO_AD_ROOT="$HOME"; SCENARIO_AD_BIN="$HOME"
TEXTS=/inert; old_version=0.18.8; DELIVERY_FLOOR_LABEL=floor
fail() { echo "$*" >&2; exit 1; }
${['t20_worker_count', 't20_worker_baseline', 't20_no_new_workers'].map(name => declaration(source, name)).join('\n')}
install_ad_release() {
    if [[ "$MODE" != absent ]]; then
        printf 'installer mcp get\\n' > "$HOME/stub-claude-launches.jsonl"
        printf 'installer argv\\n' > "$HOME/stub-claude-launch-args"
    fi
}
bun() { printf floor; }
floor_entries() { printf 0; }; floor_entries_any() { printf 0; }
begin_refused_start() { :; }
run_start() {
    case "$MODE" in
        new-launch) printf 'worker\\n' >> "$HOME/stub-claude-launches.jsonl" ;;
        new-args) printf 'worker argv\\n' >> "$HOME/stub-claude-launch-args" ;;
    esac
    return 0
}
expect_refused_start() { :; }; expect_one_floor_entry() { :; }
${leg}`], { encoding: 'utf8', timeout: 2000,
        env: hostSafeChildEnv(home, { tools: ['bash', 'wc', 'realpath'], extras: { MODE: mode } }) })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(mode.startsWith('new-') ? 1 : 0)
      if (mode.startsWith('new-')) expect(result.stderr).toContain('floor refusal created a worker or launch-args record')
      else expect(result.stderr).toBe('')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
