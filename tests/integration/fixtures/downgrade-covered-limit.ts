/** Pure checks over AD get JSON and production-reader queue snapshots for Test 40. */
type Row = Record<string, unknown>

export function downgradeCoverage(json: string): 'covered' | 'not-covered' {
  const row = JSON.parse(json)
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || typeof row.instance_id !== 'string' || !row.instance_id) throw new Error('unreadable downgrade AD row')
  return row.busy_send === 'covered' ? 'covered' : 'not-covered'
}

export function undeliveredSeqs(rows: readonly Row[]): number[] {
  return rows.filter(r => r.kind === 'accepted' && !('compact' in r)).flatMap(item => {
    if (!Number.isSafeInteger(item.seq)) throw new Error('invalid downgrade acceptance')
    const parts = rows.find(r => r.seq === item.seq && r.kind === 'fixed')?.parts
    return !Array.isArray(parts) || !parts.length || parts.some((_, i) =>
      !rows.some(r => r.seq === item.seq && r.kind === 'delivered' && r.part === i + 1)) ? [item.seq as number] : []
  })
}

/** No new delivery anywhere; every initially pending item retains acceptance and a refused attempt. */
export function coveredDowngradeLimit(before: readonly Row[], after: readonly Row[]): boolean {
  const pending = undeliveredSeqs(before)
  if (!pending.length) throw new Error('covered downgrade needs undelivered items')
  const prior = new Set(before.map(r => JSON.stringify(r)))
  const deliveries = new Set(before.filter(r => r.kind === 'delivered').map(r => JSON.stringify(r)))
  if (after.some(r => r.kind === 'delivered' && !deliveries.has(JSON.stringify(r)))) return false
  return pending.every(seq => after.some(r => r.kind === 'accepted' && r.seq === seq && !('compact' in r))
    && !after.some(r => r.kind === 'delivered' && r.seq === seq)
    && after.some((sent, i) => sent.kind === 'sent' && sent.seq === seq && Number.isSafeInteger(sent.attempt)
      && !prior.has(JSON.stringify(sent))
      && after.slice(i + 1).some(r => r.kind === 'refused' && r.seq === seq && r.attempt === sent.attempt
        && !prior.has(JSON.stringify(r)))))
}
