import { describe, expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { expectRejection, expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'

class FixtureError extends Error {}
const reason = new FixtureError('fixture promise failure')
type ThrowArgs = Parameters<ReturnType<typeof expect>['toThrow']>
const operands: Array<[string, ThrowArgs]> = [
  ['none', []],
  ['string', ['promise failure']],
  ['RegExp', [/promise failure/]],
  ['class', [FixtureError]],
  ['Error instance', [reason]],
]

// This is the shared assertion helper's refusal contract: ordinary consumers
// cannot detect a helper that silently accepts the wrong promise outcome.
// Use node:assert for async refusals so the helper never validates itself.
describe('plain-await promise assertion contract', () => {
  test.each([
    ['expectRejection', expectRejection],
    ['expectRejectionToThrow', expectRejectionToThrow],
  ] as const)('%s refuses a resolved promise', async (_name, check) => {
    await assert.rejects(check(Promise.resolve(undefined)), {
      name: 'Error', message: 'Expected promise to reject, but it resolved',
    })
  })

  test('unexpected rejection keeps the mismatch message and original cause', async () => {
    await assert.rejects(expectResolution(Promise.reject(reason)), error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'Expected promise to resolve, but it rejected')
      assert.equal(error.cause, reason)
      return true
    })
  })

  test.each([
    ['Error', reason], ['object', { fixture: 'reason' }], ['undefined', undefined],
  ] as const)('returns the exact %s rejection', async (_name, value) => {
    expect(await expectRejection(Promise.reject(value))).toBe(value)
  })

  test('returns the original resolution, including undefined', async () => {
    const value = { fixture: 'value' }
    expect(await expectResolution(Promise.resolve(value))).toBe(value)
    expect(await expectResolution(Promise.resolve(undefined))).toBeUndefined()
  })

  test.each(operands)('preserves native toThrow matching with %s', async (_name, args) => {
    expect(() => { throw reason }).toThrow(...args)
    await expectRejectionToThrow(Promise.reject(reason), ...args)
  })

  test.each(operands.filter(([, args]) => args.length > 0))('refuses the same native toThrow mismatch with %s', async (_name, args) => {
    const mismatch = new TypeError('different fixture error')
    assert.throws(() => expect(() => { throw mismatch }).toThrow(...args))
    await assert.rejects(expectRejectionToThrow(Promise.reject(mismatch), ...args))
  })
})
