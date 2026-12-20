import { expect } from 'bun:test'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken } from './credentials.ts'
import { expectRejection } from './promise-assertions.ts'

/** Check the original refusal, including hidden properties and cause, before matching its public reason. */
export async function expectCredentialSafeRefusal(operation: PromiseLike<unknown> | (() => unknown),
    reason: string | { code: string } = 'scratch Codex auth/config lifecycle contract failed') {
  const error = await expectRejection(typeof operation === 'function' ? Promise.resolve().then(operation) : operation)
  assertNoLeak(error)
  expect(error).toBeInstanceOf(Error)
  if (typeof reason === 'string') expect((error as Error).message).toBe(reason)
  else expect((error as NodeJS.ErrnoException).code).toBe(reason.code)
}

/** Each field and generation must be detectable independently, including an ID on its own. */
export function syntheticGrants(...generations: string[]) {
  const grants = Object.fromEntries(generations.map(generation => {
    const access_token = fakeToken(BOT_TOKEN_PREFIX, `access-${generation}z`)
    return [generation, { tokens: { access_token,
      refresh_token: fakeToken(BOT_TOKEN_PREFIX, `refresh-${generation}z`),
      id_token: 'h.' + Buffer.from(JSON.stringify({ sub: access_token })).toString('base64url') + '.' + fakeToken('', `id-${generation}z`),
    } }]
  }))
  for (const grant of Object.values(grants)) expect(() => assertNoLeak(grant.tokens.id_token)).toThrow()
  const values = Object.values(grants).flatMap(grant => Object.values(grant.tokens))
  expect(values.every((value, i) => values.every((other, j) => i === j || !other.includes(value)))).toBe(true)
  return grants
}
