import { expect } from 'bun:test'

/** Await outside Bun's synchronous promise matcher and keep the exact reason. */
export async function expectRejection(promise: PromiseLike<unknown>): Promise<unknown> {
  try { await promise } catch (error) { return error }
  throw new Error('Expected promise to reject, but it resolved')
}

/** Give unexpected rejections context without discarding the original error. */
export async function expectResolution<T>(promise: PromiseLike<T>): Promise<T> {
  try { return await promise } catch (error) {
    throw new Error('Expected promise to resolve, but it rejected', { cause: error })
  }
}

/** Keep Bun's native error matching, including constructors and regexp operands. */
export async function expectRejectionToThrow(
  promise: PromiseLike<unknown>,
  ...expected: Parameters<ReturnType<typeof expect>['toThrow']>
): Promise<void> {
  const error = await expectRejection(promise)
  expect(() => { throw error }).toThrow(...expected)
}
