/** Synthetic, independently detectable access, refresh and ID values for the live runner. */
import { expect } from 'bun:test'
import { fakeToken, LEAK_SENTINEL } from './credentials.ts'

export function liveCodexGrant(access: string) {
  const generation = access.slice(access.indexOf(LEAK_SENTINEL) + LEAK_SENTINEL.length + 1).replace(/^access-/, '')
  const tokens = { access_token: access, refresh_token: fakeToken('', 'refresh-' + generation),
    id_token: 'h.' + Buffer.from(JSON.stringify({ sub: access })).toString('base64url') + '.' + fakeToken('', 'id-' + generation) }
  const values = Object.values(tokens)
  expect(values.every((value, i) => value.length > 0 && values.every((other, j) => i === j || !other.includes(value)))).toBe(true)
  return { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens }
}
