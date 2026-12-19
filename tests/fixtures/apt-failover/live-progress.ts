// Inert acquisition samples for the real apt helper. Only its children see
// this clock. The helper still owns its watcher, signals and GNU timeout.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface LiveSample {
  elapsed: number
  bytes: number
  status?: string
  complete?: boolean
}

export async function liveActivity(dir: string, root: string, phase: string, pid: number,
  samples: LiveSample[], statusFd: boolean) {
  const clock = join(dir, 'phase-clock')
  const start = Number(readFileSync(clock, 'utf8'))
  const ready = join(dir, 'live-ready.json')
  const hostStat = readFileSync('/proc/self/stat', 'utf8')
  const hostPid = Number(hostStat.split(' ')[0])
  const identity = hostStat.split(') ').at(-1)!.split(' ')[19]
  const growth = join(root, phase === 'install' ? 'var/cache/apt/archives/partial/live-growth'
    : 'var/lib/apt/lists/partial/live-growth')
  mkdirSync(dirname(growth), { recursive: true })
  // Stable target identities include both Ubuntu's mirror+file URI and a
  // third-party source. Native apt validates these bytes in scheduler probes.
  for (const name of ['mirror+file_index', 'deb.nodesource.com_index', 'partial/mirror+file_index']) {
    const target = join(root, 'var/lib/apt/lists', name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, 'retained ' + name)
  }
  if (phase === 'install') {
    writeFileSync(join(root, 'var/cache/apt/archives/saved.deb'), 'completed download')
    writeFileSync(join(root, 'var/cache/apt/archives/partial/saved.deb'), 'partial download')
  }
  writeFileSync(ready, JSON.stringify({ pid, hostPid, identity }))
  for (let index = 0; index < samples.length; index++) {
    const request = join(dir, 'live-request-' + pid + '-' + index)
    while (!existsSync(request)) await Bun.sleep(1)
    const sample = samples[index]!
    writeFileSync(growth, Buffer.alloc(sample.bytes, 'x'))
    if (statusFd && sample.status) writeFileSync(3, sample.status)
    if (phase === 'setup' && sample.status) {
      // curl's output is a script consumed by bash. Its nested apt stand-in
      // prints an almost-finished acquisition, not a whole-pipeline forecast.
      process.stdout.write("printf '%s\\n' 'dlstatus:1:79.9999:Retrieving file 1 of 1'\n")
    }
    // This write finishes before the ack releases the helper's traversal.
    writeFileSync(clock, (start + sample.elapsed).toFixed(2) + '\n')
    appendFileSync(join(dir, 'live-trace.jsonl'), JSON.stringify({ pid, phase, ...sample }) + '\n')
    if (sample.complete) rmSync(ready, { force: true })
    writeFileSync(request + '.ack', 'ack')
    if (sample.complete) return
  }
  // The helper must stop the still-running acquisition if samples run out.
  await new Promise(() => {})
}

if (import.meta.main) {
  const dir = process.env.APT_TEST_DIR!
  const ready = join(dir, 'live-ready.json')
  if (existsSync(ready)) {
    const { pid, hostPid, identity } = JSON.parse(readFileSync(ready, 'utf8'))
    let live = false
    try {
      const fields = readFileSync('/proc/' + hostPid + '/stat', 'utf8').split(') ').at(-1)!.split(' ')
      live = fields[19] === identity && fields[0] !== 'Z'
    } catch { /* Previous phase was stopped. */ }
    if (live) {
      const trace = join(dir, 'live-trace.jsonl')
      const index = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n')
        .filter(line => JSON.parse(line).pid === pid).length : 0
      const request = join(dir, 'live-request-' + pid + '-' + index)
      writeFileSync(request, 'sample')
      const until = performance.now() + 1500
      while (!existsSync(request + '.ack')) {
        if (performance.now() > until) throw new Error('live acquisition did not acknowledge sample')
        await Bun.sleep(1)
      }
    } else rmSync(ready, { force: true })
  }
}
