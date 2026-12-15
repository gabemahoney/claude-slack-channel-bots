/** Synthetic verdict/watch controls only; never runs test-73, AD or a worker. */
import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { KILL_RESUME_ITERATIONS, KILL_RESUME_KILL_OFFSET_MS, KILL_RESUME_OBSERVE_MS,
  KILL_RESUME_FORCE_OBSERVE_MS, KILL_RESUME_POLL_MS, watchDelayMs, classifyKillResume } from './integration/fixtures/busy-kill-resume-proof.ts'
import * as proof from './integration/fixtures/busy-kill-resume-proof.ts'

const launch = { pid: 102, token: 'new-launch', session: 'same-session' }
const own = [{ command: 'submitted', event: 'UserPromptSubmit', instance_id: 'cscb_t73_1',
  session_id: launch.session, pid: launch.pid, at: '1796684001.123456', text_hash: 'a'.repeat(64) }]
const refused = { ...own[0]!, event: 'none' }
const found = (result: any) => ({ lookup: 'found', result: { launch_token: launch.token, session_id: launch.session, ...result } })
test('test-73 spans 20 registration/poll delays by route, fixes the kill offset, and keeps both full observation windows', () => {
  expect([KILL_RESUME_ITERATIONS, KILL_RESUME_KILL_OFFSET_MS, KILL_RESUME_OBSERVE_MS, KILL_RESUME_FORCE_OBSERVE_MS, KILL_RESUME_POLL_MS])
    .toEqual([20, 200, 30000, 20000, 250])
  const delays = Array.from({ length: KILL_RESUME_ITERATIONS }, (_, i) => watchDelayMs(i))
  expect(delays[0]).toBe(0); expect(delays.at(-1)).toBe(500)
  expect(delays.filter(n => n > 300).length).toBeGreaterThanOrEqual(2)
  expect(new Set(delays).size).toBe(20)
  expect(delays.slice(1).every((d, i) => [26, 27].includes(d - delays[i]!))).toBe(true)
})
test.each([-1, 20, .5, NaN])('watch-delay sweep rejects invalid index %s', index => {
  expect(() => watchDelayMs(index)).toThrow('invalid iteration')
})
test.each(['handed_over_not_proven', 'wait_turn_raced'])('test-73 accepts actual new-launch take-in with documented reason %s', reason => {
  for (const value of ['delivered_confirmed', 'sent_unconfirmed']) {
    expect(classifyKillResume(found({ class: value, final: true, reason }), own, launch)).toBe('delivered-new-launch')
  }
})
test.each([
  ['missing take', [], launch, {}], ['old launch', [{ ...own[0]!, pid: 101 }], launch, {}], ['duplicate take', [...own, ...own], launch, {}],
  ['new-launch refusal', [refused], launch, {}], ['consumed plus refused duplicate', [...own, refused], launch, {}],
  ['foreign take-in session', [{ ...own[0]!, session_id: 'foreign' }], launch, {}],
  ['unreported launch', own, undefined, {}], ['wrong token', own, launch, { launch_token: 'old-launch' }],
  ['wrong session', own, launch, { session_id: 'foreign' }], ['nonfinal delivery', own, launch, { final: false }],
  ['undocumented handover', own, launch, { class: 'sent_unconfirmed', reason: 'unrecognized' }],
] as const)('test-73 rejects %s', (_label, takes, resumed, fields) => {
  expect(classifyKillResume(found({ class: 'delivered_confirmed', final: true, ...fields }), [...takes], resumed)).toBe('other')
})
test('test-73 identifies final resend-safe evidence without resending', () => {
  const answer = found({ class: 'not_started', final: true, resend_safe: true, retry_with: 'new_id' })
  expect(classifyKillResume(answer, [], launch)).toBe('finalized-resend-safe')
  expect(classifyKillResume(answer, own, launch)).toBe('other')
})
test('test-73 distinguishes a lost startup touch from later wake changes and ordinary stuck custody', () => {
  const held = found({ class: 'held', final: false }), before = [{ mtime_ns: '1000000000' }]
  expect(classifyKillResume(held, [], launch, before, 1100)).toBe('lost-startup-wake')
  expect(classifyKillResume(held, [], launch, [...before, { mtime_ns: '1200000000' }], 1100)).toBe('stuck-nonfinal')
  expect(classifyKillResume(held, [], launch, before, 1000)).toBe('stuck-nonfinal')
  expect(classifyKillResume(held, [], launch, [], 1100)).toBe('stuck-nonfinal')
  expect(classifyKillResume(held, own, launch, before, 1100)).toBe('other')
})

