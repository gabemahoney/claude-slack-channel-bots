/** Direct harness input only: extracted shell functions and an inert .real
 * executable, never the integration driver, native AD, Docker or a model. */
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cannedListRow } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const integration = join(import.meta.dir, 'integration')
const library = readFileSync(join(integration, 'lib/real-scenario.sh'), 'utf8')
const instance = 'cscb_input_fixture'
function declaration(name: string) {
  const match = library.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
  expect(match, `missing shell helper ${name}`).not.toBeNull()
  return match![0]
}
function refusal(outcome = 'not_started', details: Record<string, unknown> = {}, errName = 'ErrSubmissionUnconfirmed') {
  return JSON.stringify({ err_name: errName, err_description: 'synthetic input refusal', err_details: {
    outcome, keys_sent: false, bytes_attempted: 0, ...details,
  } })
}
function run(options: { old?: boolean; verb?: 'send-keys' | 'pause'; reply?: string;
  states?: string[]; readReply?: string; readFails?: boolean; repeat?: boolean; success?: boolean;
  diagnostic?: boolean; discardStdout?: boolean; failureStatus?: number; failureStdout?: boolean } = {}) {
  const root = mkdtempSync('/tmp/real-ad-input-')
  const verb = options.verb ?? 'send-keys'
  const reply = options.reply ?? refusal()
  try {
    mkdirSync(join(root, 'bin'))
    for (const [name, value] of Object.entries({ clock: '0', writes: '0', reads: '0', reply })) {
      writeFileSync(join(root, name), `${value}\n`)
    }
    const states = options.states ?? ['waiting']
    states.forEach((state, i) => writeFileSync(join(root, `row-${i + 1}`),
      `${options.readReply ?? JSON.stringify(cannedListRow({ instance_id: instance, state: state as 'waiting' | 'working' }))}\n`))
    // real_ad bypasses agent-director-shim.sh, so replace only its explicit
    // .real target. This script records argv and returns synthetic JSON.
    writeFileSync(join(root, 'bin/agent-director.real'), [
      '#!/bin/bash', 'root="${0%/bin/*}"', 'printf "%s\\n" "$*" >> "$root/calls"',
      'if [[ "$1" == status ]]; then',
      '  read -r count < "$root/reads"; count=$((count + 1)); printf "%s\\n" "$count" > "$root/reads"',
      `  (( count <= ${states.length} )) || count=${states.length}`,
      '  read -r reply < "$root/row-$count"; printf "%s\\n" "$reply"',
      `  exit ${options.readFails ? 1 : 0}`, 'fi',
      'read -r count < "$root/writes"; count=$((count + 1)); printf "%s\\n" "$count" > "$root/writes"',
      `if ${options.success ? 'false' : options.repeat ? 'true' : '(( count == 1 ))'}; then`,
      `  reply="$(< "$root/reply")"; printf "%s\\n" "$reply" >&2; ${options.failureStdout ? 'printf "failure stdout\\n";' : ''} exit ${options.failureStatus ?? 1}`, 'fi',
      'printf \'{"accepted":true}\\n\'',
      options.diagnostic ? 'printf "successful diagnostic\\n" >&2' : '',
    ].join('\n') + '\n', { mode: 0o755 })
    const script = [
      'set -euo pipefail', 'SCENARIO_AD_ROOT="$1"', 'SCENARIO_POLL_S=0.2',
      'require_scenario_home() { :; }', declaration('real_ad'),
      options.old ? '' : declaration('real_ad_input'),
      '_scenario_now_ms() { local now; read -r now < "$SCENARIO_AD_ROOT/clock"; printf "%s\\n" "$now"; }',
      // Advance ten simulated seconds per poll; no real sleeps in unit tests.
      'sleep() { local now; read -r now < "$SCENARIO_AD_ROOT/clock"; printf "%s\\n" "$((now + 10000))" > "$SCENARIO_AD_ROOT/clock"; }',
      options.old ? `real_ad ${verb} --instance-id ${instance}${verb === 'send-keys' ? " --text '/compact'" : ''} >/dev/null` :
        `real_ad_input ${verb} ${instance}${verb === 'send-keys' ? " --text '/compact'" : ''}${options.success && !options.discardStdout ? '' : ' >/dev/null'}`,
    ].join('\n')
    const child = spawnSync('bash', ['-c', script, 'synthetic-input', root], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'jq', 'mktemp', 'cat', 'rm'], extras: { TMPDIR: root } }), encoding: 'utf8', timeout: 3000,
    })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
    const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')
    const result = { status: child.status, stdout: child.stdout, stderr: child.stderr, calls }
    assertNoLeak(result)
    return result
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('old one-shot direct call aborts on a proven not_started refusal', () => {
  const result = run({ old: true })
  expect(result.status).toBe(1)
  expect(result.calls).toEqual([`send-keys --instance-id ${instance} --text /compact`])
  expect(result.stderr).toContain(refusal())
})

