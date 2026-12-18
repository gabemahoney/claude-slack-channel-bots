import { expect } from 'bun:test'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL, sentinelTicketUrl } from './credentials.ts'

export const MASKING_OVERLAPS = ['token digit', 'URL scheme', 'token body fragment'] as const
export type MaskingOverlap = typeof MASKING_OVERLAPS[number]

/** Short selected environment values overlap recognized credentials on the same line. */
export function maskingOverlap(kind: MaskingOverlap) {
  const token = fakeToken(BOT_TOKEN_PREFIX, 'overlap-private-tail')
  const envSecret = fakeToken('', 'exact-env-value')
  const overlap = kind === 'token digit' ? { TEST_AUTH_FLAG: '1' }
    : kind === 'URL scheme' ? { AUTH_PROXY_SCHEME: 'https' }
    : { TEST_AUTH_FRAGMENT: LEAK_SENTINEL.slice(0, 6) }
  const target = kind === 'URL scheme' ? sentinelTicketUrl('https://slack.invalid') : token
  return {
    env: { ...overlap, TEST_SECRET: envSecret },
    text: `overlap-value ${target}\nopaque-env ${envSecret}\nsafe-event elapsed=42\n`,
  }
}

export function expectOverlapMasked(output: string) {
  // Check the independent exact-value rule before the failing overlap assertion.
  expect(output.includes('opaque-env [redacted]\n')).toBe(true)
  expect(output.includes('safe-event elapsed=42\n')).toBe(true)
  assertNoLeak(output)
  // An env substitution inside the sentinel can remove that whole marker while
  // leaking the token's remaining body. Absence of the original token is weaker.
  expect(output.includes('overlap-private-tail')).toBe(false)
  expect(output.includes(LEAK_SENTINEL.slice(6))).toBe(false)
}
