/** Expected rejected line numbers in test-40's complete pre-tidy journal. */
export function expectedSetAsideLines(journal: string): number[] {
  if (journal && !journal.endsWith('\n')) throw new Error('incomplete pre-tidy queue journal')
  const rows: Record<string, unknown>[] = journal.split('\n').slice(0, -1).map(line => JSON.parse(line))
  return rows.flatMap((row, index) => {
    const kind = row.kind
    if (typeof kind !== 'string') return []
    if (['released', 'hold-withdrawn', 'parked'].includes(kind)) return [index + 1]
    if (kind !== 'submitted') return [] // Other rejected kinds must still fail the exact comparison.
    // Match queue replay: the first fixed record defines one-based parts for
    // this seq. Delivered records have no attempt; every fixed part needs one.
    const fixed = rows.find(r => r.seq === row.seq && r.kind === 'fixed')
    const parts = fixed?.parts
    if (!Number.isInteger(row.seq) || !Array.isArray(parts) || !parts.length
      || !parts.every(part => typeof part === 'string' && part !== '')
      || !parts.every((_, i) => rows.some(r => r.kind === 'delivered' && r.seq === row.seq && r.part === i + 1))) {
      throw new Error('earlier release would set aside a covered submission of an undelivered item')
    }
    return [index + 1]
  })
}

/** Expected rejected lines after the tidying restart. */
export function expectedPostTidySetAsideLines(journal: string, boundary: string, checkpoint: string): number[] {
  if (!boundary.endsWith('\n') || !checkpoint.endsWith('\n')) throw new Error('incomplete tidy evidence')
  const before = boundary.slice(0, -1).split('\n').map(line => JSON.parse(line))
  if (!before.length || before.some(row => !Number.isSafeInteger(row.seq) || row.seq < 0)) throw new Error('invalid tidy boundary')
  // Validate the retained checkpoint, but never use its polling time as a delivery boundary.
  checkpoint.slice(0, -1).split('\n').map(line => JSON.parse(line))
  const rows = journal.split('\n').slice(0, -1).map(line => JSON.parse(line))
  return expectedSetAsideLines(journal).filter(line => {
    const row = rows[line - 1]
    if (row.kind !== 'submitted') return false
    // A completed item must lose its submitted rows in the tidy. An open
    // item may keep or append them, even if a polled checkpoint sees them.
    const fixed = before.find(prior => prior.kind === 'fixed' && prior.seq === row.seq)
    const parts = fixed?.parts
    const complete = before.some(prior => prior.kind === 'accepted' && prior.compact === 'key' && prior.seq === row.seq)
      || (Array.isArray(parts) && parts.length > 0 && parts.every(part => typeof part === 'string' && part !== '')
        && parts.every((_, index) => before.some(prior => prior.kind === 'delivered' && prior.seq === row.seq && prior.part === index + 1)))
    return !complete
  })
}
