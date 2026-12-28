#!/usr/bin/env bun
/** Recorded-run-only recovery. Reuses /ci's verdict reader and the safe inspection boundary. */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRealReaderDeps, runStop } from '../../../scripts/ci-verdict.ts'
import { safeDockerInspect } from '../../../scripts/safe-docker-inspect.ts'
import { admitPair, digest, requirePair, type PairBinding } from '../../../ci-live/lib/release-pair.ts'
import { privateText } from '../../../ci-live/lib/guided-files.ts'
import { findOwnedUnit, retireLocalUnit, type UnitIO } from './release-unit.ts'

export function recordedRecoveryFiles(evidence: string): string[] {
  const files = readdirSync(evidence).filter(n => /^recovery-(?:ci-(?:full|codex-bot)(?:-child)?|(?:live|heavy|unit(?:-[a-z-]+)?|typecheck|mock-guard)-child|container-(?:cscb-ci-[a-z0-9-]+|real-[a-z0-9-]+))\.json$/.test(n)).map(n => join(evidence, n))
  const live = join(evidence, 'live')
  if (existsSync(live)) files.push(...readdirSync(live).filter(n => /^release-pair-owner(?:-started|-probe)?\.json$/.test(n)).map(n => join(live, n)))
  return files
}
export function sameRecoveryProcess(record: { pid: number; startTicks: string; bootId: string; argv: string[] }, current: {
  startTicks: string; bootId: string; argv: string[]; state: string
}) {
  const entry = record.argv.find(a => /\/(?:scripts\/(?:ci-run|real-agent-matrix)|ci-live\/run|tests\/release-acceptance\/test2\/release-suite)\.ts$/.test(a))
  return Number.isInteger(record.pid) && record.pid > 1 && !!entry && current.state !== 'Z'
    && record.startTicks === current.startTicks && record.bootId === current.bootId
    && record.argv.length === current.argv.length && record.argv.every((a, i) => current.argv[i] === a)
}
export interface KernelProcess { pid: number; startTicks: string; bootId: string; argv: string[]; state: string }
export function sameKernelProcess(a: KernelProcess, b: KernelProcess) {
  return a.pid === b.pid && a.startTicks === b.startTicks && a.bootId === b.bootId
    && a.argv.length === b.argv.length && a.argv.every((v, i) => b.argv[i] === v)
}
export function processGroupMembers(group: number): KernelProcess[] {
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), members: KernelProcess[] = []
  for (const name of readdirSync('/proc').filter(n => /^[1-9][0-9]*$/.test(n))) {
    try {
      const raw = readFileSync(`/proc/${name}/stat`, 'utf8'), tail = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
      if (tail[0] === 'Z' || Number(tail[2]) !== group || Number(tail[3]) !== group) continue
      members.push({ pid: Number(name), state: tail[0]!, startTicks: tail[19]!, bootId,
        argv: readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean) })
    } catch (e) { if ((e as any).code !== 'ENOENT' && (e as any).code !== 'ESRCH') throw e }
  }
  return members
}
/** TERM the identity-checked owned session group; after the existing 30-second
 * grace KILL only still-matching captured children, then require a drained group.
 * A replaced PID/argv or unestablished late child never receives an owned KILL.
 */
