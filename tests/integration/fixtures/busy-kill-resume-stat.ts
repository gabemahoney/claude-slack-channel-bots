/** Test-73 metadata-only observer. Never opens a wake file or reads a process. */
import { appendFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

if (!existsSync('/etc/cscb-ci-image')) { console.error('busy-kill-resume-stat requires the CI image'); process.exit(2) }

const [launchRoot, output, stop, ready] = process.argv.slice(2)
if (!launchRoot || !output || !stop || !ready) throw new Error('invalid stat observer arguments')
const known = new Map<string, string>()
function paths(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
      ? paths(join(directory, entry.name)) : entry.isFile() && entry.name === 'busy-send-wake' ? [join(directory, entry.name)] : [])
  } catch (error: any) { if (error.code === 'ENOENT') return []; throw error }
}
writeFileSync(output, '')
const deadline = performance.now() + 100_000
let next = performance.now(), reportedReady = false
while (!existsSync(stop) && performance.now() < deadline) {
  for (const path of paths(launchRoot)) {
    let stamp
    try { stamp = statSync(path, { bigint: true }) } catch (error: any) { if (error.code === 'ENOENT') continue; throw error }
    const value = `${stamp.ino}:${stamp.mtimeNs}`
    if (known.get(path) === value) continue
    const event = known.has(path) ? 'mtime-change' : 'created'
    known.set(path, value)
    appendFileSync(output, JSON.stringify({ event, at_ms: Date.now(), path,
      inode: String(stamp.ino), mtime_ns: String(stamp.mtimeNs), size: String(stamp.size) }) + '\n')
  }
  if (!reportedReady) { writeFileSync(ready, ''); reportedReady = true }
  next += 10
  await Bun.sleep(Math.max(0, next - performance.now()))
}
appendFileSync(output, JSON.stringify({ event: 'stat-stopped', at_ms: Date.now(), requested: existsSync(stop) }) + '\n')
