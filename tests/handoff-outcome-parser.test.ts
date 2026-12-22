/**
 * Only the server's first, decoded request ID can identify an outcome.
 *
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, test } from 'bun:test'

import { handoffRequestLine, handoffResultOf } from '../src/cli-teardown.ts'
import type { HandoffBinding } from '../src/handoff-binding.ts'
import {
  handoffAcceptedLine, handoffFailedLine, handoffNotAppliedLine, handoffUnknownLine,
  parseHandoffOutcomeLine, type HandoffOutcome,
} from '../src/handoff-outcome.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { handoffBindingFor } from './test-helpers/retired-keys.ts'

const ACK_MS = Date.UTC(2026, 4, 6, 7, 8, 9, 123)

function stamped(line: string): string {
  return `[${new Date(ACK_MS).toISOString()}] ${line}`
}

function parse(line: string, requestId: string) {
  const outcome = parseHandoffOutcomeLine(line, requestId)
  assertNoLeak({ line, outcome })
  return outcome
}

function expectMatch(line: string, requestId: string, kind: HandoffOutcome['kind']): string {
  const outcome = parse(line, requestId)
  expect(outcome?.requestId).toBe(requestId)
  expect(outcome?.kind).toBe(kind)
  // Check the complete detail against the producer without pinning its prose again.
  expect(line.endsWith(` — ${outcome!.detail}`)).toBe(true)
  return outcome!.detail
}

describe('parseHandoffOutcomeLine', () => {
  test.each<[HandoffOutcome['kind'], string, (key: string, binding: HandoffBinding) => string]>([
    ['accepted', 'adoption', handoffAcceptedLine],
    ['failed', 'refusal', (key, b) => handoffFailedLine(key, b, 'refused', 'adoption-refusal')],
    ['failed', 'other error', (key, b) => handoffFailedLine(key, b, 'error', 'failed')],
    ['unknown', 'lost reply', handoffUnknownLine],
    ['not applied', 'discard', (key, b) => handoffNotAppliedLine(key, b, 'cleared', ACK_MS)],
    ['not applied', 'changed agent', (key, b) => handoffNotAppliedLine(key, b, 'unsupported-agent', ACK_MS)],
    ['not applied', 'expiry', (key, b) => handoffNotAppliedLine(key, b, 'replaced', ACK_MS + b.windowMs)],
  ])('%s (%s) matches raw and timestamped lines and rejects truncation', (kind, _, build) => {
    const binding = handoffBindingFor('a"\\b', ACK_MS)
    const line = build('Ops "night" \\ team', binding)
    const detail = expectMatch(line, binding.requestId, kind)
    expect(expectMatch(stamped(line), binding.requestId, kind)).toBe(detail)
    expect(parse(line, binding.requestId + 'x')).toBeUndefined()
    expect(parse(line.slice(0, -1), binding.requestId)).toBeUndefined()
  })

  test('equivalent JSON escapes match the decoded ID, never its encoded spelling', () => {
    const binding = handoffBindingFor('α/"\\end', ACK_MS)
    const line = handoffAcceptedLine('ops', binding)
    const alternate = line.replace('α/', String.raw`\u03b1\/`)
    const detail = expectMatch(line, binding.requestId, 'accepted')
    expect(alternate).not.toBe(line)
    expect(expectMatch(alternate, binding.requestId, 'accepted')).toBe(detail)
    expect(parse(alternate, String.raw`request-\u03b1\/\"\\end`)).toBeUndefined()
  })

  test('rejects an empty action or missing explanation even when the surrounding text is intact', () => {
    const binding = handoffBindingFor('17', ACK_MS)
    const action = handoffNotAppliedLine('ops', binding, { action: 'held' }, ACK_MS)
    const unknown = handoffUnknownLine('ops', binding, 'unreachable')
    expectMatch(action, binding.requestId, 'not applied')
    expectMatch(unknown, binding.requestId, 'unknown')
    expect(parse(action.replace('held', ''), binding.requestId)).toBeUndefined()
    expect(parse(unknown.replace('unreachable', ''), binding.requestId)).toBeUndefined()
  })

  test('a longer ID, a quoted key or the source cannot supply the requested identity', () => {
    const { requestId } = handoffBindingFor('wanted', ACK_MS)
    const other = handoffBindingFor('other', ACK_MS)
    const longer = { ...other, requestId: `${requestId}-extra` }
    const lines = [
      [handoffAcceptedLine('ops', longer), longer.requestId],
      [handoffAcceptedLine(requestId, other), other.requestId],
      [handoffAcceptedLine('ops', { ...other, fromAgent: requestId }), other.requestId],
    ]
    for (const [line, actualId] of lines) {
      expectMatch(line, actualId, 'accepted')
      expect(parse(line, requestId)).toBeUndefined()
    }
  })

  test.each<[HandoffOutcome['kind'], (key: string, binding: HandoffBinding, detail: string) => string]>([
    ['failed', (key, b, detail) => handoffFailedLine(key, b, detail, 'failed')],
    ['unknown', handoffUnknownLine],
    ['not applied', (key, b, action) => handoffNotAppliedLine(key, b, { action }, ACK_MS)],
  ])('%s keeps its kind when the key and detail quote an accepted outcome', (kind, build) => {
    const wanted = handoffBindingFor('wanted', ACK_MS)
    const other = handoffBindingFor('other', ACK_MS)
    const decoy = handoffAcceptedLine('ops', wanted)
    const plainKey = build('ops', other, decoy)
    const quotedKey = build(`old "\\key" ${decoy}`, other, decoy)
    const detail = expectMatch(plainKey, other.requestId, kind)
    expect(detail).toContain(decoy)
    expect(expectMatch(quotedKey, other.requestId, kind)).toBe(detail)
    expect(parse(plainKey, wanted.requestId)).toBeUndefined()
    expect(parse(quotedKey, wanted.requestId)).toBeUndefined()
  })

  test.each([
    ['missing request field', 'request_id="request-17" ', ''],
    ['empty request', '"request-17"', '""'],
    ['unquoted request', '"request-17"', 'request-17'],
    ['bad request escape', '"request-17"', String.raw`"request-\q"`],
    ['unterminated request', '"request-17"', '"request-17'],
    ['invalid key escape', '"Ops team"', String.raw`"Ops \u12"`],
    ['unsafe bare key', '"Ops team"', 'Ops!'],
    ['missing persona', 'persona="Ops team" ', ''],
    ['duplicate request field', 'from_agent=', 'request_id='],
    ['non-string source', '"agent-17"', 'null'],
    ['invalid source escape', '"agent-17"', String.raw`"agent-\q"`],
    ['unterminated source', '"agent-17"', '"agent-17'],
    ['missing source', 'from_agent="agent-17" ', ''],
  ])('rejects %s even with a complete outcome detail', (_, field, replacement) => {
    const binding = handoffBindingFor('17', ACK_MS)
    const line = handoffAcceptedLine('Ops team', binding)
    expectMatch(line, binding.requestId, 'accepted')
    const malformed = line.replace(field, replacement)
    expect(malformed).not.toBe(line)
    expect(parse(malformed, binding.requestId)).toBeUndefined()
  })

  test('requires a nonempty acknowledgement even for a line with an empty request', () => {
    const binding = handoffBindingFor('17', ACK_MS)
    expect(parse(handoffAcceptedLine('ops', { ...binding, requestId: '' }), '')).toBeUndefined()
  })

  test('ignores prose, invalid timestamps and CLI summaries quoting the server', () => {
    const binding = handoffBindingFor('17', ACK_MS)
    const { requestId } = binding
    const line = handoffAcceptedLine('ops', binding)
    expectMatch(stamped(line), requestId, 'accepted')
    const persona = { key: 'ops', name: 'Ops' }
    const result = handoffResultOf(persona, {
      originalSessionId: undefined, sourceSessionId: undefined, seenLive: false, final: { row: null },
      outcome: { kind: 'failed', requestId, detail: line },
    })
    for (const text of [
      `handoff accepted for ${requestId}`, `another writer: ${line}`, stamped(`echo ${line}`),
      `[2026-02-31T00:00:00.000Z] ${line}`, stamped(stamped(line)),
      handoffRequestLine(persona, line), stamped(result.line),
    ]) expect(parse(text, requestId)).toBeUndefined()
  })

  test.each([
    ['CR', '\r'], ['LF', '\n'], ['line separator', '\u2028'], ['paragraph separator', '\u2029'],
  ])('rejects a %s within a description', (_, separator) => {
    const binding = handoffBindingFor('17', ACK_MS)
    const line = handoffFailedLine('ops', binding, 'first second', 'failed')
    expectMatch(line, binding.requestId, 'failed')
    expect(parse(line.replace('first second', `first${separator}second`), binding.requestId)).toBeUndefined()
  })
})
