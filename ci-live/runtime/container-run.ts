/**
 * container-run.ts — the throwaway container's life: pack the package under
 * test, build the live image (with the selected agent-director binary, the
 * one given with `--agent-director-binary` or else the host's, copied into a
 * fresh temp dir staged as a named build context; it is never run on the
 * host), start the container on the default network with
 * the tarball and the credentials dir mounted read-only and hard memory, swap
 * and PID caps (`CONTAINER_MEMORY`, `CONTAINER_PIDS_LIMIT`), wait for the
 * entrypoint's boot, restart it (Check 28) and wait for that new boot, read
 * its memory use and PID count for the memory watchdog (`docker stats`),
 * capture its logs and remove it (or, with `--keep-container` on a memory
 * watchdog stop, stop it with `docker stop`: its memory is freed and it stays
 * for inspection).
 *
 * Leftover containers of an earlier run (label `cscb-live=1`, and only those)
 * are removed first, except one whose runner (its `cscb-live-owner` PID) is
 * still alive: a dry run never removes a real run's container, nor the
 * reverse. Once `stopAndRemove` has run (the end of a run, or a signal), no
 * container is started any more, and one whose `docker run` is still in
 * flight is removed as soon as it exists.
 *
 * The run's own container is `cscb-live-<run id>-<PID>` (so two runners
 * started in the same second never share a name), and `remove` and
 * `stopAndRemove` remove (or stop) it only after `docker inspect` shows its
 * `cscb-live-owner` label is this runner's PID, by the ID inspected.
 */

import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { selectAgentDirectorBinary } from '../lib/agent-director-binary.ts'
import { AGENT_DIRECTOR_BINARY_OPTION } from '../lib/args.ts'
import { BOOT_DONE_FILE, bootProblem, bootReached, parseBootDone, type BootRecord } from '../lib/container-boot.ts'
import { TestContainer } from '../lib/container.ts'
import { ContainerStart } from '../lib/container-start.ts'
import { GuidedFailures } from '../lib/guided-diagnostics.ts'
import {
  BASE_IMAGE,
  LIVE_IMAGE,
  assertLiveBuildInputs,
  stageLiveBuildContext,
  buildImageArgs,
  buildPairImageArgs,
  releasePairBuildRecipe,
  buildRunArgs,
  assertSafeRunArgs,
  claudeChildEnv,
  CONTAINER_CREDENTIALS_DIR,
  CONTAINER_LABEL,
  CONTAINER_MEMORY,
  CONTAINER_OWNER_LABEL_KEY,
  CONTAINER_PIDS_LIMIT,
  CONTAINER_STATS_FORMAT,
  CONTAINER_TARBALL,
  containerName,
  DockerCli,
  type ContainerEnd,
  assertGuidedContainer,
  GuidedContainerError,
  type Mount,
  isLiveContainerName,
  liveBuildErrorLines,
  liveBuildFailureMessage,
  parseContainerOwnership,
  parseContainerStats,
  type ContainerOwnership,
  type ContainerStats,
} from '../lib/docker.ts'
import type { RunLog } from '../lib/log.ts'
import { minimalChildEnv, type SpawnFn } from '../lib/proc.ts'
import { assertLiveCredentials, assertSeparateLiveInputs, NotRunnableError } from '../lib/secrets.ts'
import { packDirectory, packedTarballName, withPackedTarball } from '../lib/strict-names.ts'
import { waitFor, realClock } from '../lib/wait.ts'
import { assertLiveCodexMounts, assertNoCodexLoginContainers, codexLoginContainerListArgs, CODEX_LOGIN_CONTAINER_LABEL, CODEX_LOGIN_TARGET,
  CODEX_LOGIN_RECOVERY, codexLoginPids, serveCodexLogin, type CodexLoginLease } from '../lib/codex-login.ts'
import { GUIDED_NATIVE_ROOT } from '../lib/guided-setup.ts'
import { retainedPack } from '../lib/retained-pack.ts'
import { digest } from '../lib/release-pair.ts'
import { privateBytes, privateText } from '../lib/guided-files.ts'

