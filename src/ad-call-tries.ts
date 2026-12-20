/** Bounded call tries shared by CLI policy and opted-in server row reads. */

export const AD_CALL_TRIES = 3
export const AD_CALL_TRY_SPACING_MS = 2_000

/** Return the standing answer; the caller supplies its own retry policy and clock. */
export async function callWithAdTries<A>(
  call: () => Promise<A>,
  retry: (answer: A) => boolean,
  sleep: (ms: number) => Promise<void>,
  waitBeforeRetry: (answer: A) => boolean = () => true,
  initial?: { readonly answer: A },
): Promise<A> {
  let answer = initial === undefined ? await call() : initial.answer
  for (let tries = 1; retry(answer) && tries < AD_CALL_TRIES; tries++) {
    if (waitBeforeRetry(answer)) await sleep(AD_CALL_TRY_SPACING_MS)
    answer = await call()
  }
  return answer
}
