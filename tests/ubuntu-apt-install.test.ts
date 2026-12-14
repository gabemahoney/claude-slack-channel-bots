import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const helper = resolve(import.meta.dir, '../docker/ubuntu-apt-install.sh')
const mirrors = ['http://first.invalid:8080/ubuntu', 'https://second.invalid/ubuntu', 'http://third.invalid/ubuntu']
const bounds = {
  CSCB_APT_UPDATE_SECONDS: '17', CSCB_APT_INSTALL_SECONDS: '29',
  CSCB_APT_SETUP_SECONDS: '37', CSCB_APT_HTTP_SECONDS: '7',
}
interface Plan {
  update?: number[]
  install?: number[]
  configure?: number[]
  curl?: number[]
  setupExit?: number[]
  setupTimeout?: number[]
  interruptNodejs?: boolean
}
interface Call {
  kind: 'timeout' | 'apt-get' | 'curl' | 'dpkg'
  phase: string
  argv: string[]
  sources: Record<string, string>
  mirrorList: string
  config: Record<string, string>
  lists: Record<string, string>
  interrupted: boolean
}

// Only the command boundaries are fake. Bash executes the canonical helper's
// loop, filesystem operations and pipefail pipeline unchanged. No stub fetches
// anything or runs apt. Snapshots precede each command's simulated side effects.
const dispatcher = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.env.APT_TEST_DIR
const root = process.env.CSCB_APT_ROOT
const [kind, ...argv] = process.argv.slice(2)
const plan = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'))
const log = join(dir, 'calls.jsonl')
const previous = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
function files(base, prefix = '') {
  if (!existsSync(base)) return {}
  return Object.fromEntries(readdirSync(base, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name
    return entry.isDirectory() ? Object.entries(files(join(base, entry.name), name + '/'))
      : [[name, readFileSync(join(base, entry.name), 'utf8')]]
  }))
}
const phase = kind === 'apt-get' ? (argv.includes('setup-prerequisite') ? 'prerequisite' : argv.includes('update') ? 'update' : 'install')
  : kind === 'dpkg' ? 'configure' : kind === 'curl' || argv[3] === 'bash' ? 'setup' : 'timeout'
const sources = files(join(root, 'etc/apt/sources.list.d'))
if (existsSync(join(root, 'etc/apt/sources.list'))) sources['sources.list'] = readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')
const mirrorPath = join(root, 'etc/apt/mirrors/ubuntu.list')
const mirrorList = existsSync(mirrorPath) ? readFileSync(mirrorPath, 'utf8') : ''
const interruptedPath = join(dir, 'dpkg-interrupted')
const interrupted = existsSync(interruptedPath)
appendFileSync(log, JSON.stringify({ kind, phase, argv, sources, mirrorList,
  interrupted, config: files(join(root, 'etc/apt/apt.conf.d')), lists: files(join(root, 'var/lib/apt/lists')) }) + '\n')
