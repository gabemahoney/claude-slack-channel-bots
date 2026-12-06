/** Passive shim completion observation. Never calls AD or changes a worker. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { completeShimLog, shimCommand, shimWords } from './transcript-receipts.ts'

export function reconnectHolders(log: string, ends: string, server: string, from: number) {
  if (!/^[1-9][0-9]*$/.test(server) || !Number.isSafeInteger(from) || from < 0) throw new Error('invalid completion boundary')
  if (log !== completeShimLog(log)) throw new Error('incomplete call append')
  const calls = new Map<number, { pid: string; ppid: string; start: string; verb: string; line: number }>()
  let offset = 0, line = 0
  for (const row of log.split('\n').slice(0, -1)) {
    offset += Buffer.byteLength(row + '\n'); line++
    const f = row.split('\t')
    if (f[0] !== 'call') continue
    if (f.length !== 6 || !/^[0-9]+[.][0-9]{6}$/.test(f[1]!) || !/^[1-9][0-9]*$/.test(f[2]!) || !/^[1-9][0-9]*$/.test(f[3]!)) throw new Error('invalid shim call')
    const verb = shimCommand(shimWords(f[5]!)).verb
    if (!verb) throw new Error('missing shim verb')
    calls.set(offset, { pid: f[2]!, ppid: f[3]!, start: f[1]!, verb, line })
  }
  const completed = new Set<number>(), seen = new Set<number>()
  let valid = true
  for (const row of completeShimLog(ends).split('\n').filter(Boolean)) {
    const f = row.split('\t')
    if (f.length !== 6 || f[0] !== 'end-v1' || !/^[0-9]+[.][0-9]{6}$/.test(f[1]!)
      || !/^[1-9][0-9]*$/.test(f[2]!) || !/^[1-9][0-9]*$/.test(f[3]!) || !/^[1-9][0-9]*$/.test(f[4]!)
      || !/^[0-9]+[.][0-9]{6}$/.test(f[5]!)) { valid = false; break }
    const bound = Number(f[2]), call = calls.get(bound)
    if (!call || call.pid !== f[3] || call.ppid !== f[4] || call.start !== f[5] || Number(f[1]) < Number(call.start)) continue
    if (seen.has(bound)) completed.delete(bound)
    else completed.add(bound)
    seen.add(bound)
  }
  // A malformed complete sidecar cannot prove any call has finished.
  if (!valid) completed.clear()
  return [...calls].filter(([bound, call]) => call.line > from && call.ppid === server && !completed.has(bound))
    .map(([byte_end, call]) => ({ byte_end, ...call }))
}

if (import.meta.main) {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('completion observation requires the CI image')
  const [log, server, from, output] = process.argv.slice(2)
  try {
    const holders = reconnectHolders(readFileSync(log!, 'utf8'), existsSync(log! + '.ends') ? readFileSync(log! + '.ends', 'utf8') : '', server!, Number(from))
    writeFileSync(output!, JSON.stringify({ server_pid: server, holders }, null, 2) + '\n')
    process.exitCode = holders.length ? 1 : 0
  } catch {
    writeFileSync(output!, JSON.stringify({ server_pid: server, snapshot_error: 'incomplete or invalid shim snapshot' }) + '\n')
    process.exitCode = 1
  }
}
