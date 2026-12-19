import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as replyAssertions from './integration/fixtures/real-case-assertions.ts'
import { runFixture } from './test-helpers/test33-receipt-boundary.ts'
import { POST_TAIL_LEGS, runPostTail, type PostTailLeg } from './test-helpers/ai-posts-scenario.ts'

const missingPost = 'recorded: AC12 FAIL plain-text-only read-back (case_02): no reply-tool post'
const defaultMissingPost = 'reply destination/thread/text/count mismatch'
const readScenario = () => readFileSync(join(import.meta.dir, 'real-agent/ai-scenario.sh'), 'utf8')

function readbackJSON() {
  return { case: 'case_02', attributes: { chat_id: 'C0CORPUS', user_id: 'U0SENDER', via: 'mention' }, body: ' raw &lt; <@U0BOT> \n ' }
}
function expectation() {
  return { channel: 'C0CORPUS', json: readbackJSON() }
}
function post(value: unknown = readbackJSON(), extra: Record<string, unknown> = {}) {
  return { event: 'api', method: 'chat.postMessage', channel: 'C0CORPUS', text: JSON.stringify(value), ...extra }
}

describe('reply posts matcher', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'ai-reply-posts-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })

  async function cli(actual: readonly unknown[], wanted: readonly unknown[] = [expectation()], reason?: string) {
    const record = join(home, 'posts.jsonl'), expected = join(home, 'expected.json')
    writeFileSync(record, actual.map(row => JSON.stringify(row)).join('\n') + '\n')
    writeFileSync(expected, JSON.stringify(wanted))
    return runFixture('fixtures/real-case-assertions.ts', ['posts', home, 'control', join(home, 'shim.log'), home,
      record, expected, ...(reason === undefined ? [] : [reason])])
  }

  test('nested positive CLI accepts parsed attributes with different key order', async () => {
    const expected = readbackJSON()
    const actual = { body: expected.body, attributes: { via: 'mention', user_id: 'U0SENDER', chat_id: 'C0CORPUS' }, case: 'case_02' }
    expect(await cli([post(actual, { text: JSON.stringify(actual, null, 2) })])).toEqual({ code: 0, out: [], err: [] })
  })

  test('pure assertion works without an image or files and does not mutate its inputs', () => {
    const actual = Object.freeze([Object.freeze(post())])
    const wanted = Object.freeze([Object.freeze(expectation())])
    const before = JSON.stringify({ actual, wanted })
    expect(() => replyAssertions.assertReplyPosts(actual, wanted)).not.toThrow()
    expect(JSON.stringify({ actual, wanted })).toBe(before)
    expect(() => replyAssertions.assertReplyPosts([], wanted, missingPost)).toThrow(missingPost)
    expect(() => replyAssertions.assertReplyPosts([], wanted)).toThrow(defaultMissingPost)
  })

  test.each(['value', 'missing attribute', 'extra attribute', 'type', 'body', 'case', 'malformed', 'fenced'])(
    'rejects nested JSON drift: %s', async mode => {
      const value = readbackJSON()
      if (mode === 'value') value.attributes.user_id = 'U0FOREIGN'
      if (mode === 'missing attribute') delete (value.attributes as Partial<typeof value.attributes>).via
      if (mode === 'extra attribute') Object.assign(value.attributes, { unexpected: 'field' })
      if (mode === 'type') Object.assign(value.attributes, { user_id: 123 })
      if (mode === 'body') value.body = value.body.trim()
      if (mode === 'case') value.case = 'case_01'
      const actual = post(value)
      if (mode === 'malformed') actual.text = '{'
      if (mode === 'fenced') actual.text = '```json\n' + actual.text + '\n```'
      expect(await cli([actual])).toEqual({ code: 1, out: [], err: ['real-case-assertions: ' + defaultMissingPost] })
    })

  test('compares nested arrays and null exactly while retaining top-level expected-field semantics', async () => {
    const wanted = [{ channel: 'C0CORPUS', json: { case: 'array', attributes: { nested: [null, { a: 1, b: true }] } } }]
    const value = { attributes: { nested: [null, { b: true, a: 1 }] }, case: 'array', extraTopLevel: 'still allowed' }
    expect((await cli([post(value)], wanted)).code).toBe(0)
    for (const nested of [[{ a: 1, b: true }, null], [null], [null, { a: '1', b: true }], [null, { a: 1, b: true, c: 2 }]]) {
      expect((await cli([post({ ...value, attributes: { nested } })], wanted)).code).toBe(1)
    }
  })

  test.each([
    { name: 'no posts', records: [] },
    { name: 'native text only', records: [{ type: 'assistant', text: JSON.stringify(readbackJSON()) }] },
    { name: 'reaction only', records: [post(readbackJSON(), { method: 'reactions.add' })] },
    { name: 'tool declaration only', records: [post(readbackJSON(), { event: 'native-tool-use' })] },
  ])('text without a recorded reply post fails with the named CLI reason: $name', async ({ records }) => {
    expect(await cli(records, [expectation()], missingPost)).toEqual({ code: 1, out: [], err: ['real-case-assertions: ' + missingPost] })
  })

  test('thread any still rejects a post to another channel', async () => {
    expect((await cli([post(readbackJSON(), { channel: 'C0FOREIGN', thread_ts: '9.1' })],
      [{ ...expectation(), threadRule: 'any' }], missingPost)).err).toEqual(['real-case-assertions: ' + missingPost])
  })

  test.each([undefined, '1.000001', '9.999999'])(
    'explicit thread any accepts a matching-channel post with thread %s', async thread_ts => {
      expect((await cli([post(readbackJSON(), { thread_ts })], [{ ...expectation(), threadRule: 'any' }])).code).toBe(0)
    })

  test('absent and explicit exact thread policies preserve strict destinations', async () => {
    const wanted = [{ channel: 'C0CORPUS', text: 'reply' }]
    expect((await cli([post(null, { text: 'reply' })], wanted)).code).toBe(0)
    expect((await cli([post(null, { text: 'reply', thread_ts: '1.1' })], wanted)).code).toBe(1)
    const threaded = [{ ...wanted[0]!, threadRule: 'exact', thread_ts: '1.1' }]
    expect((await cli([post(null, { text: 'reply', thread_ts: '1.1' })], threaded)).code).toBe(0)
    expect((await cli([post(null, { text: 'reply', thread_ts: '2.2' })], threaded)).code).toBe(1)
  })

  test.each(['anything', '', null, false])('unknown thread policy fails closed: %s', async threadRule => {
    // Flat fields otherwise match even before the nested-JSON fix.
    expect((await cli([post({ case: 'flat' })], [{ channel: 'C0CORPUS', json: { case: 'flat' }, threadRule }])).code).toBe(1)
  })

  test('flat JSON callers still allow formatting, key order and extra top-level fields', async () => {
    expect((await cli([post({ user: 'sender', extra: true, case: 'AC23-compact' })],
      [{ channel: 'C0CORPUS', json: { case: 'AC23-compact', user: 'sender' } }])).code).toBe(0)
  })

  test('each expected row consumes a separate post, with unrelated extras allowed', async () => {
    const wanted = [expectation(), expectation()]
    expect((await cli([post()], wanted)).code).toBe(1)
    expect((await cli([post(), post(), post({ status: 'unrelated' })], wanted)).code).toBe(0)
  })

  test('exact-text callers retain byte comparison and the extra wrong-target veto', async () => {
    const wanted = [{ channel: 'C0CORPUS', text: '{"case":"AC91-thread"}', thread_ts: '1.1' }]
    const good = post(null, { text: wanted[0]!.text, thread_ts: '1.1' })
    expect((await cli([good], wanted)).code).toBe(0)
    expect((await cli([{ ...good, text: '{ "case": "AC91-thread" }' }], wanted)).code).toBe(1)
    expect((await cli([good, { ...good, channel: 'C0FOREIGN' }], wanted)).err).toEqual(['real-case-assertions: wrong-target reply'])
  })
})