test.each([
  ['consumed', own, true], ['refused', [refused], false], ['consumed plus refused', [...own, refused], false],
  ['old launch', [{ ...own[0]!, pid: 101 }], false], ['foreign session', [{ ...own[0]!, session_id: 'foreign' }], false],
] as const)('test-73 receipt control uses the same sole-consumed qualification: %s', (_label, takes, expected) => {
  const driver = readFileSync(join(import.meta.dir, 'integration/fixtures/busy-kill-resume-driver.ts'), 'utf8')
  // All matching submissions must survive selection, including refused ones.
  expect(driver).toContain("const takes = () => records(session).filter(r => r.command === 'submitted' && r.text_hash === textHash)")
  const gate = driver.match(/if \((!receipted && .+)\) \{/)
  expect(gate).not.toBeNull()
  const qualifies = new Function('receipted', 'proof', 'currentTakes', 'launch', 'newWatch', `return (${gate![1]})`)
  expect(qualifies(false, proof, [...takes], launch, { pid: launch.pid, session_id: launch.session })).toBe(expected)
})

const stub = readFileSync(join(import.meta.dir, 'integration/fixtures/stub-claude.sh'), 'utf8')
const fire = stub.match(/^fire_hooks\(\) \{[\s\S]*?^\}/m)![0]
const watchRecord = stub.match(/^record_wake_watch\(\) \{[\s\S]*?^\}/m)![0]
test.each([-1, 0, 40])('test-73 watch timing is opt-in, after hook exit plus D=%i ms', delay => {
  const home = mkdtempSync('/tmp/t73-watch-')
  try {
    const hook = join(home, 'fake-hook.sh'), wake = join(home, 'busy-send-wake'), payload = join(home, 'payload')
    writeFileSync(hook, 'printf \'{"hookSpecificOutput":{"watchPaths":["%s"]}}\\n\' "$1"\nprintf seed > "$1"\n')
    writeFileSync(payload, '{}\n')
    if (delay >= 0) writeFileSync(join(home, 'stub-claude-watch-delay-ms'), `${delay}\n`)
    const script = ['set -euo pipefail', watchRecord, fire, 'stub_self_exit() { exit 90; }', 'CAPTURE_START=1',
      'STUB_DIR="$1"', 'HOOK_FILE="$1/payload"', 'SESSION_ID=same-session', 'AGENT_DIRECTOR_INSTANCE_ID=own',
      'WAKE_PATHS=()', 'declare -A WAKE_MTIMES=()', 'fire_hooks 3 /bin/bash "$1/fake-hook.sh" "$1/busy-send-wake"',
      'printf "BASELINE=%s\\n" "${WAKE_MTIMES[$1/busy-send-wake]}"',
      'printf "ACTUAL=%s\\n" "$(stat -c %y -- "$1/busy-send-wake")"'].join('\n')
    const child = spawnSync('bash', ['-c', script, 'watch-control', home], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'stat', 'sleep', 'rm'] }), encoding: 'utf8', timeout: 3000,
    })
    expect(child.error).toBeUndefined(); expect(child.status).toBe(0); expect(child.stderr).toBe('')
    const [baseline, actual] = child.stdout.trimEnd().split('\n')
    if (delay < 0) expect(baseline).toBe('BASELINE=')
    else {
      expect(baseline!.slice('BASELINE='.length)).toBe(actual!.slice('ACTUAL='.length))
      const event = JSON.parse(readFileSync(join(home, 'stub-claude-watches.jsonl'), 'utf8'))
      expect(event).toMatchObject({ instance_id: 'own', session_id: 'same-session', route: 'session-start', delay_ms: delay, path: wake })
      expect(event.hook_exit_ms).toBeGreaterThanOrEqual(event.hook_start_ms)
      expect(event.watch_registered_ms - event.hook_exit_ms).toBeGreaterThanOrEqual(delay)
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each([-1, 0, 40, 500])('test-73 matcher baseline precedes one touch and only its first poll delays D=%i ms', delay => {
  const home = mkdtempSync('/tmp/t73-matcher-')
  try {
    const wake = join(home, 'busy-send-wake')
    writeFileSync(wake, 'setup')
    if (delay >= 0) writeFileSync(join(home, 'stub-claude-watch-delay-ms'), `${delay}\n`)
    const settings = JSON.stringify({ hooks: { FileChanged: [
      { hooks: [{ type: 'command', command: '/unused' }] }, { matcher: wake, hooks: [] },
    ] } })
    const declarations = ['record_wake_watch', 'register_matcher_wakes', 'poll_wakes']
      .map(name => stub.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]).join('\n')
    const script = ['set -euo pipefail', declarations, 'stub_self_exit() { exit 90; }',
      'STUB_DIR="$1"; SETTINGS_JSON="$2"; SESSION_ID=same-session; AGENT_DIRECTOR_INSTANCE_ID=own',
      'WAKE_PATHS=(); declare -A WAKE_MTIMES=() WAKE_PIDS=(); MATCHER_POLL_DELAY_MS=-1',
      'register_matcher_wakes', '[[ "${WAKE_MTIMES[$1/busy-send-wake]}" == "$(stat -c %y -- "$1/busy-send-wake")" ]]',
      // A deterministic timestamp change before any poll. No second touch.
      'touch -d @1 -- "$1/busy-send-wake"',
      'sleep() { printf "sleep:%s\\n" "$1"; }', 'reap_file_changed() { :; }',
      'fire_file_changed() { printf "fired\\n"; }', 'poll_wakes', 'poll_wakes',
    ].join('\n')
    const child = spawnSync('bash', ['-c', script, 'matcher-control', home, settings], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'stat', 'touch'] }), encoding: 'utf8', timeout: 3000,
    })
    expect(child.error).toBeUndefined(); expect(child.status).toBe(0); expect(child.stderr).toBe('')
    expect(child.stdout).toBe((delay < 0 ? '' : `sleep:0.${String(delay).padStart(3, '0')}\n`) + 'fired\n')
    if (delay >= 0) {
      const event = JSON.parse(readFileSync(join(home, 'stub-claude-watches.jsonl'), 'utf8'))
      expect(event).toMatchObject({ instance_id: 'own', session_id: 'same-session', route: 'settings-matcher',
        path: wake, delay_ms: delay, hook_start_ms: null, hook_exit_ms: null })
      expect(Number.isFinite(event.watch_registered_ms)).toBe(true)
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test.each(['session-start', 'settings-matcher'] as const)('test-73 validates %s watch evidence against actual launch settings', route => {
  const path = '/scratch/launch/token/wake'
  const entries: any[] = [{ hooks: [{ type: 'command', command: '/unused' }] }]
  if (route === 'settings-matcher') entries.push({ matcher: path, hooks: [] })
  const args = ['--settings', JSON.stringify({ hooks: { FileChanged: entries } })]
  expect(proof.assertKillResumeWatchRoute({ route, path }, args)).toBe(route)
  for (const wrong of ['unknown', route === 'session-start' ? 'settings-matcher' : 'session-start']) {
    expect(() => proof.assertKillResumeWatchRoute({ route: wrong, path }, args)).toThrow('watch route does not match launch settings')
  }
  if (route === 'settings-matcher') expect(() => proof.assertKillResumeWatchRoute({ route, path: '/foreign' }, args)).toThrow()
  expect(() => proof.assertKillResumeWatchRoute({ route, path }, [])).toThrow('launch has no settings')
  expect(() => proof.assertKillResumeWatchRoute({ route, path }, ['--settings', '{}'])).toThrow('launch has no FileChanged command')
  const driver = readFileSync(join(import.meta.dir, 'integration/fixtures/busy-kill-resume-driver.ts'), 'utf8')
  expect(driver).toContain('proof.assertKillResumeWatchRoute(watch, args)')
  expect(driver).toContain('checkWatch(initial, 0)')
  expect(driver).toContain('checkWatch(newWatch, delay)')
})

test('test-73 resume states its current busy_send delivery explicitly', () => {
  const driver = readFileSync(join(import.meta.dir, 'integration/fixtures/busy-kill-resume-driver.ts'), 'utf8')
  const calls = [...driver.matchAll(/await ad\('resume', (.+)\)/g)]
  expect(calls).toHaveLength(1)
  // Evaluate only the argument expression from the actual call, with an inert
  // identity; no driver, AD client or integration scenario is executed.
  const args = new Function('identity', `return (${calls[0]![1]})`)(['--instance-id', 'own'])
  expect(args).toEqual(['--instance-id', 'own', '--delivery', 'busy_send'])
})

test('test-73 retains its prerequisite, no-server boundary, force-only-after-observation and export hook', () => {
  const entry = readFileSync(join(import.meta.dir, 'integration/test-73-fmk-busy-kill-resume.sh'), 'utf8')
  const driver = readFileSync(join(import.meta.dir, 'integration/fixtures/busy-kill-resume-driver.ts'), 'utf8')
  expect(entry).toContain('# ci-requires: test-1')
  expect(entry).toContain('on_exit kill_resume_export')
  expect(entry).toContain('SCENARIO_CLOSING_ASSERTIONS=(assert_no_server_tmux assert_kill_resume_no_finished assert_no_cscb_delete)')
  expect(driver.indexOf("await observe(resumed.completed, proof.KILL_RESUME_OBSERVE_MS, 'before-force')"))
    .toBeLessThan(driver.indexOf('client.forceDelivery({ instance_id: instance })'))
  expect(driver).toContain("failed ||= classification !== 'delivered-new-launch'")
  expect(driver).toContain('TODO LEG_B_CSCB_IN_LOOP')
})
