import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { selectedJobs, type Candidate, type Plan } from './plan.ts'

const CANDIDATE_FILES = ['agent-director', 'client.tgz', 'agent-director-admin', 'install.sh']
const CANDIDATE_OVERLAY = 'docker/ad-candidate-overlay.sh'
const CANDIDATE_CLIENT = 'tests/integration/fixtures/install-candidate-client.sh'
const CANDIDATE_CLIENT_CALL = 'gosu testuser bash /tests/integration/fixtures/install-candidate-client.sh /test-repo/node_modules/claude-slack-channel-bots'
function fileDigest(path: string): string {
  try {
    if (!lstatSync(path).isFile()) throw new Error('not a regular file')
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch { throw new Error('AD candidate input missing, unreadable or not a regular file') }
}
function validateCandidate(candidate: Candidate): void {
  if (!candidate || Object.keys(candidate).sort().join(',') !== 'buildNonce,clientFixtureSha256,files,overlaySha256,sourceDir'
    || typeof candidate.sourceDir !== 'string' || !isAbsolute(candidate.sourceDir) || /[\x00-\x1f\x7f]/.test(candidate.sourceDir)
    || typeof candidate.buildNonce !== 'string' || candidate.buildNonce.length !== 32 || !/^[a-f0-9]{32}$/.test(candidate.buildNonce)
    || !candidate.files || typeof candidate.files !== 'object' || Array.isArray(candidate.files)
    || !Object.hasOwn(candidate.files, 'agent-director') || !Object.hasOwn(candidate.files, 'client.tgz')
    || Object.keys(candidate.files).some(name => !CANDIDATE_FILES.includes(name))
    || [candidate.overlaySha256, candidate.clientFixtureSha256, ...Object.values(candidate.files)].some(value => typeof value !== 'string' || value.length !== 64 || !/^[a-f0-9]{64}$/.test(value))) throw new Error('Invalid AD candidate manifest')
}
/** Hash trusted executable input without ever executing it on the host. */
export function snapshotCandidate(tree: string, sourceDir: string, buildNonce = randomBytes(16).toString('hex')): Candidate {
  if (!isAbsolute(sourceDir) || /[\x00-\x1f\x7f]/.test(sourceDir)) throw new Error('AD candidate dist needs an absolute directory path')
  const files: Record<string, string> = {}
  for (const name of CANDIDATE_FILES) {
    if (name === 'agent-director-admin' || name === 'install.sh') {
      try { lstatSync(join(sourceDir, name)) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw new Error('AD candidate optional input unreadable')
      }
    }
    files[name] = fileDigest(join(sourceDir, name))
  }
  const candidate = { sourceDir, files, overlaySha256: fileDigest(join(tree, CANDIDATE_OVERLAY)), clientFixtureSha256: fileDigest(join(tree, CANDIDATE_CLIENT)), buildNonce }
  validateCandidate(candidate)
  return candidate
}
/** Compare the manifest to retained copies; explicit merge needs no source dist. */
export function verifyCandidateContexts(tree: string, output: string, candidate?: Candidate): void {
  if (candidate === undefined) {
    if (['lane', 'heavy'].some(image => existsSync(join(output, image, 'ad-candidate')))) throw new Error('Recorded AD candidate manifest missing')
    return
  }
  validateCandidate(candidate)
  for (const image of ['lane', 'heavy']) {
    const ctx = join(output, image), dist = join(ctx, 'ad-candidate')
    const rebuilt = { ...snapshotCandidate(tree, dist, candidate.buildNonce), sourceDir: candidate.sourceDir }
    if (JSON.stringify(rebuilt) !== JSON.stringify(candidate)
      || JSON.stringify(readdirSync(dist).sort()) !== JSON.stringify(Object.keys(candidate.files).sort())
      || fileDigest(join(ctx, CANDIDATE_OVERLAY)) !== candidate.overlaySha256
      || fileDigest(join(ctx, CANDIDATE_CLIENT)) !== candidate.clientFixtureSha256) throw new Error('Recorded AD candidate inputs changed')
  }
}
function stageCandidate(tree: string, ctx: string, candidate: Candidate, heavy: boolean): void {
  validateCandidate(candidate)
  mkdirSync(join(ctx, 'ad-candidate'))
  for (const [name, digest] of Object.entries(candidate.files)) {
    const source = join(candidate.sourceDir, name), target = join(ctx, 'ad-candidate', name)
    if (fileDigest(source) !== digest) throw new Error('AD candidate dist changed during preparation')
    copyFileSync(source, target)
    if (fileDigest(target) !== digest) throw new Error('AD candidate dist changed during preparation')
  }
  copyFileSync(join(tree, CANDIDATE_OVERLAY), join(ctx, CANDIDATE_OVERLAY))
  if (fileDigest(join(ctx, CANDIDATE_OVERLAY)) !== candidate.overlaySha256 || fileDigest(join(ctx, CANDIDATE_CLIENT)) !== candidate.clientFixtureSha256) throw new Error('AD candidate helper changed during preparation')
  if (heavy) {
    const path = join(ctx, 'docker/real-agent-job.sh'), original = readFileSync(path, 'utf8')
    if (original.includes(CANDIDATE_CLIENT_CALL)) throw new Error('AD candidate runtime client recipe drift')
    const pattern = /^gosu testuser bun install \/tmp\/package\.tgz > \/tmp\/real-agent-install\.log 2>&1$/m
    const install = original.match(pattern)?.[0] ?? ''
    writeFileSync(path, once(original, pattern, `${install}\n${CANDIDATE_CLIENT_CALL}`))
  }
}
function candidateLayer(candidate: Candidate, key: string): string {
  validateCandidate(candidate)
  if (!/^[a-z0-9-]+$/.test(key)) throw new Error('Invalid AD candidate build key')
  const checks = [[candidate.overlaySha256, '/tmp/sched-ad-candidate-overlay.sh'], ...Object.entries(candidate.files).map(([name, digest]) => [digest, `/tmp/sched-ad-candidate/${name}`])]
  const recorded = [['binary_sha256', candidate.files['agent-director']], ['client_tarball_sha256', candidate.files['client.tgz']],
    ...(candidate.files['agent-director-admin'] ? [['admin_sha256', candidate.files['agent-director-admin']]] : []),
    ...(candidate.files['install.sh'] ? [['installer_sha256', candidate.files['install.sh']]] : [])]
  const jq = ['.candidate_overlay == true', ...recorded.map(([field, digest]) => `.${field} == "${digest}"`)].join(' and ')
  return `\nCOPY docker/ad-candidate-overlay.sh /tmp/sched-ad-candidate-overlay.sh
COPY ad-candidate /tmp/sched-ad-candidate
RUN printf '%s\\n' ${checks.map(([digest, path]) => `'${digest}  ${path}'`).join(' ')} | sha256sum --check \\
    && CSCB_SCHED_CANDIDATE_BUILD=${candidate.buildNonce}-${key} bash /tmp/sched-ad-candidate-overlay.sh /tmp/sched-ad-candidate \\
    && jq -e '${jq}' /opt/agent-director/client/release.json \\
    && rm -rf /tmp/sched-ad-candidate /tmp/sched-ad-candidate-overlay.sh
`
}

/** Children get a fresh pack HOME and tools only. No caller credentials/config. */
export function preparationEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, TMPDIR: home, npm_config_cache: join(home, 'npm-cache'), npm_config_userconfig: join(home, 'empty-user.npmrc'), npm_config_globalconfig: join(home, 'empty-global.npmrc') }
}
export function command(argv: string[], cwd: string, env: NodeJS.ProcessEnv, input?: Buffer): Buffer {
  const result = spawnSync(argv[0]!, argv.slice(1), { cwd, env, input, maxBuffer: 128 * 1024 ** 2, timeout: 120_000 })
  // Do not echo a child's output or argv: this includes npm and scheduler diagnostics.
  if (result.error || result.status !== 0) throw new Error(`${argv[0]} ${argv[1] ?? ''} failed (exit ${result.status ?? 'unknown'})`)
  return result.stdout
}
export function archiveCommit(repo: string, commit: string, output: string): string {
  const tree = join(output, 'tree'), home = join(output, 'prepare-home')
  mkdirSync(tree, { recursive: true }); mkdirSync(home, { recursive: true, mode: 0o700 })
  const env = preparationEnv(home)
  const actual = command(['git', '-C', repo, 'rev-parse', '--verify', `${commit}^{commit}`], repo, env).toString().trim()
  if (actual !== commit) throw new Error('COMMIT does not identify the requested commit')
  const archive = command(['git', '-C', repo, 'archive', '--format=tar', commit], repo, env)
  writeFileSync(join(output, 'commit.tar'), archive, { mode: 0o600 })
  command(['tar', '-x', '-C', tree], repo, env, archive)
  return tree
}
function once(text: string, pattern: RegExp, replacement: string): string {
  if ([...text.matchAll(new RegExp(pattern.source, 'gm'))].length !== 1) throw new Error(`Docker/harness recipe drift at ${pattern.source}`)
  return text.replace(pattern, () => replacement)
}
function shell(strings: TemplateStringsArray): string { return strings.raw[0]!.replaceAll('@{', '${').trimEnd() }
function instructions(text: string): string { return text.replace(/^[ \t]*#.*\n/gm, '') }

/** Adapt host build plumbing; preserve COMMIT's layers and release pins.
 * The 0.10.0 binary has a kit digest because its release has no sums asset. */
export function baseDockerfile(source: string): string {
  let base = instructions(source)
  if (base.match(/^ARG AD_PREV_VERSION=.*$/gm)?.join('\n') !== 'ARG AD_PREV_VERSION=0.10.0') throw new Error('AD_PREV_VERSION needs a reviewed binary digest pin')
  base = once(base, /^FROM ubuntu:22.04 AS agent-director-install\n/m, '')
  base = once(base, /^RUN --mount=type=secret,id=gh_token[\s\S]*?(?=\n\n)/m, shell`RUN set -eu; \
    d="/opt/agent-director-@{AD_PREV_VERSION}/bin"; mkdir -p "$d"; \
    curl -fsSL "https://github.com/gabemahoney/agent-director/releases/download/v@{AD_PREV_VERSION}/agent-director-linux-amd64" -o "$d/agent-director"; \
    printf '%s  %s\n' 'a64c84133cee4a7f981c6967645fbbdd3bcf7979adc6e8a772bad33362493540' "$d/agent-director" | sha256sum --check --status; \
    chmod 0755 "$d/agent-director"; \
    "$d/agent-director" version | jq -e --arg v "@{AD_PREV_VERSION}" '.version == $v'`)
  base = once(base, /^RUN --mount=type=bind,from=agent-director-install,target=\/mnt\/agent-director-install \\\n    set -eu; \\/m, 'RUN set -eu; \\')
  base = once(base, /    INSTALL_CTX=\/mnt\/agent-director-install; \\/m, shell`    INSTALL_CTX=$(mktemp -d); \
    curl -fsSL "https://raw.githubusercontent.com/gabemahoney/agent-director/v@{AD_VERSION}/skills/install-agent-director/install.sh" -o "@{INSTALL_CTX}/install.sh"; \
`)
  base = once(base, /        echo "ERROR: the agent-director-install build context is missing[^\n]+/m,
    '        echo "ERROR: public agent-director installer download is missing" >&2; \\')
  base = base.replace('install.sh in the agent-director-install build context', 'downloaded install.sh')
  // Classic scheduler builds do not support COPY --chmod. Permissions below
  // are restored explicitly after upload, including the base's checker.
  base = base.replace(/COPY --chmod=0755 /g, 'COPY ')
  base = once(base, /^COPY docker\/ad-client-check\.sh \/opt\/agent-director\/check\/ad-client-check\.sh\n\n/m,
    'COPY docker/ad-client-check.sh /opt/agent-director/check/ad-client-check.sh\n\nRUN chmod 0755 /opt/agent-director/check/ad-client-check.sh\n')
  base = once(base, /^    gosu \\/m, '    gosu tini \\')
  if (/--mount=|--build-context|CSCB_AD_SRC_DIR|gh_token|GH_TOKEN/.test(base)) throw new Error('Generated Dockerfile still needs host build inputs')
  return base
}

/** Put the committed /ci task ceiling on the test subtree, not the scheduler's root cap. */
export function pidBoundEntrypoint(source: string): string {
  return once(source, /    echo \+cpu > "\$\{root\}\/cgroup.subtree_control"/m, shell`    echo +cpu > "@{root}/cgroup.subtree_control"
    if [[ -n "@{SCHED_PIDS_LIMIT:-}" ]]; then
        if ! { echo +pids > "@{root}/cgroup.subtree_control" && echo "@{SCHED_PIDS_LIMIT}" > "@{root}/shard/pids.max"; }; then
            echo 'SCHED-LANES FAIL: cannot apply test subtree pids.max' >&2
            return 1
        fi
    fi`)
}
export function imageDockerfile(base: string, lane: string, heavy: string | null, commit: string, candidate?: Candidate, buildKey = 'context'): string {
  const layer = (text: string) => instructions(text).replace(/^FROM .*\n/m, '').replace(/^ENTRYPOINT .*\n?/gm, '').replace(/COPY --chmod=0755 /g, 'COPY ')
  let result = baseDockerfile(base) + (candidate ? candidateLayer(candidate, buildKey) : '') + '\n' + layer(lane)
  if (heavy !== null) result += '\n' + once(layer(heavy), /RUN useradd -m -s \/bin\/bash testuser &&/m, 'RUN')
  else result += '\nCOPY package.tgz /tmp/package.tgz\n'
  return result + `
COPY kit /opt/sched-lanes
RUN chmod -R a+rX /tests /test-repo /opt/sched-lanes /opt/cscb-ci /opt/agent-director/check /usr/local/bin/entrypoint.sh \\
    && chmod 0644 /tmp/package.tgz \\
    && cd /test-repo && gosu testuser bun install /tmp/package.tgz && gosu testuser bun install /tmp/package.tgz
LABEL org.opencontainers.image.revision="${commit}"
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/bash", "/opt/sched-lanes/entry-${heavy === null ? 'lane' : 'heavy'}.sh"]
`
}
export function treeDigest(root: string): string {
  const hash = createHash('sha256')
  const visit = (dir: string, prefix = '') => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), rel = `${prefix}${name}`, stat = lstatSync(path)
      if (stat.isSymbolicLink()) throw new Error('Context/archive contains a symlink')
      if (stat.isDirectory()) visit(path, `${rel}/`)
      else if (stat.isFile()) { hash.update(`${rel}\0${stat.mode & 0o777}\0${stat.size}\0`); hash.update(readFileSync(path)); hash.update('\0') }
      else throw new Error('Context/archive contains a non-regular file')
    }
  }
  visit(root); return hash.digest('hex')
}