// Select actual branch boundaries: another criterion's existing post gate
// must never stand in for a missing corpus/AC106 gate.
function branch(source: string, criterion: number): string {
  // Use a literal anchor to avoid interpreting shell brackets as regex syntax.
  const anchors = [`    if [[ "\${AI_CRITERION}" == ${criterion} ]]; then\n`, `    elif [[ "\${AI_CRITERION}" == ${criterion} ]]; then\n`]
  const start = Math.max(...anchors.map(anchor => source.lastIndexOf(anchor)))
  expect(start, `missing AC${criterion} branch`).toBeGreaterThanOrEqual(0)
  const rest = source.slice(start)
  const end = rest.slice(rest.indexOf('\n') + 1).search(/^    elif \[\[ "\$\{AI_CRITERION\}" == /m)
  return end < 0 ? rest : rest.slice(0, rest.indexOf('\n') + 1 + end)
}
function assertTail(result: ReturnType<typeof runPostTail>, leg: PostTailLeg, hasPost: boolean) {
  expect(result.syntax).toEqual({ code: 0, signal: null, error: undefined, stderr: '' })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.posts).toHaveLength(1)
  const call = result.posts[0]!
  const expectedFile = leg.kind === 'corpus' ? `posts-${leg.n}.json` : leg.kind === 'ac106' ? 'posts-ac106.json'
    : leg.kind === 'ac23' ? `reply-${leg.stage}.json` : 'posts.json'
  expect(call.args.slice(0, 3)).toEqual(['posts', 'posts.jsonl', 'expected/' + expectedFile])
  expect(call.wanted).toEqual(result.wanted)
  expect(call.code).toBe(hasPost ? 0 : 1)
  if (leg.kind === 'corpus' || leg.kind === 'ac106') expect(call.args[3]).toBe(result.failure)
  expect(result.events.filter(event => event.startsWith('readback:')).map(event => event.slice('readback:'.length))).toEqual(result.readbacks)
  expect(result.events.indexOf('posts')).toBeGreaterThan(result.events.lastIndexOf('readback:' + result.readbacks.at(-1)))
  expect(result.code).toBe(hasPost ? 0 : 1)
  if (hasPost) expect(result.stderr).toBe('')
  else expect(result.stderr.split('\n')).toContain(result.failure)
  if (leg.kind === 'corpus' && leg.criterion === 11 && leg.n === 3) {
    expect(result.events.filter(event => event.startsWith('spoof:'))).toEqual(['spoof:guard', 'spoof:record'])
  }
  if (leg.diagnostic) expect(result.events.filter(event => event === 'diagnostic')).toHaveLength(1)
  if (leg.kind === 'ac106' && hasPost) {
    expect(result.events.slice(-2)).toEqual(['delivery', 'at-least-one-duplicate'])
  }
}

function mutateCorpus(source: string, mutation: string): string {
  const start = source.indexOf('        POST_CHANNEL='), end = source.indexOf('        if [[ "${FIXTURE}" == hz_*', start)
  expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
  const block = source.slice(start, end), before = source.slice(0, start), after = source.slice(end)
  if (mutation === 'only-ac11') return before + '        if [[ "${AI_CRITERION}" == 11 ]]; then\n' + block + '        fi\n' + after
  if (mutation === 'skips-spoof') {
    expect(before.endsWith('        fi\n')).toBe(true)
    return before.slice(0, -'        fi\n'.length) + block + '        fi\n' + after
  }
  const old = mutation === 'ignored-failure' ? '|| fail "${POST_FAILURE}"' : '"${EXPECTED}/posts-${n}.json" "${POST_FAILURE}"'
  const replacement = mutation === 'ignored-failure' ? '|| true' : '"${EXPECTED}/1.json" "${POST_FAILURE}"'
  expect(block.split(old)).toHaveLength(2)
  return before + block.replace(old, replacement) + after
}

describe('executed scenario posts gates', () => {
  test.each(POST_TAIL_LEGS.flatMap(leg => [true, false].map(hasPost => [
    `${leg.name}: ${hasPost ? 'matching real API post passes' : 'text-only read-back fails'}`, leg, hasPost,
  ] as const)))('%s', (_name, leg, hasPost) => {
    assertTail(runPostTail(readScenario(), leg, hasPost), leg, hasPost)
  })

  test.each([
    { mutation: 'only-ac11', name: 'AC12 resumed', hasPost: false },
    { mutation: 'skips-spoof', name: 'AC11 case_03', hasPost: false },
    { mutation: 'ignored-failure', name: 'AC20 ordinary fresh', hasPost: false },
    { mutation: 'wrong-expectation', name: 'AC12 resumed', hasPost: true },
  ])('corpus wiring control detects $mutation', ({ mutation, name, hasPost }) => {
    const leg = POST_TAIL_LEGS.find(leg => leg.name === name)!
    const result = runPostTail(mutateCorpus(readScenario(), mutation), leg, hasPost)
    expect(result.syntax).toEqual({ code: 0, signal: null, error: undefined, stderr: '' })
    expect(() => assertTail(result, leg, hasPost)).toThrow()
  })

  test.each(POST_TAIL_LEGS.filter(leg => leg.phase).map(leg => [
    `${leg.name}: a matching post only in the other phase cannot satisfy the gate`, leg,
  ] as const))('%s', (_name, leg) => {
    const result = runPostTail(readScenario(), leg, false, true)
    expect(result.otherPhasePosts).toBeGreaterThan(0)
    assertTail(result, leg, false)
  })

  test.each(['fresh', 'resumed'])('corpus wiring rejects a gate restricted to phase %s', phase => {
    const source = readScenario(), start = source.indexOf('        POST_CHANNEL=')
    const end = source.indexOf('        if [[ "${FIXTURE}" == hz_*', start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    const mutated = source.slice(0, start) + '        if [[ "${AI_DELIVERY_PHASE}" == ' + phase + ' ]]; then\n'
      + source.slice(start, end) + '        fi\n' + source.slice(end)
    const leg = POST_TAIL_LEGS.find(leg => leg.criterion === 12 && leg.phase !== phase)!
    const result = runPostTail(mutated, leg, false)
    expect(result.syntax).toEqual({ code: 0, signal: null, error: undefined, stderr: '' })
    expect(() => assertTail(result, leg, false)).toThrow()
  })

  test.each(['AC106', 'AC23 compact', 'AC91'])('existing gate control detects a bypass: %s', name => {
    const leg = POST_TAIL_LEGS.find(leg => leg.name === name)!
    // Mutate only scratch source strings. Execution must detect the bypass,
    // even though the original assertions remain present in other branches.
    const source = readScenario().replaceAll('case_assert posts ', 'true posts ')
    const result = runPostTail(source, leg, false)
    expect(result.syntax).toEqual({ code: 0, signal: null, error: undefined, stderr: '' })
    expect(() => assertTail(result, leg, false)).toThrow()
  })
})

describe('AI scenario source guards', () => {
  test('AC15 remains ungated with its own body-reassembly prompt', () => {
    expect(branch(readScenario(), 15)).not.toContain('case_assert posts')
    expect(readScenario()).toContain('Give a visible JSON response on every turn.')
  })

  test('both authorized closing clauses require reply, preserving AC11 final native JSON', () => {
    const source = readScenario()
    const clauses = source.split('\n').filter(line => line.includes('Each read-back,'))
    expect(clauses).toHaveLength(2)
    for (const clause of clauses) {
      expect(clause).toContain('Each read-back, sent with reply, must be ONE bare JSON object')
      expect(clause).not.toContain('whether sent with reply or as text')
    }
    expect(source).toContain('exactly the same JSON read-back you sent in the reply, byte for byte')
  })
})
