/**
 * Failure context for the release-acceptance stage assertions.
 *
 * A stage child (generate-bindings.py, bootstrap.py) prints one JSON document: its result, or
 * `{status: 'REFUSED', code}`. An assertion that projects only some of its fields (exit code, status,
 * missing, gates) shows a refusal as `3, "REFUSED", undefined, undefined`, which hides the code that
 * names the cause. `withStageDoc(run, check)` runs the assertion unchanged. When it throws an Error, the
 * same error object is rethrown with one line appended to its message: `STAGE_DOC_LABEL` and the run
 * document's diagnostic keys (`STAGE_DOC_KEYS`) as JSON, cut to at most `STAGE_DOC_BYTES` UTF-8 bytes.
 * Bun's own matcher text (the received/expected diff) stays first and unchanged. A document that is
 * `null`, an array or a primitive is shown as `null`; any other object supplies whichever diagnostic keys
 * it has. Anything thrown that is not an Error passes through untouched.
 *
 * Pure: no I/O, no process state, nothing retained between calls.
 */

/** The diagnostic keys of a stage document, the same ones test2-bootstrap's setupOk prints. */
export const STAGE_DOC_KEYS: readonly string[] = Object.freeze(['status', 'code', 'missing', 'gates', 'native_wrapper_state'])

/** The most UTF-8 bytes of document JSON one failure line carries. */
export const STAGE_DOC_BYTES = 1024

/** What starts the appended line, after a newline. */
export const STAGE_DOC_LABEL = 'stage doc: '

/** The longest prefix of `raw` that fits in `max` UTF-8 bytes without splitting a character. */
export function utf8Head(raw: string, max: number): string {
  const bytes = Buffer.from(raw, 'utf8')
  if (bytes.length <= max) return raw
  let end = max
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8')
}

/** The bounded JSON of `doc`'s diagnostic keys, or `null` when `doc` is `null`, an array or a primitive. */
export function stageDocContext(doc: unknown): string {
  let projected: Record<string, unknown> | null = null
  if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
    const fields = doc as Record<string, unknown>
    projected = Object.fromEntries(STAGE_DOC_KEYS.filter(key => key in fields).map(key => [key, fields[key]]))
  }
  return utf8Head(JSON.stringify(projected), STAGE_DOC_BYTES)
}

/** `check()`'s result; a failing check's Error is rethrown with the run document's context appended. */
export function withStageDoc<T>(run: { readonly doc: unknown }, check: () => T): T {
  try {
    return check()
  } catch (error: unknown) {
    if (error instanceof Error) error.message = `${error.message}\n${STAGE_DOC_LABEL}${stageDocContext(run.doc)}`
    throw error
  }
}