// The native package pins and verifier live together in the archived installer.
const CODEX_INSTALLER = 'docker/install-real-codex.sh'
function codexInstallerBytes(root: string): Buffer {
  const path = join(root, CODEX_INSTALLER)
  if (!lstatSync(path).isFile()) throw new Error('Invalid Codex installer')
  const bytes = readFileSync(path)
  if (!bytes.length) throw new Error('Invalid Codex installer')
  return bytes
}
export function stageCodexInstaller(tree: string, context: string): void {
  const target = join(context, CODEX_INSTALLER)
  writeFileSync(target, codexInstallerBytes(tree), { flag: 'wx' })
  chmodSync(target, 0o644)
}
export function checkCodexInstaller(tree: string, context: string): void {
  if (!codexInstallerBytes(tree).equals(codexInstallerBytes(context))) throw new Error('Codex installer differs from archive')
}

/** Stage only inputs requested by this commit's recipe; old archives stay old. */
export function stageUbuntuAptHelper(tree: string, context: string, base: string): void {
  const helper = 'docker/ubuntu-apt-install.sh'
  if (!instructions(base).split('\n').some(line => line.trim() === `COPY ${helper} /opt/cscb-ci/ubuntu-apt-install.sh`)) return
  const source = join(tree, helper), target = join(context, helper)
  if (!existsSync(source) || !lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) throw new Error(`Missing/linked ${helper}`)
  mkdirSync(join(context, 'docker'), { recursive: true })
  copyFileSync(source, target)
  chmodSync(target, 0o644)
}
export function prepareContexts(tree: string, output: string, plan: Plan): Record<string, string> {
  const home = join(output, 'prepare-home'), pack = join(output, 'pack')
  mkdirSync(pack)
  const packed = JSON.parse(command(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', pack], tree, preparationEnv(home)).toString()) as { filename: string }[]
  if (packed.length !== 1 || !/^[a-z0-9.-]+\.tgz$/.test(packed[0]!.filename)) throw new Error('npm pack produced no single package')
  const base = readFileSync(join(tree, 'docker/Dockerfile.test.base'), 'utf8')
  const lane = readFileSync(join(tree, 'docker/Dockerfile.test'), 'utf8')
  const hashes: Record<string, string> = {}
  for (const image of ['lane', 'heavy']) {
    const ctx = join(output, image), kit = join(ctx, 'kit')
    mkdirSync(kit, { recursive: true })
    for (const path of ['tests', 'testplans']) cpSync(join(tree, path), join(ctx, path), { recursive: true })
    mkdirSync(join(ctx, 'docker'))
    stageUbuntuAptHelper(tree, ctx, base)
    stageCodexInstaller(tree, ctx)
    for (const file of ['ad-client-check.sh', 'install-real-agents.sh', 'real-agent-job.sh', 'real-agent-codex-job.sh']) copyFileSync(join(tree, 'docker', file), join(ctx, 'docker', file))
    writeFileSync(join(ctx, 'docker/entrypoint.sh'), pidBoundEntrypoint(readFileSync(join(tree, 'docker/entrypoint.sh'), 'utf8')))
    copyFileSync(join(pack, packed[0]!.filename), join(ctx, 'package.tgz'))
    for (const file of ['common.sh', 'entry-lane.sh', 'lane-report.sh', 'entry-heavy.sh']) {
      const source = join(import.meta.dir, 'template', file), target = join(kit, file)
      if (file === 'entry-heavy.sh') {
        const entry = readFileSync(source, 'utf8')
        const selectedHeavy = image === 'heavy' && plan.selection !== undefined && selectedJobs(plan).some(job => job.part === 'heavy' && job.matrix)
        // Keep full-run and lane contexts byte-identical to the original kit.
        writeFileSync(target, selectedHeavy ? entry : once(entry, /^# BEGIN SELECTED_HEAVY_DEADLINE\n[\s\S]*?^# END SELECTED_HEAVY_DEADLINE\n/m, 'bash "$script" "$@" || rc=$?\n'))
      } else copyFileSync(source, target)
      chmodSync(target, 0o755)
    }
    if (plan.candidate) stageCandidate(tree, ctx, plan.candidate, image === 'heavy')
    const heavy = image === 'heavy' ? readFileSync(join(tree, 'docker/Dockerfile.real-agent'), 'utf8') : null
    const dockerfile = imageDockerfile(base, lane, heavy, plan.commit, plan.candidate, image)
    writeFileSync(join(ctx, 'Dockerfile'), dockerfile)
    const catalog = [...plan.jobs, ...(plan.selection ? selectedJobs(plan) : [])]
    for (const job of catalog.filter(j => j.executor === 'scheduler' && (j.matrix ? 'heavy' : 'lane') === image)) {
      // Full commit + part cannot fit jobsched's 40-character name limit.
      const jobDockerfile = plan.candidate ? imageDockerfile(base, lane, heavy, plan.commit, plan.candidate, job.key) : dockerfile
      writeFileSync(join(ctx, `Dockerfile.${job.key}`), `${jobDockerfile}\nLABEL cscb.sched-lanes.part="${job.key}"\n`)
    }
    hashes[image] = treeDigest(ctx)
  }
  if (plan.candidate) verifyCandidateContexts(tree, output, plan.candidate)
  return hashes
}