const index = previous.filter(call => call.kind === kind && call.phase === phase).length
if (kind === 'timeout') process.exit(phase === 'setup' ? plan.setupTimeout?.[index] ?? 0 : 0)
if (kind === 'dpkg') {
  const code = plan.configure?.[index] ?? 0
  if (code === 0) rmSync(interruptedPath, { force: true })
  process.exit(code)
}
if (phase === 'prerequisite') process.exit(interrupted ? 100 : 0)
if (kind === 'curl') {
  if (plan.curl?.[index]) process.exit(plan.curl[index])
  // The inert downloaded script leaves a third-party repository, as NodeSource
  // does. It runs in the real receiving bash, inside the helper's timeout call.
  const prerequisite = plan.interruptNodejs ? 'apt-get install -y setup-prerequisite || exit $?\n' : ''
  process.stdout.write(prerequisite + 'printf "%s\\n" "deb https://deb.nodesource.com/node_20.x nodistro main" > "$CSCB_APT_ROOT/etc/apt/sources.list.d/nodesource.list"\nmkdir -p "$CSCB_APT_ROOT/var/lib/apt/lists/partial"\nprintf setup-index > "$CSCB_APT_ROOT/var/lib/apt/lists/partial/setup-stale"\nexit ' + (plan.setupExit?.[index] ?? 0) + '\n')
} else {
  mkdirSync(join(root, 'var/lib/apt/lists/partial'), { recursive: true })
  writeFileSync(join(root, 'var/lib/apt/lists/partial', 'stale-' + previous.length), 'from this apt attempt')
  if (plan.interruptNodejs && phase === 'install' && argv.includes('nodejs') && !existsSync(join(dir, 'interrupted-once'))) {
    writeFileSync(interruptedPath, 'dpkg was interrupted by the first nodejs installation')
    writeFileSync(join(dir, 'interrupted-once'), 'first install returned 137')
    process.exit(137)
  }
  process.exit(plan[phase]?.[index] ?? 0)
}
`

describe('bounded Ubuntu apt helper with inert command boundaries', () => {
  let scratch: string, root: string, bin: string

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'ubuntu-apt-test-'))
    root = join(scratch, 'root'); bin = join(scratch, 'bin')
    for (const path of ['etc/apt/sources.list.d', 'etc/apt/apt.conf.d', 'var/lib/apt/lists/partial']) {
      mkdirSync(join(root, path), { recursive: true })
    }
    mkdirSync(bin)
    mkdirSync(join(scratch, 'home'))
    writeFileSync(join(root, 'etc/os-release'), 'ID=ubuntu\nVERSION_CODENAME=jammy\n')
    writeFileSync(join(root, 'etc/apt/sources.list'), 'deb http://stock.invalid/ubuntu jammy main\n')
    writeFileSync(join(root, 'var/lib/apt/lists/old-index'), 'old mirror metadata')
    writeFileSync(join(root, 'var/lib/apt/lists/partial/old-partial'), 'incomplete metadata')
    writeFileSync(join(scratch, 'dispatch.mjs'), dispatcher)
    // PATH has only these explicit file utilities and our inert network/apt/
    // timeout/dpkg commands. No real package manager, network or daemon tools.
    for (const tool of ['bash', 'sh', 'cat', 'mkdir', 'rm', 'find', 'sed', 'grep', 'date', 'awk', 'tr', 'head', 'cut', 'mv', 'cp', 'touch', 'basename', 'dirname']) {
      const executable = Bun.which(tool)
      if (!executable) throw new Error(`missing fixture file utility: ${tool}`)
      symlinkSync(executable, join(bin, tool))
    }
    for (const kind of ['apt-get', 'curl', 'timeout', 'dpkg']) {
      const invoke = `"${process.execPath}" "$APT_TEST_DIR/dispatch.mjs" ${kind} "$@"`
      writeFileSync(join(bin, kind), `#!${join(bin, 'bash')}\n${kind === 'timeout'
        ? `if ${invoke}; then\n  shift 3\n  exec "$@"\nelse\n  exit $?\nfi`
        : `exec ${invoke}`}\n`, { mode: 0o700 })
    }
  })

  afterEach(() => rmSync(scratch, { recursive: true, force: true }))

  function calls(): Call[] {
    const log = join(scratch, 'calls.jsonl')
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  }

  function run(plan: Plan = {}, options: { args?: string[]; env?: Record<string, string>; defaults?: boolean } = {}) {
    expect(existsSync(helper), `missing bounded apt helper: ${helper}`).toBe(true)
    writeFileSync(join(scratch, 'plan.json'), JSON.stringify(plan))
    const child = Bun.spawnSync([join(bin, 'bash'), helper, ...(options.args ?? ['install', 'python3'])], {
      cwd: scratch, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 4_000,
      env: hostSafeChildEnv(join(scratch, 'home'), { tools: [], pathDirs: [bin], extras: {
        SLACK_STATE_DIR: join(scratch, 'home/state'), APT_TEST_DIR: scratch, CSCB_APT_ROOT: root,
        ...(options.defaults ? {} : { CSCB_APT_MIRRORS: mirrors.join(' '), ...bounds }),
        ...options.env,
      } }),
    })
    expect(child.signalCode ?? null).toBeNull()
    return { code: child.exitCode, output: child.stdout.toString() + child.stderr.toString() }
  }

  function mirrorOrder(call: Call) {
    return call.mirrorList.trimEnd().split('\n').map(line => line.split('\t')[0]!)
  }

  function expectSources(call: Call, first: string, codename = 'jammy', configured = mirrors) {
    const start = configured.indexOf(first)
    expect(start).toBeGreaterThanOrEqual(0)
    const ordered = [...configured.slice(start), ...configured.slice(0, start)]
    expect(call.mirrorList).toBe(ordered.map((mirror, index) => `${mirror}\tpriority:${index + 1}\n`).join(''))
    expect(call.sources['sources.list']).toBe(['', '-updates', '-security'].map(suffix =>
      `deb mirror+file:${root}/etc/apt/mirrors/ubuntu.list ${codename}${suffix} main restricted universe multiverse\n`).join(''))
    expect(Object.values(call.sources).join('\n').includes('stock.invalid')).toBe(false)
  }

  // The optional downloaded-setup prerequisite is asserted separately below.
  function aptCalls() { return calls().filter(call => call.kind === 'apt-get' && call.phase !== 'prerequisite') }

  function persistedSources() {
    const sources: Record<string, string> = {}
    for (const name of readdirSync(join(root, 'etc/apt/sources.list.d'))) sources[name] = readFileSync(join(root, 'etc/apt/sources.list.d', name), 'utf8')
    if (existsSync(join(root, 'etc/apt/sources.list'))) sources['sources.list'] = readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')
    return { ...aptCalls().at(-1)!, sources, mirrorList: readFileSync(join(root, 'etc/apt/mirrors/ubuntu.list'), 'utf8') }
  }

  function expectSequence(expected: [number, string][]) {
    const apt = aptCalls()
    expect(apt.map(call => [mirrors.indexOf(mirrorOrder(call)[0]!) + 1, call.phase])).toEqual(expected)
    for (const call of apt) {
      expectSources(call, mirrorOrder(call)[0]!)
      if (call.phase === 'update') {
        expect(call.argv).toEqual(['--error-on=any', 'update'])
        expect(call.lists).toEqual({})
      }
    }
    return apt
  }

  function expectAttempts(output: string, count: number, configured = mirrors) {
    const attempts = output.split('\n').filter(line => line.startsWith('CSCB-APT ') && /\border=/.test(line))
    expect(attempts).toHaveLength(count)
    attempts.forEach((line, index) => {
      expect(line).toMatch(new RegExp(`\\battempt=${index + 1}\\b`))
      expect(line).toContain(`mirror=${configured[index]}`)
      expect(line).toContain(`order=${[...configured.slice(index), ...configured.slice(0, index)].join(',')}`)
    })
  }

  function expectTimeouts(configured = true) {
    const all = calls()
    const timeouts = all.filter(call => call.kind === 'timeout')
    expect(timeouts.length).toBeGreaterThan(0)
    for (const call of timeouts) {
      expect(call.argv.slice(0, 2)).toEqual(['-k', '5s'])
      expect(call.argv[2]).toMatch(/^[1-9]\d*s?$/)
      const seconds = call.argv[2]!.replace(/s$/, '')
      if (call.argv[3] === 'apt-get') {
        expect(call.argv.slice(3)).toEqual(['apt-get', '--error-on=any', 'update'])
        if (configured) expect(seconds).toBe(bounds.CSCB_APT_UPDATE_SECONDS)
      } else if (call.argv[3] === 'sh') {
        expect(call.argv.slice(3, 7)).toEqual(['sh', '-ec', 'trap "" TERM; dpkg --configure -a; apt-get install -y "$@"', 'sh'])
        expect(call.argv.length).toBeGreaterThanOrEqual(8)
        if (configured) expect(seconds).toBe(bounds.CSCB_APT_INSTALL_SECONDS)
      } else {
        expect(call.argv.slice(3, 7)).toEqual(['bash', '-o', 'pipefail', '-ec'])
        expect(call.argv).toHaveLength(8)
        expect(call.argv[7]).toMatch(/^trap "" TERM; dpkg --configure -a; curl\s+-fsSL\s+https:\/\/deb\.nodesource\.com\/setup_20\.x\s*\|\s*bash\s+-$/)
        if (configured) expect(seconds).toBe(bounds.CSCB_APT_SETUP_SECONDS)
      }
    }
    // A direct unbounded apt/curl call cannot hide beside a bounded call.
    for (let i = 0; i < all.length; i++) {
      const call = all[i]!
      if (call.kind === 'apt-get') {
        if (call.phase === 'prerequisite') {
          expect(all[i - 1]?.kind).toBe('curl')
          expect(all.slice(0, i).filter(entry => entry.kind === 'timeout').at(-1)?.argv[3]).toBe('bash')
        } else if (call.phase === 'update') {
          expect(all[i - 1]?.kind).toBe('timeout')
          expect(all[i - 1]!.argv.slice(3)).toEqual(['apt-get', ...call.argv])
        } else {
          expect(all[i - 1]?.kind).toBe('dpkg')
          expect(all[i - 2]?.kind).toBe('timeout')
          expect(all[i - 2]!.argv.slice(7)).toEqual(call.argv.slice(2))
        }
      } else if (call.kind === 'dpkg') {
        expect(call.argv).toEqual(['--configure', '-a'])
        expect(all[i - 1]?.kind).toBe('timeout')
        expect(['sh', 'bash']).toContain(all[i - 1]?.argv[3])
      } else if (call.kind === 'curl') {
        expect(all[i - 1]?.kind).toBe('dpkg')
        expect(all[i - 2]?.kind).toBe('timeout')
        expect(all[i - 2]?.argv[3]).toBe('bash')
      }
    }
  }

  test('404/update 100, wall timeout 124, then third mirror wins exactly once', () => {
    const result = run({ update: [100, 124, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [2, 'update'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expectTimeouts()
    const wins = result.output.split('\n').filter(line => line.startsWith('CSCB-APT ') && /\bresult=success\b/.test(line))
    expect(wins).toHaveLength(1)
    expect(wins[0]).toContain(`mirror=${mirrors[2]}`)
    expectSources(persistedSources(), mirrors[2]!)
  })

  test('install 100 and 124 refresh sources and clear failed-attempt lists before retry; argv survives', () => {
    const packages = ['--no-install-recommends', 'python3', 'libexample=1.2.3', 'package:amd64']
    const result = run({ install: [100, 124, 0] }, { args: ['install', ...packages] })
    expect(result.code, result.output).toBe(0)
    const apt = expectSequence([[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expect(calls().filter(call => call.kind === 'dpkg')).toHaveLength(3)
    for (const call of apt.filter(call => call.phase === 'install')) expect(call.argv).toEqual(['install', '-y', ...packages])
    expectTimeouts()
  })

  test('first mirror success stops immediately and leaves its sources/config in place', () => {
    const result = run()
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [1, 'install']])
    expectAttempts(result.output, 1)
    expectTimeouts()
    const last = aptCalls().at(-1)!
    const config = Object.values(last.config).join('\n')
    expect(config).toMatch(/Acquire::Retries\s+"0"\s*;/)
    expect(config).toMatch(/Acquire::http::Timeout\s+"7"\s*;/)
    expect(config).toMatch(/Acquire::https::Timeout\s+"7"\s*;/)
    expect(config).toMatch(/Dpkg::Use-Pty\s+"0"\s*;/)
    expectSources(persistedSources(), mirrors[0]!)
  })

  test.each(['update', 'install'] as const)('all three %s attempts fail before exit 1', phase => {
    const result = run({ [phase]: [100, 124, 137] })
    expect(result.code, result.output).toBe(1)
    expectSequence(phase === 'update' ? [[1, 'update'], [2, 'update'], [3, 'update']]
      : [[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expect(result.output).toMatch(/CSCB-APT result=exhausted attempts=3\b/)
    expectTimeouts()
  })

  test.each(['update', 'install'] as const)('kill-after 137 at %s advances to the next mirror', phase => {
    const result = run({ [phase]: [137, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence(phase === 'update' ? [[1, 'update'], [2, 'update'], [2, 'install']]
      : [[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    expectTimeouts()
  })

  test.each([1, 2, 4])('attempt count follows %i configured mirrors, with full priority rotation', count => {
    const configured = [...mirrors, 'http://fourth.invalid/ubuntu'].slice(0, count)
    const result = run({ update: Array(count).fill(100) }, { env: { CSCB_APT_MIRRORS: configured.join(' ') } })
    expect(result.code, result.output).toBe(1)
    expect(aptCalls()).toHaveLength(count)
    aptCalls().forEach((call, index) => {
      expect(call.phase).toBe('update')
      expectSources(call, configured[index]!, 'jammy', configured)
      expect(call.lists).toEqual({})
    })
    expectAttempts(result.output, count, configured)
    expect(result.output).toContain(`result=exhausted attempts=${count}`)
    expectTimeouts()
  })

  test('dpkg recovery failure advances without install; next attempt recovers before installing', () => {
    const result = run({ configure: [100, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [2, 'update'], [2, 'install']])
    expect(calls().filter(call => call.kind === 'dpkg')).toHaveLength(2)
    expectAttempts(result.output, 2)
    expectTimeouts()
  })

  test('noble deb822 stock source is removed; third-party list survives a second call', () => {
    writeFileSync(join(root, 'etc/os-release'), 'ID="ubuntu"\nVERSION_CODENAME=noble\n')
    rmSync(join(root, 'etc/apt/sources.list'))
    writeFileSync(join(root, 'etc/apt/sources.list.d/ubuntu.sources'), 'Types: deb\nURIs: http://stock.invalid/ubuntu\nSuites: noble noble-updates noble-security\nComponents: main\n')
    const nodeSource = 'deb https://deb.nodesource.com/node_20.x nodistro main\n'
    writeFileSync(join(root, 'etc/apt/sources.list.d/nodesource.list'), nodeSource)
    for (let i = 0; i < 2; i++) {
      const result = run()
      expect(result.code, result.output).toBe(0)
    }
    expect(aptCalls()).toHaveLength(4)
    for (const call of aptCalls()) {
      expectSources(call, mirrors[0]!, 'noble')
      expect(call.sources['ubuntu.sources']).toBeUndefined()
      expect(call.sources['nodesource.list']).toBe(nodeSource)
      if (call.phase === 'update') expect(call.lists).toEqual({})
    }
    expect(readFileSync(join(root, 'etc/apt/sources.list.d/nodesource.list'), 'utf8')).toBe(nodeSource)
  })

  test.each([
    ['curl failure', { curl: [22, 0] }],
    ['downloaded setup failure', { setupExit: [100, 0] }],
    ['whole setup timeout', { setupTimeout: [124, 0] }],
    ['whole setup kill-after', { setupTimeout: [137, 0] }],
  ] satisfies [string, Plan][])('nodesource-20: %s retries the next mirror under one bounded pipeline', (_name, plan) => {
    const result = run(plan, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    const setup = calls().filter(call => call.kind === 'timeout' && call.argv[3] === 'bash')
    expect(setup).toHaveLength(2)
    setup.forEach((call, index) => {
      expectSources(call, mirrors[index]!)
      expect(call.lists).toEqual({})
    })
    expect(aptCalls().at(-1)!.argv).toEqual(['install', '-y', 'nodejs'])
    expectTimeouts()
    for (const call of calls().filter(call => call.kind === 'curl')) expect(call.argv).toEqual(['-fsSL', 'https://deb.nodesource.com/setup_20.x'])
  })

  test('interrupted nodejs install recovers inside the next setup bound before prerequisite apt', () => {
    const result = run({ interruptNodejs: true }, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    const all = calls()
    const recoveries = all.filter((call, index) => call.kind === 'dpkg' && all[index - 1]?.argv[3] === 'bash')
    // The second setup starts with interrupted dpkg. Only the bounded recovery
    // removes that state; an unrecovered prerequisite would refuse with 100.
    expect(recoveries.map(call => call.interrupted)).toEqual([false, true])
    const prerequisites = all.filter(call => call.phase === 'prerequisite')
    expect(prerequisites.map(call => call.interrupted)).toEqual([false, false])
    for (const call of prerequisites) expect(call.argv).toEqual(['install', '-y', 'setup-prerequisite'])
    expect(existsSync(join(scratch, 'interrupted-once'))).toBe(true)
    expect(existsSync(join(scratch, 'dpkg-interrupted'))).toBe(false)
    expectTimeouts()
  })

  test('defaults try MIT, kernel.org, then Ubuntu over http, with positive wall and HTTP bounds', () => {
    const result = run({ update: [100, 124, 0] }, { defaults: true })
    expect(result.code, result.output).toBe(0)
    const updates = aptCalls().filter(call => call.phase === 'update')
    const defaults = [
      'http://mirrors.mit.edu/ubuntu', 'http://mirrors.edge.kernel.org/ubuntu', 'http://archive.ubuntu.com/ubuntu',
    ]
    expect(updates.map(call => mirrorOrder(call)[0])).toEqual(defaults)
    expectAttempts(result.output, 3, defaults)
    expect(aptCalls()).toHaveLength(4)
    for (const [index, call] of updates.entries()) {
      expectSources(call, defaults[index]!, 'jammy', defaults)
      expect(call.argv).toEqual(['--error-on=any', 'update'])
      expect(call.lists).toEqual({})
    }
    const config = Object.values(updates[0]!.config).join('\n')
    expect(config).toMatch(/Acquire::Retries\s+"0"\s*;/)
    expect(config).toMatch(/Dpkg::Use-Pty\s+"0"\s*;/)
    const http = /Acquire::http::Timeout\s+"([1-9]\d*)"\s*;/.exec(config)
    expect(http).not.toBeNull()
    const https = /Acquire::https::Timeout\s+"([1-9]\d*)"\s*;/.exec(config)
    expect(https?.[1]).toBe(http![1])
    expectTimeouts(false)
  })

  test('production defaults keep the three-attempt apt allocation at 390 + 540 = 930 seconds', () => {
    const base = run({}, { defaults: true })
    expect(base.code, base.output).toBe(0)
    const baseCalls = calls()
    const node = run({}, { args: ['nodesource-20'], defaults: true })
    expect(node.code, node.output).toBe(0)
    const groups = [baseCalls, calls().slice(baseCalls.length)]
    const timed = groups.map(group => group.filter(call => call.kind === 'timeout'))
    const approved = { update: 30, install: 90, setup: 45, http: 10 }
    const seconds = (arg: string) => Number(arg.replace(/s$/, ''))
    expect(timed.map(group => group.map(call => seconds(call.argv[2]!)))).toEqual([
      [approved.update, approved.install], [approved.setup, approved.update, approved.install],
    ])
    const allocations = timed.map(group => {
      const attempts = mirrorOrder(group[0]!).length
      expect(attempts).toBe(3)
      return attempts * group.reduce((sum, call) => sum + seconds(call.argv[2]!) + seconds(call.argv[1]!), 0)
    })
    expect(allocations).toEqual([390, 540])
    expect(allocations.reduce((sum, budget) => sum + budget, 0)).toBe(930)
    for (const group of groups) {
      const config = Object.values(group[0]!.config).join('\n')
      for (const protocol of ['http', 'https']) {
        const match = new RegExp(`Acquire::${protocol}::Timeout\\s+"([1-9]\\d*)"\\s*;`).exec(config)
        expect(Number(match?.[1])).toBe(approved.http)
      }
    }
    expect(groups[1]!.filter(call => call.kind === 'apt-get').map(call => call.phase)).toEqual(['update', 'install'])
    expect(aptCalls().at(-1)!.argv).toEqual(['install', '-y', 'nodejs'])
    expectTimeouts(false)
  })

  test.each([
    ['', 'empty mirror list'], ['  \t ', 'whitespace-only mirror list'],
    ['ftp://mirror.invalid/ubuntu', 'unsupported scheme'], ['http://user:password@mirror.invalid/ubuntu', 'userinfo'],
    ['http://mirror.invalid/ubuntu;false', 'shell metacharacter'], ['http://mirror.invalid/$(false)', 'shell substitution'],
    ['http://mirror.invalid/ubuntu\u0001', 'control character'],
  ])('rejects mirror config %j (%s) before apt or source changes', (value) => {
    const result = run({}, { env: { CSCB_APT_MIRRORS: value } })
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
    expect(readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')).toBe('deb http://stock.invalid/ubuntu jammy main\n')
  })

  const invalidBounds = Object.keys(bounds).flatMap(name => ['', '0', '-1', '1.5', '12s', 'nope'].map(value => [name, value]))
  test.each(invalidBounds)('rejects %s=%j before apt', (name, value) => {
    const result = run({}, { env: { [name!]: value! } })
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
  })

  test('rejects a non-Ubuntu os-release before apt', () => {
    writeFileSync(join(root, 'etc/os-release'), 'ID=debian\nVERSION_CODENAME=bookworm\n')
    const result = run()
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
  })
})