export interface Packed {
  tarball: string
  remove(): void
  version: string
  commit: string
}

/** The agent-director binary the live image is built with, and whether it was given or found on the host. */
export interface StagedBinary {
  path: string
  source: 'given' | 'found'
}

/** What removing this run's container came to: `foreign` and `unknown` remove nothing. */
type RemovalOutcome = 'removed' | 'absent' | 'failed' | 'foreign' | 'unknown'

/** How long the entrypoint may take to finish a boot. */
const BOOT_TIMEOUT_MS = 180_000

/** `docker stop -t`: the seconds a kept container gets to exit before it is killed (a memory watchdog stop). */
const KEPT_STOP_GRACE_S = 10

export class ContainerRun {
  readonly guidedFailures = new GuidedFailures()
  readonly docker: DockerCli
  readonly name: string
  container: TestContainer | null = null
  ownedIdentity() { return { name: this.name, probeName: this.name + '-uid', hostProbeName: this.name + '-host-probe', id: this.guided?.id, ownerPid: process.pid, kind: 'live' } }
  private readonly starting = new ContainerStart()
  private checkTarball?: (path: string) => void
  private checkRestart?: () => void
  private guided?: { id: string; mounts: Mount[]; login: CodexLoginLease }
  /** The temp dir holding the staged agent-director binary while `buildImage` runs; null once removed. */
  private stageDir: string | null = null
  private probeDir: string | null = null

  constructor(
    private readonly spawn: SpawnFn,
    private readonly log: RunLog,
    readonly runId: string,
    private readonly repoRoot: string,
    /** The path given with `--agent-director-binary`, if any: staged instead of searching the host. */
    private readonly givenAgentDirectorBinary?: string,
    private readonly loginHome = process.env.CODEX_HOME || join(homedir(), '.codex'),
  ) {
    this.docker = new DockerCli(spawn, minimalChildEnv(process.env))
    this.name = containerName(runId, process.pid)
  }

  private host(argv: string[], timeoutMs: number, cwd?: string) {
    return this.spawn(argv, { env: minimalChildEnv(process.env), timeoutMs, cwd })
  }

