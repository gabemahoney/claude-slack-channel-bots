import { describe, expect, test } from 'bun:test'
import {
  ALREADY_ANSWERED_PROMPT_TEXT,
  NO_OPEN_REQUEST_TEXT,
  SLACK_SECTION_TEXT_MAX,
  buildPermissionStatusMessage,
  permissionRequestSectionFromBlocks,
  type PermissionRequestSection,
  type PermissionStatus,
} from '../src/permission-message.ts'
import { RELAY_FALLEN_BACK_TEXT } from '../src/permission-notices.ts'

const requestSection = (): PermissionRequestSection => ({
  type: 'section',
  text: { type: 'mrkdwn', text: '🤖🛠️ *Bash*\n`printf b.v34-module`' },
})

// Notice wording is pinned by the notice suites; this table checks the status mapping.
const statusText = {
  allowed: '*Permission* — Allowed',
  denied_by_operator: '*Permission* — Denied by operator',
  timed_out: '⏱ *Permission* — Timed out',
  session_ended: '🪦 *Permission* — Session ended',
  closed: '*Permission* — Denied (closed)',
  relay_fallen_back: RELAY_FALLEN_BACK_TEXT,
  verdict_recorded: '*Permission* — verdict recorded; waiting for agent delivery confirmation',
  click_not_applied: NO_OPEN_REQUEST_TEXT,
  already_answered: ALREADY_ANSWERED_PROMPT_TEXT,
} satisfies Record<PermissionStatus, string>

describe('buildPermissionStatusMessage', () => {
  test.each(Object.entries(statusText) as Array<[PermissionStatus, string]>)('%s composes the status with an optional request using detached blocks', (status, text) => {
    const request = requestSection()
    const original = structuredClone(request)
    const verdict = { type: 'section', text: { type: 'mrkdwn', text } } satisfies PermissionRequestSection
    for (const input of [request, undefined]) {
      const rendered = buildPermissionStatusMessage(input, status)
      const repeated = buildPermissionStatusMessage(input, status)
      const expected = { text, blocks: input ? [original, verdict] : [verdict] }
      expect(rendered).toEqual(expected)
      expect(rendered.blocks).not.toBe(repeated.blocks)
      for (const [index, block] of rendered.blocks.entries()) {
        expect(block).not.toBe(repeated.blocks[index])
        expect(block.text).not.toBe(repeated.blocks[index]!.text)
      }
      if (input) {
        expect(rendered.blocks[0]).not.toBe(input)
        expect(rendered.blocks[0]!.text).not.toBe(input.text)
      }
      Object.assign(rendered.blocks[0]!.text, { text: 'changed request' })
      Object.assign(rendered.blocks.at(-1)!.text, { text: 'changed verdict' })
      rendered.blocks.push(requestSection())
      expect(request).toEqual(original)
      expect(repeated).toEqual(expected)
    }
  })
})

describe('permissionRequestSectionFromBlocks', () => {
  test.each(['ordinary', 'section limit'] as const)('accepts a valid first request at %s size', size => {
    const section = requestSection()
    const text = size === 'ordinary'
      ? section.text.text
      : section.text.text + 'x'.repeat(SLACK_SECTION_TEXT_MAX - section.text.text.length)
    const block = { ...section, text: { type: 'mrkdwn', text } } satisfies PermissionRequestSection
    expect(permissionRequestSectionFromBlocks([block])).toEqual(block)
  })

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['string', 'blocks'],
    ['array-like object', { 0: requestSection(), length: 1 }],
    ['empty array', []],
    ['null first block', [null]],
    ['array first block', [[]]],
    ['non-section first block', [{ ...requestSection(), type: 'actions' }]],
    ['missing text object', [{ type: 'section' }]],
    ['null text object', [{ type: 'section', text: null }]],
    ['non-mrkdwn text', [{ type: 'section', text: { type: 'plain_text', text: requestSection().text.text } }]],
    ['missing text type', [{ type: 'section', text: { text: requestSection().text.text } }]],
    ['non-string text', [{ type: 'section', text: { type: 'mrkdwn', text: 123 } }]],
    ['missing header prefix', [{ type: 'section', text: { type: 'mrkdwn', text: 'Bash\n`printf b.v34-module`' } }]],
    ['other header prefix', [{ type: 'section', text: { type: 'mrkdwn', text: '🤖 *Bash*\n`printf b.v34-module`' } }]],
    ['legacy Permission notice', [{ type: 'section', text: { type: 'mrkdwn', text: statusText.allowed } }]],
    ['one character over the bound', [{ type: 'section', text: { type: 'mrkdwn', text: requestSection().text.text + 'x'.repeat(SLACK_SECTION_TEXT_MAX + 1 - requestSection().text.text.length) } }]],
    ['invalid first block before a valid request', [{ type: 'actions' }, requestSection()]],
  ] as Array<[string, unknown]>)('rejects %s', (_name, blocks) => {
    expect(permissionRequestSectionFromBlocks(blocks)).toBeUndefined()
  })

  test('projects only the first request display, ignoring extra fields, later blocks and cycles', () => {
    const request = requestSection()
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const block = {
      ...request,
      block_id: 'discard-block-id',
      accessory: cycle,
      extra: cycle,
      text: { ...request.text, verbatim: true, extra: cycle },
    }
    const blocks = [block, { type: 'actions', elements: [] }, requestSection()]
    const extracted = permissionRequestSectionFromBlocks(blocks)
    expect(extracted).toEqual(request)
    expect(extracted).not.toBe(block)
    expect(extracted!.text).not.toBe(block.text)
    Object.assign(extracted!.text, { text: 'changed extraction' })
    expect(block.text.text).toBe(request.text.text)
    expect(permissionRequestSectionFromBlocks(blocks)).toEqual(request)

    // A cycle along a required field is malformed, rather than a request to traverse.
    const malformed: Record<string, unknown> = { type: 'section' }
    malformed.text = malformed
    expect(permissionRequestSectionFromBlocks([malformed])).toBeUndefined()
  })

  test.each(['first block', 'block type', 'block text', 'text type', 'text body'] as const)('rejects a throwing %s getter without throwing', field => {
    const throwing = (target: object, key: string) => Object.defineProperty(target, key, {
      get() { throw new Error('hostile permission block getter') },
    })
    const request = requestSection()
    const hostile = {
      'first block': throwing([], '0'),
      'block type': [throwing({ ...request }, 'type')],
      'block text': [throwing({ ...request }, 'text')],
      'text type': [{ ...request, text: throwing({ ...request.text }, 'type') }],
      'text body': [{ ...request, text: throwing({ ...request.text }, 'text') }],
    }
    expect(permissionRequestSectionFromBlocks(hostile[field])).toBeUndefined()
  })
})