test.each(['send-keys', 'pause'] as const)('%s reissues once after not_started and a fresh waiting read', verb => {
  const result = run({ verb, states: ['working', 'waiting'],
    reply: refusal('not_started', {}, verb === 'pause' ? 'ErrInternal' : 'ErrSubmissionUnconfirmed') })
  expect(result.status).toBe(0)
  const write = `${verb} --instance-id ${instance}${verb === 'send-keys' ? ' --text /compact' : ''}`
  expect(result.calls).toEqual([write, `status --instance-id ${instance}`, `status --instance-id ${instance}`, write])
  expect(result.stdout).toBe('')
})

test.each([
  ['submission_unconfirmed', refusal('submission_unconfirmed', { keys_sent: true, bytes_attempted: 8 })],
  ['partial_input_unconfirmed', refusal('partial_input_unconfirmed', { keys_sent: true, bytes_attempted: 8 })],
  ['uncertain outcome with no-input flags', refusal('submission_unconfirmed')],
  ['partial outcome with no-input flags', refusal('partial_input_unconfirmed')],
  ['other error', JSON.stringify({ err_name: 'ErrInternal' })],
  ['unparseable reply', 'not JSON'],
  ['keys attempted', refusal('not_started', { keys_sent: true })],
  ['bytes attempted', refusal('not_started', { bytes_attempted: 1 })],
  ['missing evidence', refusal('not_started', { keys_sent: null })],
  ['string evidence', refusal('not_started', { bytes_attempted: '0' })],
  ['multiple JSON replies', refusal() + '\n' + refusal()],
])('%s fails with exactly one write and retains AD output', (_label, reply) => {
  const result = run({ reply })
  expect(result.status).toBe(1)
  expect(result.calls).toHaveLength(1)
  expect(result.stderr).toContain(reply)
})

test('not_started fails at the deadline while the row stays working, without resending', () => {
  const result = run({ states: ['working'] })
  expect(result.status).toBe(1)
  expect(result.calls.filter(call => call.startsWith('send-keys '))).toHaveLength(1)
  expect(result.calls.filter(call => call.startsWith('status ')).length).toBeGreaterThan(0)
  expect(result.stderr).toContain(refusal())
})

test('repeated not_started refusals share one bounded deadline', () => {
  const result = run({ repeat: true })
  expect(result.status).toBe(1)
  expect(result.calls.filter(call => call.startsWith('send-keys ')).length).toBeGreaterThan(1)
  expect(result.calls.length).toBeLessThan(10)
  expect(result.stderr).toContain(refusal())
})

test.each([{ readFails: true }, { readReply: 'invalid row' }])('an unreadable waiting observation never authorizes a resend: %j', options => {
  const result = run(options)
  expect(result.status).toBe(1)
  expect(result.calls.filter(call => call.startsWith('send-keys '))).toHaveLength(1)
  expect(result.stderr).toContain(refusal())
})

test('successful writes preserve their stdout without a state probe', () => {
  const result = run({ success: true })
  expect(result.status).toBe(0)
  expect(result.calls).toHaveLength(1)
  expect(result.stdout).toBe('{"accepted":true}\n')
  expect(result.stderr).toBe('')
})

test.each([false, true])('successful diagnostics stay on stderr with stdout discarded=%s', discardStdout => {
  const result = run({ success: true, diagnostic: true, discardStdout })
  expect(result.status).toBe(0)
  expect(result.calls).toHaveLength(1)
  expect(result.stdout).toBe(discardStdout ? '' : '{"accepted":true}\n')
  expect(result.stderr).toBe('successful diagnostic\n')
})

test('failure classification reads AD stderr and retains both diagnostics and the original status', () => {
  const result = run({ reply: refusal('submission_unconfirmed'), failureStatus: 7, failureStdout: true })
  expect(result.status).toBe(7)
  expect(result.calls).toHaveLength(1)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('failure stdout\n')
  expect(result.stderr).toContain(refusal('submission_unconfirmed'))
})

test('a no-input refusal on AD stderr can recover despite separate stdout diagnostics', () => {
  const result = run({ failureStdout: true })
  expect(result.status).toBe(0)
  expect(result.calls).toEqual([
    `send-keys --instance-id ${instance} --text /compact`, `status --instance-id ${instance}`,
    `send-keys --instance-id ${instance} --text /compact`,
  ])
})

test('all five direct real-agent input sites use the guarded helper', () => {
  const sites = ['test-32-fmk-real-order.sh', 'test-34-fmk-real-compact.sh', 'test-38-fmk-real-cron.sh']
  for (const site of sites) {
    const source = readFileSync(join(integration, site), 'utf8')
    expect(source.match(/^[ \t]*real_ad_input (send-keys|pause) /gm) ?? [], site).toHaveLength(1)
  }
  const ai = join(import.meta.dir, 'real-agent')
  expect(readFileSync(join(ai, 'ai-scenario.sh'), 'utf8').match(/^[ \t]*real_ad_input send-keys /gm) ?? []).toHaveLength(2)
  function scan(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (entry.name.endsWith('.sh')) {
        expect(readFileSync(path, 'utf8').match(/\breal_ad\s+(send-keys|pause)\b/g) ?? [], path).toHaveLength(0)
      }
    }
  }
  scan(integration)
  scan(ai)
})