  async assertDocker(): Promise<void> {
    const info = await this.docker.run(['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 30_000 })
    if (info.code !== 0) throw new NotRunnableError('docker is not running (docker info failed): start docker and rerun')
    const base = await this.host(['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'image', 'inspect', BASE_IMAGE, '--format', '{{.Id}}'], 30_000, this.repoRoot)
    if (base.code !== 0 || base.timedOut || base.stderr || !/^sha256:[a-f0-9]{64}$/.test(base.stdout.trim())) throw new NotRunnableError(`the /ci base image ${BASE_IMAGE} is missing: run /ci once to build it, then rerun`)
  }

  /**
   * The agent-director binary for the live image: the one given with
   * `--agent-director-binary` (checked by reading only; no host path is
   * searched), else the host's, found by search. Not runnable when the given
   * one cannot be staged or, with none given, none is found. Never runs it.
   */
  agentDirectorBinary(): StagedBinary {
    const selected = selectAgentDirectorBinary(this.givenAgentDirectorBinary, homedir(), minimalChildEnv(process.env).PATH)
    if (selected.path !== null) {
      assertLiveBuildInputs(this.loginHome, [this.givenAgentDirectorBinary ?? selected.path, selected.path])
      return { path: selected.path, source: selected.source }
    }
    if (selected.source === 'given') {
      throw new NotRunnableError(`${selected.reason}: give ${AGENT_DIRECTOR_BINARY_OPTION} the path of an executable agent-director binary to stage in the live image, then rerun`)
    }
    throw new NotRunnableError(
      `no agent-director binary to stage in the live image: none was given with ${AGENT_DIRECTOR_BINARY_OPTION}, and none was found at ~/.config/agent-director/bin/agent-director or on PATH; ` +
        `give the binary to stage with ${AGENT_DIRECTOR_BINARY_OPTION} <path>, then rerun`,
    )
  }

  /**
   * Remove containers labelled cscb-live=1 (and only those) left by an
   * earlier run: one whose owner PID is a live runner is kept. One with no
   * owner label (an older runner's) is removed only when `ownerlessRemovable`.
   */
  async removeLeftovers(isLiveRunner: (pid: number) => boolean, ownerlessRemovable: boolean): Promise<void> {
    const ps = await this.docker.run(
      ['ps', '-a', '--filter', `label=${CONTAINER_LABEL}`, '--filter', `label!=${CODEX_LOGIN_CONTAINER_LABEL}`, '--format', `{{.Names}}\t{{.Label "${CONTAINER_OWNER_LABEL_KEY}"}}`],
      { timeoutMs: 30_000 },
    )
    for (const line of ps.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) {
      const [name = '', owner = ''] = line.split('\t')
      if (!isLiveContainerName(name) || name === this.name) continue
      const pid = /^\d{1,10}$/.test(owner) ? Number(owner) : null
      if (pid !== null && pid !== process.pid && isLiveRunner(pid)) {
        this.log.info(`container: keeping ${name}: its run (PID ${pid}) is still in progress`)
        continue
      }
      if (pid === null && !ownerlessRemovable) {
        this.log.info(`container: keeping ${name}: it names no owner and another /ci-live run is in progress`)
        continue
      }
      this.log.info(`container: removing leftover ${name}`)
      await this.docker.run(['rm', '-f', name], { timeoutMs: 60_000 })
    }
  }

  /** `npm pack` the repo into a temporary dir (no lifecycle scripts). */
  async pack(): Promise<Packed> {
    assertLiveBuildInputs(this.loginHome, [this.repoRoot])
    const dir = mkdtempSync(join(tmpdir(), `cscb-ci-live-pack-${this.runId}-`))
    const parent = packDirectory(dir)
    const remove = () => {
      packDirectory(dir, parent)
      rmSync(dir, { recursive: true, force: true })
    }
    try {
      assertSeparateLiveInputs(this.loginHome, [dir])
      const r = await this.host(['npm', 'pack', '--ignore-scripts', '--pack-destination', dir], 180_000, this.repoRoot)
      const file = packedTarballName(r.stdout)
      if (r.code !== 0 || r.timedOut || !file) throw new Error()
      const tarball = join(dir, file)
      const original = withPackedTarball(dir, parent, file, (_, st) => st)
      const version = /-(\d+\.\d+\.\d+[^/]*)\.tgz$/.exec(file)?.[1] ?? '?'
      const head = await this.host(['git', 'rev-parse', '--short', 'HEAD'], 30_000, this.repoRoot)
      const dirty = await this.host(['git', 'status', '--porcelain'], 30_000, this.repoRoot)
      const commit = `${head.stdout.trim() || '?'}${dirty.stdout.trim() !== '' ? '+uncommitted' : ''}`
      this.checkTarball = path => withPackedTarball(dir, parent, file, (_, st) => {
        if (path !== tarball || st.dev !== original.dev || st.ino !== original.ino
          || st.ctimeMs !== original.ctimeMs || st.size !== original.size) throw new Error()
      })
      return { tarball, remove, version, commit }
    } catch (error) {
      try { remove() } catch { /* Never delete a replacement directory. */ }
      if (error instanceof NotRunnableError) throw error
      throw new NotRunnableError('npm pack failed: run npm install in the repo and rerun')
    }
  }

  /** Adopt the full-suite producer's retained bytes. Never repack or delete its evidence. */
  adoptPack(input: { path: string; sha256: string; version: string; commit: string }): Packed {
    assertSeparateLiveInputs(this.loginHome, [input.path])
    const pack = retainedPack(input.path, input.sha256)
    if (!/^[a-f0-9]{40}$/.test(input.commit) || input.version !== '0.20.1') throw new NotRunnableError('RELEASE_PACK_BINDING')
    this.checkTarball = pack.check
    return { tarball: pack.path, version: input.version, commit: input.commit, remove() { pack.check() } }
  }

  /**
   * Build the live image. The selected agent-director binary
   * (`agentDirectorBinary()`) is copied, read only, into a fresh temp dir
   * under the OS temp dir that the build sees as the named context
   * `agent-director-bin`, and that dir is removed after the build, on a
   * failure too, and by the run's cleanup (`removeStage`) when a stop ends
   * the run mid-build. Only the live recipe and its explicit inputs are staged alongside it. The binary is
   * never run here. Dockerfile.live checks it against the agent-director
   * release's client in the base image and fails the build with one ERROR
   * line on a mismatch; the failure message is `liveBuildFailureMessage`'s.
   */
  async buildImage(): Promise<void> {
    const uid = process.getuid?.() ?? 1000
    const gid = process.getgid?.() ?? 1000
    const binary = this.agentDirectorBinary()
    const staged = mkdtempSync(join(tmpdir(), `cscb-ci-live-ad-${this.runId}-`))
    this.stageDir = staged
    try {
      assertLiveBuildInputs(this.loginHome, [this.repoRoot, binary.path, staged])
      const context = stageLiveBuildContext(this.repoRoot, staged, this.loginHome)
      const agentDirectorDir = join(staged, 'agent-director-bin')
      mkdirSync(agentDirectorDir, { mode: 0o700 })
      copyFileSync(binary.path, join(agentDirectorDir, 'agent-director'))
      chmodSync(join(agentDirectorDir, 'agent-director'), 0o755)
      const how = binary.source === 'given' ? `given with ${AGENT_DIRECTOR_BINARY_OPTION}` : `found on this host (none was given with ${AGENT_DIRECTOR_BINARY_OPTION})`
      this.log.info(`container: building the live image with the agent-director binary ${binary.path}, ${how}`)
      const r = await this.docker.run(buildImageArgs({ repoRoot: context, uid, gid, agentDirectorDir, loginHome: this.loginHome }), { timeoutMs: 600_000, cwd: this.repoRoot })
      if (r.code !== 0) {
        this.log.detail(`docker build stderr tail: ${r.stderr.split('\n').slice(-15).join(' | ')}`)
        const errors = liveBuildErrorLines(r.stderr)
        if (errors.length > 0) this.log.detail(`docker build ERROR lines: ${errors.join(' | ')}`)
        throw new Error(liveBuildFailureMessage(r.code, r.stderr))
      }
    } finally {
      this.removeStage()
    }
  }

  /** Dedicated profile: all native AD bytes come from the verified /ci base. */
  async buildPairImage(): Promise<void> {
    const staged = mkdtempSync(join(tmpdir(), `cscb-ci-live-pair-${this.runId}-`))
    this.stageDir = staged
    try {
      const context = stageLiveBuildContext(this.repoRoot, staged, this.loginHome)
      const recipe = join(context, 'docker/Dockerfile.live')
      writeFileSync(recipe, releasePairBuildRecipe(readFileSync(recipe, 'utf8')), { mode: 0o600 })
      const result = await this.docker.run(buildPairImageArgs({ repoRoot: context, uid: process.getuid?.() ?? 1000,
        gid: process.getgid?.() ?? 1000, loginHome: this.loginHome }), { timeoutMs: 600_000, cwd: this.repoRoot })
      if (result.code !== 0 || result.timedOut) throw new Error('PAIR_BASE_IMAGE_BUILD_FAILED')
    } finally { this.removeStage() }
  }

  /** The existing mandatory HOST reader still needs a core. Export only the
   * public core from the verified base, hash it against Source's actual pin,
   * and execute this disposable input for the same read-only list operation.
   * No host install/config/PATH change or host-binary discovery occurs.
   */
  async pairHostReader(): Promise<{ path: string; sha256: string; check(): void }> {
    if (this.probeDir) throw new Error('PAIR_HOST_READER_ONCE')
    const base = privateText(this.repoRoot, join(this.repoRoot, 'docker/Dockerfile.test.base'))
    const pins = [...base.matchAll(/^ARG AD_SHA256=([a-f0-9]{64})$/gm)]
    if (pins.length !== 1) throw new Error('PAIR_BASE_CORE_PIN')
    const result = await this.docker.run(['run', '--rm', '--name', this.name + '-host-probe',
      '--label', CONTAINER_LABEL, '--label', `${CONTAINER_OWNER_LABEL_KEY}=${process.pid}`,
      '--memory', CONTAINER_MEMORY, '--memory-swap', CONTAINER_MEMORY, '--pids-limit', String(CONTAINER_PIDS_LIMIT),
      '--entrypoint', '/usr/bin/base64', BASE_IMAGE, '/opt/agent-director/bin/agent-director'], { timeoutMs: 60_000 })
    if (result.code !== 0 || result.timedOut || result.stderr || result.stdout.length > 128 * 1024 ** 2
      || !/^[A-Za-z0-9+/=\n]+$/.test(result.stdout)) throw new Error('PAIR_BASE_CORE_EXPORT')
    const bytes = Buffer.from(result.stdout, 'base64')
    if (bytes.length === 0 || digest(bytes) !== pins[0]![1]) throw new Error('PAIR_BASE_CORE_CHANGED')
    this.probeDir = mkdtempSync(join(tmpdir(), `cscb-ci-live-probe-${this.runId}-`))
    assertLiveBuildInputs(this.loginHome, [this.probeDir])
    const path = join(this.probeDir, 'agent-director')
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o700 })
    const root = this.probeDir, sha256 = pins[0]![1]!
    return { path, sha256, check() {
      if (digest(privateBytes(root, path, 128 * 1024 ** 2)) !== sha256) throw new Error('PAIR_BASE_CORE_CHANGED')
    } }
  }
  removeProbe(): void {
    if (!this.probeDir) return
    rmSync(this.probeDir, { recursive: true, force: true }); this.probeDir = null
  }

  /**
   * Remove the staged agent-director binary's temp dir, if one is left:
   * `buildImage`'s end and the run's cleanup (a stop during the build) both
   * call it; a second call does nothing.
   */
  removeStage(): void {
    if (this.stageDir === null) return
    rmSync(this.stageDir, { recursive: true, force: true })
    this.stageDir = null
  }

  /** Start the container; the Claude credentials go by name only, their values in the child env. */
  async start(options: { tarball: string; credentialsDir: string; withClaude: boolean; codex?: CodexLoginLease; releasePair?: boolean }): Promise<TestContainer> {
    const claude = options.withClaude ? claudeChildEnv(process.env) : { childEnv: {}, names: [] }
    if (options.releasePair) {
      if (!claude.childEnv.ANTHROPIC_API_KEY || claude.childEnv.ANTHROPIC_AUTH_TOKEN || claude.childEnv.CLAUDE_CODE_OAUTH_TOKEN) throw new NotRunnableError('PAIR_API_ONLY')
      // The native supported apiKeyHelper reads this private environment value. No key
      // or approval suffix enters .claude.json, settings, argv, transcripts or logs.
      claude.childEnv.CSCB_RELEASE_API_KEY = claude.childEnv.ANTHROPIC_API_KEY
      delete claude.childEnv.ANTHROPIC_API_KEY
      claude.names = claude.names.map(name => name === 'ANTHROPIC_API_KEY' ? 'CSCB_RELEASE_API_KEY' : name)
    }
    const { tarball, credentialsDir } = options
    const mounts = [
        { source: options.tarball, target: CONTAINER_TARBALL, readOnly: true },
        { source: options.credentialsDir, target: CONTAINER_CREDENTIALS_DIR, readOnly: true },
        ...(options.codex ? [{ source: options.codex.source, target: CODEX_LOGIN_TARGET, readOnly: false }] : []),
      ]
    assertSeparateLiveInputs(this.loginHome, mounts.filter(m => m.target !== CODEX_LOGIN_TARGET).map(m => m.source))
    if (options.codex) assertLiveCodexMounts(mounts, options.codex.source)
    const preflight = options.codex ? [() => this.assertCodexRetired(), async () => {
      const uid = await this.docker.run(['run', '--rm', ...(options.releasePair ? ['--name', this.name + '-uid', '--label', CONTAINER_LABEL,
        '--label', `${CONTAINER_OWNER_LABEL_KEY}=${process.pid}`] : []), '--memory', CONTAINER_MEMORY, '--memory-swap', CONTAINER_MEMORY,
        '--pids-limit', String(CONTAINER_PIDS_LIMIT), '--entrypoint', 'id', LIVE_IMAGE, '-u', 'testuser'], { timeoutMs: 30_000 })
      if (uid.code !== 0 || uid.stdout.trim() !== String(process.getuid?.())) throw new Error('Codex image testuser UID does not match the runner UID')
    }] : []
    const checkBinds = (restart: boolean) => {
      if (restart) assertSeparateLiveInputs(this.loginHome, [tarball, credentialsDir])
      try {
        if (!this.checkTarball) throw new Error()
        this.checkTarball(tarball)
      } catch { throw new NotRunnableError('The live package is missing, unsafe or changed since npm pack.') }
      assertLiveCredentials(credentialsDir, restart)
    }
    preflight.push(async () => checkBinds(false))
    this.checkRestart = () => checkBinds(true)
    const args = buildRunArgs({
      name: this.name,
      codex: options.codex !== undefined,
      mounts,
      secretEnvNames: claude.names,
      plainEnv: { CSCB_LIVE_TEST_HOST: this.name, ...(options.releasePair ? { CSCB_LIVE_RELEASE_PAIR: '1' } : {}), ...(options.codex ? { CODEX_TEST_MODEL: options.codex.model, CODEX_HOST_CONFIG_KEYS: options.codex.hostConfigKeys } : {}) },
      labels: { [CONTAINER_OWNER_LABEL_KEY]: String(process.pid), ...(options.codex ? { 'cscb.codex-login': 'true' } : {}) },
    })
    assertSafeRunArgs(args, homedir())
    this.log.info(`container: starting ${this.name} with --memory ${CONTAINER_MEMORY} (--memory-swap the same) and --pids-limit ${CONTAINER_PIDS_LIMIT}`)
    const r = await this.starting.start(preflight, () => this.docker.run(args, { timeoutMs: 120_000, extraEnv: claude.childEnv }))
    if (r.code !== 0) throw new Error(`docker run failed (exit ${r.code})`)
    if (options.codex) {
      const id = r.stdout.trim()
      if (r.timedOut || !/^[0-9a-f]{64}$/.test(id)) {
        this.guidedFailures.login('container-verification')
        options.codex.fail()
      }
      this.guided = { id, mounts, login: options.codex }
      await this.verifyGuided()
    }
    this.container = new TestContainer(this.docker, this.name)
    await this.waitBoot(1)
    this.log.info(`container: ${this.name} is up`)
    return this.container
  }

  async assertCodexRetired(): Promise<void> {
    const r = await this.docker.run(codexLoginContainerListArgs().slice(1), { timeoutMs: 30_000 })
    assertNoCodexLoginContainers(r.timedOut ? 124 : r.code, r.stdout)
  }

  private async verifyGuided() {
    const g = this.guided
    if (!g) {
      this.guidedFailures.login('container-verification')
      throw new Error(CODEX_LOGIN_RECOVERY)
    }
    try {
      const r = await this.host(['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', g.id], 30_000, this.repoRoot)
      if (r.timedOut || r.code !== 0 || r.stderr) throw new Error()
      assertGuidedContainer(r.stdout, g.id, g.mounts)
      g.login.postcheck()
      return g
    } catch (error) {
      // A more specific postcheck site, if any, was already recorded.
      this.guidedFailures.login(error instanceof GuidedContainerError ? error.site : 'container-verification')
      return g.login.fail()
    }
  }

  async connectGuided(cancelled: () => boolean, allowActivation: (home: string) => boolean) {
    const { login, id } = await this.verifyGuided()
    return serveCodexLogin(login, GUIDED_NATIVE_ROOT, {
      onAbort: this.guidedFailures.bridge,
      now: Date.now, sleep: ms => Bun.sleep(ms), cancelled, allowActivation,
      pids: async () => {
        const r = await this.docker.run(['top', id, '-eo', 'pid,uid,comm'], { timeoutMs: 5_000 })
        if (r.timedOut || r.code !== 0) throw new Error(CODEX_LOGIN_RECOVERY)
        return codexLoginPids(r.stdout)
      },
    })
  }

  /** The number of the last boot the entrypoint finished, or `null`. */
  private async lastBoot(): Promise<BootRecord | null> {
    const c = this.container
    if (!c) throw new Error('no container')
    const r = await c.exec(['cat', BOOT_DONE_FILE], { user: 'root', timeoutMs: 20_000 })
    return parseBootDone(r.code, r.stdout)
  }

  /** Wait until the entrypoint has finished boot `n` (the first start is boot 1; each restart adds one). */
  private async waitBoot(n: number): Promise<void> {
    const done = await waitFor(async () => bootReached(await this.lastBoot(), n), { timeoutMs: BOOT_TIMEOUT_MS, intervalMs: 2_000, clock: realClock })
    if (!done) throw new Error(`the container entrypoint did not finish boot ${n}`)
    const problem = bootProblem(done, n)
    if (problem) throw new Error(problem)
  }

  /** `docker restart` (Check 28's reboot); returns once the entrypoint has finished the new boot. */
  async restart(): Promise<void> {
    const before = await this.lastBoot()
    if (!before) throw new Error('the container has no finished boot to restart from')
    if (!this.checkRestart) throw new Error('the container has no verified mounts')
    this.checkRestart()
    this.log.info(`container: restarting ${this.name} (the reboot)`)
    const r = await this.docker.run(['restart', '-t', '20', this.name], { timeoutMs: 180_000 })
    if (r.code !== 0) throw new Error(`docker restart failed (exit ${r.code})`)
    await this.waitBoot(before.boot + 1)
  }

  /**
   * This run's container's memory use and PID count (`docker stats`, one
   * reading), or `null` when it is not running: not started yet, or removed.
   * Throws when docker fails otherwise or its answer does not parse.
   */
  async stats(): Promise<ContainerStats | null> {
    if (!this.container) return null
    const r = await this.docker.run(['stats', '--no-stream', '--format', CONTAINER_STATS_FORMAT, this.name], { timeoutMs: 20_000 })
    if (r.code !== 0) {
      if (/No such container/i.test(r.stderr)) return null
      throw new Error(`docker stats failed (exit ${r.code})`)
    }
    const stats = parseContainerStats(r.stdout)
    if (!stats) throw new Error('docker stats printed no memory use and PID count')
    return stats
  }

  async logs(): Promise<string> {
    const r = await this.docker.run(['logs', this.guided?.id ?? this.name], { timeoutMs: 60_000 })
    if (this.guided && (r.code !== 0 || r.timedOut)) throw new Error(CODEX_LOGIN_RECOVERY)
    return `${r.stdout}${r.stderr}`
  }

  /** Who owns the container of this run's name (its ID and labels only). */
  private async ownership(): Promise<ContainerOwnership> {
    const listed = await this.docker.run(['ps', '-a', '--no-trunc', '--filter', `name=^/${this.name}$`, '--format', '{{.ID}}'], { timeoutMs: 30_000 })
    if (listed.code !== 0 || listed.timedOut || listed.stderr) return { kind: 'unknown' }
    if (listed.stdout.trim() === '') return { kind: 'absent' }
    if (!/^[a-f0-9]{64}$/.test(listed.stdout.trim())) return { kind: 'unknown' }
    const r = await this.host(['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', this.name], 30_000, this.repoRoot)
    if (r.timedOut || r.code !== 0 || r.stderr) return { kind: 'unknown' }
    try {
      const rows = JSON.parse(r.stdout)
      if (!Array.isArray(rows) || rows.length !== 1) return { kind: 'unknown' }
      const row = rows[0]
      if (row.Id !== listed.stdout.trim()) return { kind: 'unknown' }
      return parseContainerOwnership({ code: 0, stdout: `${row.Id}\t${JSON.stringify(row.Config?.Labels)}`, stderr: '' }, process.pid)
    } catch { return { kind: 'unknown' } }
  }

  /**
   * Remove the container of this run's name only when this runner started it
   * (labelled with its PID), by the ID it was inspected with: another run's
   * container is never removed, whatever its name.
   */
  private async removeOwn(): Promise<RemovalOutcome> {
    const owner = await this.ownership()
    if (owner.kind !== 'ours') return owner.kind
    if (this.guided && owner.id !== this.guided.id) return 'foreign'
    const r = await this.docker.run(['rm', '-f', owner.id], { timeoutMs: 120_000 })
    if (r.code !== 0 || r.timedOut) return 'failed'
    const gone = await this.docker.run(['ps', '-a', '--no-trunc', '--filter', `id=${owner.id}`, '--format', '{{.ID}}'], { timeoutMs: 30_000 })
    return gone.code === 0 && !gone.timedOut && !gone.stderr && gone.stdout.trim() === '' ? 'removed' : 'failed'
  }

  /** Remove this runner's container; true when none of its is left. */
  async remove(): Promise<boolean> {
    const outcome = await this.removeOwn().catch(() => 'unknown' as const)
    this.logRemoval(outcome)
    if (outcome === 'removed' || outcome === 'absent') return true
    // Cleanup can still try containment removal again. It cannot undo
    // this uncertainty and certify a later run with the same lease.
    try { this.guided?.login.fail() } catch { /* finish observes the failure after cleanup */ }
    return false
  }

  private logRemoval(outcome: RemovalOutcome): void {
    if (outcome === 'foreign') this.log.error(`container: not removing ${this.name}: this run did not start it (its cscb-live-owner is not PID ${process.pid})`)
    if (outcome === 'unknown') this.log.error(`container: could not tell who owns ${this.name} (docker inspect failed); nothing removed`)
    if (outcome === 'failed') this.log.error(`container: could not remove ${this.name}: remove it with docker rm -f ${this.name}`)
  }

  /**
   * `docker stop` this runner's container, by the ID inspected, only when
   * docker shows this runner's PID as its owner: its memory is freed, and it
   * stays for inspection.
   */
  private async stopOwn(): Promise<'stopped' | 'failed' | ContainerOwnership['kind']> {
    const owner = await this.ownership()
    if (owner.kind !== 'ours') return owner.kind
    const r = await this.docker.run(['stop', '-t', String(KEPT_STOP_GRACE_S), owner.id], { timeoutMs: 60_000 + KEPT_STOP_GRACE_S * 1000 })
    return r.code === 0 ? 'stopped' : 'failed'
  }

  /** Stop the kept container (a memory watchdog stop with --keep-container); how it ended. */
  private async stopKeptContainer(): Promise<ContainerEnd> {
    const outcome = await this.stopOwn()
    if (outcome === 'stopped') {
      this.log.info(`container: ${this.name} stopped with docker stop and kept (--keep-container): start it with docker start ${this.name}, remove it with docker rm -f ${this.name}`)
      return 'kept-stopped'
    }
    if (outcome === 'absent') return 'removed'
    if (outcome === 'foreign') this.log.error(`container: not stopping ${this.name}: this run did not start it (its cscb-live-owner is not PID ${process.pid})`)
    if (outcome === 'unknown') this.log.error(`container: could not tell who owns ${this.name} (docker inspect failed); nothing stopped`)
    if (outcome === 'failed') this.log.error(`container: could not stop ${this.name}: stop it with docker stop ${this.name}`)
    return 'stop-failed'
  }

  /**
   * Stop for good: no further start, wait for a `docker run` in flight, then
   * remove the container when one may exist and this runner started it.
   * With `keep` (--keep-container) it is left as it is, or, with
   * `stopKept` (a memory watchdog stop), stopped with `docker stop` and
   * kept. Idempotent; how the container ended.
   */
  async stopAndRemove(keep: boolean, stopKept = false): Promise<ContainerEnd> {
    if (!(await this.starting.stop())) return 'none-started'
    if (keep) {
      if (stopKept) return this.stopKeptContainer()
      this.log.info(`container: ${this.name} kept (--keep-container); remove it with docker rm -f ${this.name}`)
      return 'kept-running'
    }
    return (await this.remove()) ? 'removed' : 'not-removed'
  }
}
