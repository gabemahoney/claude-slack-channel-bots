/** One scheduler accounting record for every required contained leg. */
import { readFileSync } from 'node:fs'
import { combineBusyTimingReports } from './busy-timing-reports.ts'

export function combineBurstReports(mode: string, logs: readonly string[]) {
  const labels = mode === 'burst' ? ['next_step-fresh', 'next_step-resume', 'after_turn-fresh', 'after_turn-resume']
    : mode === 'switch' ? ['multi-held', 'legacy'] : []
  if (!labels.length || logs.length !== labels.length) throw new Error('missing contained burst leg')
  const tokens = { input: 0, output: 0, cache_read: 0, cache_creation: 0 }
  let duplicates = 0
  const lines: string[] = []
  // The existing strict two-leg parser also checks positive usage, exact
  // fields and one report per leg. Pairing keeps that accounting contract.
  for (let i = 0; i < logs.length; i += 2) {
    const result = combineBusyTimingReports([
      { timing: 'next_step', log: logs[i]! }, { timing: 'after_turn', log: logs[i + 1]! },
    ])
    duplicates += result.duplicates
    for (const k of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[k] += result.tokens[k]
    lines.push(...result.lines.map(line => line.replace('timing=next_step', 'leg=' + labels[i])
      .replace('timing=after_turn', 'leg=' + labels[i + 1])))
  }
  if (!Number.isSafeInteger(duplicates) || Object.values(tokens).some(n => !Number.isSafeInteger(n))) throw new Error('burst usage overflow')
  return { lines, duplicates, tokens }
}
if (import.meta.main) {
  const [mode, ...paths] = process.argv.slice(2)
  const report = combineBurstReports(mode!, paths.map(path => readFileSync(path, 'utf8')))
  console.log(report.lines.join('\n'))
  console.log('duplicates: ' + report.duplicates)
  console.log('tokens: ' + JSON.stringify(report.tokens))
}
