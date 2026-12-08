/** Both isolated timing legs must supply their own complete native accounting.
 * The scheduler consumes exactly one combined report per selected script.
 */
import { readFileSync } from 'node:fs'
export function combineBusyTimingReports(legs: readonly { timing: string; log: string }[]) {
  if (legs.length !== 2 || legs[0]?.timing !== 'next_step' || legs[1]?.timing !== 'after_turn') throw Error('missing busy timing leg')
  const tokens = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
  let duplicates = 0
  const lines: string[] = []
  for (const leg of legs) {
    const rows = leg.log.split('\n'), ds = rows.filter(l => l.startsWith('duplicates:')), ts = rows.filter(l => l.startsWith('tokens:'))
    if (ds.length !== 1 || ts.length !== 1 || !/^duplicates:\s*\d+\s*$/.test(ds[0]!)) throw Error('busy timing leg accounting missing or duplicated')
    const count = Number(ds[0]!.slice('duplicates:'.length))
    const usage = JSON.parse(ts[0]!.slice('tokens:'.length))
    if (!Number.isSafeInteger(count) || count < 0 || !usage || typeof usage !== 'object' || Array.isArray(usage)
      || Object.keys(usage).sort().join(',') !== Object.keys(tokens).sort().join(',')
      || Object.values(usage).some(n => !Number.isSafeInteger(n) || Number(n) < 0) || usage.input + usage.output <= 0) throw Error('busy timing leg accounting invalid')
    duplicates += count
    for (const key of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[key] += usage[key]
    lines.push(...rows.map(line => /^(duplicates:|tokens:)/.test(line) ? `recorded: timing=${leg.timing} ${line}` : line))
  }
  if (!Number.isSafeInteger(duplicates) || Object.values(tokens).some(n => !Number.isSafeInteger(n))) throw Error('busy timing accounting overflow')
  return { lines, duplicates, tokens }
}
if (import.meta.main) {
  const paths = process.argv.slice(2)
  if (paths.length !== 2) throw Error('two busy timing logs required')
  const report = combineBusyTimingReports(paths.map((path, i) => ({ timing: ['next_step', 'after_turn'][i]!, log: readFileSync(path, 'utf8') })))
  console.log(report.lines.join('\n'))
  console.log(`duplicates: ${report.duplicates}`)
  console.log(`tokens: ${JSON.stringify(report.tokens)}`)
}
