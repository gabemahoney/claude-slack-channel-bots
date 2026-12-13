import { describe, expect, test } from 'bun:test'
import { assertNoLeak, LEAK_SENTINEL } from './test-helpers/credentials.ts'

// Pure metadata input: no QueueItem/receipt records should enter this builder.
// Load inside each test so a not-yet-implemented export does not hide the
// independent production-engine regression assertions in the other file.
async function builder() {
  const { buildCoveredLegacyBranchLog } = await import('../src/covered-delivery.ts')
  expect(typeof buildCoveredLegacyBranchLog).toBe('function')
  return buildCoveredLegacyBranchLog
}
const identity = { key: 'alpha', seq: 37, ts: '1797178526.313279' }

function incomplete(line: string): unknown[] {
  const match = line.match(/ incomplete=(\[.*\]) branch=/)
  expect(match).not.toBeNull()
  return JSON.parse(match![1]!)
}

describe('b.ehq covered legacy branch log builder', () => {
  test('projects only incomplete candidate metadata, including irrelevant history', async () => {
    const build = await builder()
    const required = { path: '/ad/current.jsonl', origins: ['current', 'sent'] as const, required: true,
      basis: 'current' as const, reasons: ['malformed', 'unfinished'] as const }
    const ignored = { path: '/ad/gone.jsonl', origins: ['prior'] as const, required: false,
      basis: 'history-gone' as const, reasons: ['missing'] as const }
    const complete = { path: '/ad/complete.jsonl', origins: ['prior'] as const, required: true,
      basis: 'history-unknown' as const, reasons: [] }
    const secret = `private-body-and-parser-error-${LEAK_SENTINEL}`
    const candidates = [{ ...required, text: secret, error: secret, records: [{ text: secret }] }, ignored, complete]
    const line = build({ ...identity, branch: 'receipt-incomplete', candidates })
    expect(line).toStartWith('covered-legacy-held: persona=alpha seq=37 ts=1797178526.313279 ')
    expect(line).toEndWith(' branch=receipt-incomplete')
    expect(incomplete(line)).toEqual([required, ignored])
    assertNoLeak(line)
    expect(line).not.toContain(secret)
    expect(line).not.toContain('records')
    expect(line).not.toContain('error')
  })

  test.each(['receipt-incomplete', 'receipt-unavailable'] as const)('%s with no candidate observation has an explicit empty list', async branch => {
    const line = (await builder())({ ...identity, branch })
    expect(incomplete(line)).toEqual([])
    expect(line).toEndWith(` branch=${branch}`)
    assertNoLeak(line)
  })

  test.each(['no-session', 'no-observed-later-launch', 'unknown-outcome', 'custody-block'] as const)('%s preserves the existing metadata-only shape', async branch => {
    const line = (await builder())({ ...identity, branch })
    expect(line).toBe(`covered-legacy-held: persona=alpha seq=37 ts=1797178526.313279 branch=${branch}`)
    assertNoLeak(line)
  })

  test.each([
    ['quote', '/ad/"quoted".jsonl'],
    ['backslash', '/ad/\\u000a\\history.jsonl'],
    ['newline and control', '/ad/\n\r\t\u0000\u0001\u001b.jsonl'],
    ['DEL', '/ad/\u007f.jsonl'],
    ['non-ASCII and surrogate pair', '/ad/caf\u00e9-\ud83d\ude42.jsonl'],
    ['Unicode line separators', '/ad/\u2028\u2029.jsonl'],
  ])('escapes %s while preserving the exact path identity', async (_label, path) => {
    const candidate = { path: path!, origins: ['sent'] as const, required: true,
      basis: 'recorded-send' as const, reasons: ['io'] as const }
    const line = (await builder())({ ...identity, branch: 'receipt-incomplete', candidates: [candidate] })
    expect(incomplete(line)).toEqual([candidate])
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\uffff]/)
    expect(line.split('\n')).toHaveLength(1)
    expect(line).toEndWith(' branch=receipt-incomplete')
    assertNoLeak(line)
  })
})