export async function retireProcessGroup(record: KernelProcess, io = {
  members: processGroupMembers, now: Date.now, sleep: (ms: number) => Bun.sleep(ms),
  signal: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => { try { process.kill(pid, signal) } catch (e) { if ((e as any).code !== 'ESRCH') throw e } },
}) {
  const captured = io.members(record.pid)
  if (!captured.length) return
  requirePair(captured.some(p => sameKernelProcess(record, p)), 'PAIR_GROUP_LEADER_IDENTITY')
  const known = new Map(captured.map(p => [p.pid, p]))
  io.signal(-record.pid, 'SIGTERM')
  const end = io.now() + 30_000
  while (io.now() < end && io.members(record.pid).length) await io.sleep(500)
  for (const current of io.members(record.pid)) {
    const before = known.get(current.pid)
    requirePair(before && sameKernelProcess(before, current), 'PAIR_GROUP_CHILD_IDENTITY')
    io.signal(current.pid, 'SIGKILL')
  }
  const joined = io.now() + 10_000
  while (io.now() < joined && io.members(record.pid).length) await io.sleep(100)
  requirePair(io.members(record.pid).length === 0, 'PAIR_GROUP_NOT_DRAINED')
}
function alive(record: any): boolean {
  try {
    const raw = readFileSync(`/proc/${record.pid}/stat`, 'utf8'), tail = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
    const actual = { startTicks: tail[19]!, state: tail[0]!, bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      argv: readFileSync(`/proc/${record.pid}/cmdline`, 'utf8').split('\0').filter(Boolean) }
    if (actual.state === 'Z') return false
    requirePair(sameRecoveryProcess(record, actual), 'PAIR_RECOVERY_PROCESS_MISMATCH')
    return true
  } catch (error) { if ((error as any).code === 'ENOENT') return false; throw error }
}
async function dockerResult(args: string[], env: Record<string, string>) {
  const child = Bun.spawn(['/usr/bin/docker', ...args], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { code, stdout: out }
  } finally { clearTimeout(timer) }
}
async function docker(args: string[], env: Record<string, string>) {
  const result = await dockerResult(args, env)
  requirePair(result.code === 0, 'PAIR_RECOVERY_DOCKER')
  return result.stdout
}
export async function recoverPair(verb: 'status' | 'stop', path: string, ownedExpiryPid?: number) {
  const binding = JSON.parse(privateText(dirname(path), path)) as PairBinding
  const evidence = dirname(binding.suite.path), run = dirname(evidence), root = join(run, 'tree')
  const owner = JSON.parse(privateText(run, join(run, 'owner.json')))
  requirePair(owner.bootId === readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), 'PAIR_RECOVERY_BOOT')
  const started = JSON.parse(privateText(evidence, join(evidence, 'run.intent.json')))
  if (ownedExpiryPid !== undefined) {
    // Internal retirement only: the still-owning, originally admitted wrapper may
    // stop its in-flight work at expiry even when later operator recovery was declined.
    requirePair(verb === 'stop' && ownedExpiryPid === process.pid && owner.pid === process.pid
      && started.run === binding.run && Date.parse(started.startedAt) < Date.parse(binding.admission.windowEnd), 'PAIR_EXPIRY_OWNER')
    admitPair(binding, Date.parse(started.startedAt), 'stop')
  } else admitPair(binding, Date.now(), verb === 'status' ? 'collect' : 'stop')
  const records = recordedRecoveryFiles(evidence).map(path => ({ path, value: JSON.parse(privateText(dirname(path), path)) }))
  requirePair(records.every(r => r.value.run === binding.run), 'PAIR_RECOVERY_RUN')
  // Identical selector-free lanes tuple to the qualified Source processes. No
  // endpoint override is introduced by recovery, including for recorded stops.
  const env = { HOME: process.env.HOME ?? '', PATH: process.env.PATH ?? '', TMPDIR: join(run, 'tmp') }
  requirePair(['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
    'DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT'].every(n => process.env[n] === undefined), 'PAIR_RECOVERY_SELECTOR')
  requirePair(digest(JSON.stringify(env)) === owner.tupleSha256, 'PAIR_RECOVERY_TUPLE')
  const children = records.filter(r => /recovery-(ci-(full|codex-bot)|live|heavy|unit(?:-[a-z-]+)?|typecheck|mock-guard)-child\.json$/.test(r.path))
  const generic = new Set(['unit', 'typecheck', 'mock-guard'])
  for (const { value: record } of children.filter(r => generic.has(r.value.role))) {
    const members = processGroupMembers(record.pid)
    const leader = members.find(p => p.pid === record.pid)
    requirePair(!leader || sameKernelProcess(record, leader), 'PAIR_UNIT_CHILD_IDENTITY')
    if (verb === 'stop' && leader) await retireProcessGroup(record)
  }
  const runnerChildren = children.filter(r => !generic.has(r.value.role))
  const states = runnerChildren.map(r => ({ ...r.value, alive: alive(r.value) }))
  if (verb === 'stop') {
    // The original supported stop applies its TERM/30-second/KILL grace and
    // verifies the ordinary ci-run.ts RUN_ID command-line identity itself.
    for (const ci of records.filter(r => /\/recovery-ci-(full|codex-bot)\.json$/.test(r.path)).map(r => r.value)) {
      const deps = { ...createRealReaderDeps(), env, worktreeRoot: root, writeStdout: (_text: string) => {}, writeStderr: (_text: string) => {} }
      const result = await runStop({ verb: 'stop', runId: ci.runId, pid: String(ci.pid) }, deps)
      requirePair([0, 20, 21].includes(result), 'PAIR_CI_STOP')
    }
    for (const child of states.filter(r => r.argv.some((a: string) => a.endsWith('/ci-live/run.ts') || a.endsWith('/scripts/real-agent-matrix.ts')) && r.alive)) {
      requirePair(alive(child), 'PAIR_LIVE_STOP_IDENTITY')
      process.kill(child.pid, 'SIGTERM')
      const end = Date.now() + 30_000
      while (Date.now() < end && alive(child)) await Bun.sleep(500)
      if (alive(child)) process.kill(child.pid, 'SIGKILL')
    }
  }
  const containers = records.filter(r => /recovery-container-/.test(r.path) || /release-pair-owner/.test(r.path))
    .filter(r => typeof r.value.name === 'string').flatMap(r => [r, ...[r.value.probeName, r.value.hostProbeName]
      .filter(Boolean).map(name => ({ ...r, value: { ...r.value, name, id: undefined } }))])
  const seen = new Set<string>(), retired: { name: string; state: string }[] = []
  const unitIO: UnitIO = {
    admit: () => {}, // Recovery's own admitted read/stop boundary above applies.
    command: async (_phase, argv) => dockerResult(argv.slice(1), env),
    inspect: async (kind, ref) => {
      const result = await safeDockerInspect(['docker', kind, 'inspect', ref], { env })
      requirePair(result.code === 0 && !result.stderr, 'PAIR_RECOVERY_INSPECTION')
      const rows = JSON.parse(result.text)
      requirePair(Array.isArray(rows) && rows.length === 1, 'PAIR_RECOVERY_INSPECTION')
      return rows[0]
    },
  }
  for (const { value: record } of containers) {
    if (seen.has(record.name)) continue
    seen.add(record.name)
    if (record.kind === 'unit') {
      requirePair(record.name === 'cscb-ci-unit-' + binding.run, 'PAIR_RECOVERY_UNIT_NAME')
      if (verb === 'stop') retired.push(await retireLocalUnit(record, unitIO))
      else {
        const row = await findOwnedUnit(record, unitIO, 'status')
        retired.push({ name: record.name, state: !row ? 'absent' : row.State.Running ? 'running' : 'stopped' })
      }
      continue
    }
    requirePair(/^(?:cscb-(?:ci|live)|real)-[a-z0-9-]+$/.test(record.name), 'PAIR_RECOVERY_CONTAINER_NAME')
    const ids = (await docker(['ps', '-a', '--no-trunc', '--filter', `name=^/${record.name}$`, '--format', '{{.ID}}'], env)).trim()
    if (!ids) { retired.push({ name: record.name, state: 'absent' }); continue }
    requirePair(/^[a-f0-9]{64}$/.test(ids), 'PAIR_RECOVERY_CONTAINER_ID')
    const inspection = await safeDockerInspect(['docker', 'container', 'inspect', ids], { env })
    requirePair(inspection.code === 0 && !inspection.stderr, 'PAIR_RECOVERY_INSPECTION')
    const rows = JSON.parse(inspection.text)
    requirePair(Array.isArray(rows) && rows.length === 1 && rows[0].Id === ids
      && (!record.id || record.id === ids), 'PAIR_RECOVERY_CONTAINER_ID')
    const labels = rows[0].Config?.Labels
    const key = record.kind === 'ci' ? 'cscb-ci-owner' : record.kind === 'heavy' ? 'cscb-release-pair' : 'cscb-live-owner'
    const expected = record.kind === 'ci' ? record.label.slice('cscb-ci-owner='.length) : record.kind === 'heavy' ? binding.run : String(record.ownerPid)
    requirePair(labels?.[key] === expected && (record.kind === 'heavy' || labels?.[record.kind === 'ci' ? 'cscb-ci' : 'cscb-live'] === '1'), 'PAIR_RECOVERY_CONTAINER_OWNER')
    if (verb === 'stop' && rows[0].State?.Running === true) await docker(['stop', '-t', '20', ids], env)
    const after = await safeDockerInspect(['docker', 'container', 'inspect', ids], { env })
    requirePair(after.code === 0, 'PAIR_RECOVERY_INSPECTION')
    const running = JSON.parse(after.text)[0].State?.Running
    retired.push({ name: record.name, state: running ? 'running' : 'stopped' })
  }
  return { run: binding.run, children: states.map(r => ({ pid: r.pid, bootId: r.bootId, startTicks: r.startTicks, alive: alive(r) })),
    containers: retired, cleanupAcceptance: false, releaseAcceptance: false }
}

if (import.meta.main) {
  try {
    const [verb, binding] = process.argv.slice(2)
    requirePair((verb === 'status' || verb === 'stop') && binding && process.argv.length === 4, 'PAIR_ARGV')
    console.log(JSON.stringify(await recoverPair(verb, binding)))
  } catch { process.stderr.write('R116 recorded-only recovery refused; retain identity for sysadmin.\n'); process.exitCode = 3 }
}
