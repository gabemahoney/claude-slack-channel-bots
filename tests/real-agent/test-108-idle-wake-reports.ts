/** One scheduler accounting report for four isolated fresh launches. */
import { readFileSync } from 'node:fs'
export function combineIdleWakeReports(logs: readonly string[]) {
  if (logs.length !== 4) throw new Error('four idle wake logs required')
  const tokens = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
  const lines: string[] = []
  let duplicates = 0, complete = true
  logs.forEach((log, index) => {
    const rows = log.split('\n'), ds = rows.filter(l => l.startsWith('duplicates:')), ts = rows.filter(l => l.startsWith('tokens:'))
    lines.push(...rows.map(l => /^(duplicates:|tokens:)/.test(l) ? `recorded: idle-leg=${index + 1} ${l}` : l))
    if (ds.length !== 1 || ts.length !== 1 || !/^duplicates:\s*\d+\s*$/.test(ds[0]!)) { complete = false; return }
    try {
      const usage = JSON.parse(ts[0]!.slice('tokens:'.length)), count = Number(ds[0]!.slice('duplicates:'.length))
      if (!Number.isSafeInteger(count) || count < 0 || !usage || Array.isArray(usage)
        || Object.keys(usage).sort().join(',') !== Object.keys(tokens).sort().join(',')
        || Object.values(usage).some(n => !Number.isSafeInteger(n) || Number(n) < 0)) throw new Error('invalid accounting')
      // A failed 2700 wake has no native turn, so zero usage in that leg is
      // real accounting. The full invocation still needs positive usage.
      duplicates += count
      for (const k of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[k] += usage[k]
    } catch { complete = false }
  })
  if (!Number.isSafeInteger(duplicates) || Object.values(tokens).some(n => !Number.isSafeInteger(n))
    || tokens.input + tokens.output === 0) complete = false
  return { lines, duplicates, tokens, complete }
}
if (import.meta.main) {
  const report = combineIdleWakeReports(process.argv.slice(2).map(p => readFileSync(p, 'utf8')))
  console.log(report.lines.join('\n'))
  if (report.complete) {
    console.log(`duplicates: ${report.duplicates}`)
    console.log(`tokens: ${JSON.stringify(report.tokens)}`)
  } else {
    console.error('FAIL: idle wake native accounting incomplete')
    process.exitCode = 1
  }
}
