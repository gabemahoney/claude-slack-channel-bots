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
