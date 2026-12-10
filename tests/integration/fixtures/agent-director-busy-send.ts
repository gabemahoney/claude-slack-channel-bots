/** Synthetic AD custody facts; no Claude route, hooks or pane parsing.
 * The shell shim holds the control lock and records the invocation first.
 * Exit 75 preserves the real binary's authority for nonmatching calls.
 */
import assert from 'node:assert/strict'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixtureBusyResult } from './busy-result.ts'

const [directory, real, verbIndex, ...argv] = process.argv.slice(2)
const control = join(directory, 'agent-director-busy-send.json')
const verb = argv[Number(verbIndex)]
const options: Record<string, string | boolean> = {}
for (let i = Number(verbIndex) + 1; i < argv.length; i++) {
  const arg = argv[i], equals = arg.indexOf('=')
  if (equals !== -1) options[arg.slice(0, equals)] = arg.slice(equals + 1)
  else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) options[arg] = argv[++i]
  else options[arg] = true
}
// The native client's explicit boolean flag uses --confirmed-delivery=true.
// Normalize its two boolean values, retaining strict rejection of false,
// missing or malformed confirmation by the unchanged admission assertion.
if (options['--confirmed-delivery'] === 'true' || options['--confirmed-delivery'] === 'false') {
  options['--confirmed-delivery'] = options['--confirmed-delivery'] === 'true'
}
const config = JSON.parse(readFileSync(control, 'utf8'))
if (!['get', 'send-keys', 'get-delivery'].includes(verb)) process.exit(75)
function save() {
  const temporary = `${control}.${process.pid}`
  writeFileSync(temporary, JSON.stringify(config))
  renameSync(temporary, control)
}
function error(name: string, details?: unknown): never {
  console.error(JSON.stringify({ err_name: name, err_description: 'synthetic busy-send fixture', err_details: details ?? null }))
  process.exit(1)
}
function answer(value: unknown): never { console.log(JSON.stringify(value)); process.exit(0) }
const caller = options['--caller-uuid'], request = options['--delivery-request-id']
const pair = JSON.stringify([caller, request])
const owned = config.pairs?.[pair]
// Ownership is store-wide and precedes target/coverage admission checks.
if (verb === 'send-keys' && owned) {
  if (owned.text !== options['--text'] || owned.instance_id !== options['--instance-id']) {
    error('ErrCantSend', { class: 'cant_send', reason: 'id_conflict', resend_safe: false, retry_with: 'none' })
  }
  answer(owned.result)
}
if (verb !== 'get-delivery' && options['--instance-id'] !== config.instance_id) process.exit(75)
if (verb === 'get') {
  const result = spawnSync(real, argv, { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stdout.write(result.stdout ?? '')
    process.stderr.write(result.stderr ?? '')
    process.exit(result.status ?? 1)
  }
  const row = JSON.parse(result.stdout)
  const coverage = config.busy_send ?? 'absent'
  delete row.busy_send
  if (coverage !== 'absent') row.busy_send = coverage
  row.delivery = { awaiting_turn_start: 0 }
  if (config.lookup === 'held_idle') row.state = 'waiting'
  if (config.fallback_needs_get) { delete config.fallback_needs_get; save() }
  answer(row)
}
if (verb === 'send-keys') {
  if (config.busy_send !== 'covered') {
    if (config.fallback_needs_get) error('ErrInternal', { fixture: 'raw fallback preceded fresh get' })
    process.exit(75)
  }
  const forbidden = ['--key', '--no-enter', '--request-token', '--as', '--expect-pane-sha256', '--n-lines']
  if (forbidden.some(key => key in options) || !options['--text']) error('ErrInvalidFlags')
  assert.equal(options['--send-mode'], config.send_mode ?? 'steer_turn', 'wrong busy-send timing')
  assert.equal(options['--confirmed-delivery'], true, 'missing confirmation')
  assert(caller && request, 'missing custody identity')
  if (config.send === 'agent_not_covered') {
    config.busy_send = 'not_covered'; config.fallback_needs_get = true; save()
    error('ErrCantSend', { class: 'cant_send', reason: 'agent_not_covered', resend_safe: true, retry_with: 'new_send' })
  }
  if (['unknown', 'unknown_bound'].includes(config.lookup)) {
    // Simulate a lost pre-admission call, separately from admitted ownership.
    config.faults ??= {}
    const attempt = (config.faults[pair] ?? 0) + 1
    config.faults[pair] = attempt
    save()
    if (config.lookup === 'unknown_bound' || attempt === 1) error('ErrInternal')
  }
  config.pairs ??= {}
  const result = fixtureBusyResult({ instance_id: config.instance_id, caller_uuid: String(caller), request_id: String(request) }, false)
  if (config.lookup === 'held_idle') {
    result.reason = 'readiness_unknown'
    result.wait = { reason: 'readiness_unknown', since: new Date().toISOString() }
    result.session_id = config.session_id ?? result.session_id
  }
  config.pairs[pair] = { text: options['--text'], instance_id: options['--instance-id'], result }
  config.message_count = (config.message_count ?? 0) + 1
  save()
  answer(result)
}
if (!owned) answer({ lookup: 'unknown', result: null })
if (config.lookup === 'held_idle') {
  config.lookup_count = (config.lookup_count ?? 0) + 1
  save()
  answer({ lookup: 'found', result: owned.result })
}
if (!owned.result.final) {
  owned.result = fixtureBusyResult({ instance_id: owned.instance_id, caller_uuid: String(caller), request_id: String(request) }, true)
  save()
}
answer({ lookup: 'found', result: owned.result })
