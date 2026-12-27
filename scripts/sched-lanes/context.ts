import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, lstatSync, realpathSync, writeFileSync, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { readStrictNames, UNSAFE_ENTRY_REASON } from '../codex-login.ts'
import { refuseLoginInBuildInputs } from '../../ci-live/lib/codex-auth.ts'
import { CODEX_AUTH_PROOF, CODEX_LOGIN_HELPERS } from './collab-proof.ts'
import { selectedJobs, type Candidate, type Plan } from './plan.ts'

/** Check the host's configured login before switching to a clean pack HOME.
 * Matrix callers can supply the same environment used for admission. */
export function requireSeparateInputs(env: NodeJS.ProcessEnv, ...roots: string[]) {
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'))
  if (!home) return
  const check = refuseLoginInBuildInputs(home, roots)
  if (!check.ok) throw new Error(check.reason)
}

export function strictNames(dir: string): string[] {
  const result = readStrictNames(dir)
  if (!result.ok) throw new Error(result.reason)
  return result.names
}

/** O_NOFOLLOW on a leaf does not protect an aliased parent. */
export function requireOwnedDirectory(dir: string, create = false): void {
  try {
    if (create && !lstatSync(dir, { throwIfNoEntry: false })) {
      if (realpathSync.native(dirname(dir)) !== resolve(dirname(dir))) throw new Error()
      mkdirSync(dir, { mode: 0o700 })
    }
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || stat.uid !== process.getuid!() || realpathSync.native(dir) !== resolve(dir)) throw new Error()
  } catch { throw new Error(UNSAFE_ENTRY_REASON) }
}

/** Validate every named input before starting the first copy or digest.
 * Also reject links in parent components, which O_NOFOLLOW alone misses. */
export function requireInputFiles(env: NodeJS.ProcessEnv, paths: string[]): void {
  requireSeparateInputs(env, ...paths)
  for (const path of paths) {
    const file = lstatSync(path)
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid!() || realpathSync.native(dirname(path)) !== resolve(dirname(path))) {
      throw new Error('Context/archive contains a non-regular file')
    }
  }
}

/** Source and evidence reads use the checked descriptor, never a second
 * open of the pathname. Copy through Linux procfs to preserve modes and
 * keep large archives and logs out of memory. */
export function openCheckedFile(path: string): number {
  let fd: number | undefined
  try {
    if (realpathSync.native(dirname(path)) !== resolve(dirname(path))) throw new Error(UNSAFE_ENTRY_REASON)
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid!()) throw new Error(UNSAFE_ENTRY_REASON)
    return fd
  } catch {
    if (fd !== undefined) closeSync(fd)
    throw new Error(UNSAFE_ENTRY_REASON)
  }
}
export function readCheckedFile(path: string): Buffer {
  const fd = openCheckedFile(path)
  try { return readFileSync(fd) } finally { closeSync(fd) }
}
export function copyCheckedFile(source: string, target: string): void {
  const fd = openCheckedFile(source)
  try { copyFileSync(`/proc/self/fd/${fd}`, target, constants.COPYFILE_EXCL) }
  finally { closeSync(fd) }
}

const CANDIDATE_FILES = ['agent-director', 'client.tgz', 'agent-director-admin', 'install.sh']
const CANDIDATE_OVERLAY = 'docker/ad-candidate-overlay.sh'
const CANDIDATE_CLIENT = 'tests/integration/fixtures/install-candidate-client.sh'
const CANDIDATE_CLIENT_CALL = 'gosu testuser bash /tests/integration/fixtures/install-candidate-client.sh /test-repo/node_modules/claude-slack-channel-bots'
function fileDigest(path: string): string {
  try {
    return createHash('sha256').update(readCheckedFile(path)).digest('hex')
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
  requireSeparateInputs(process.env, tree, sourceDir, join(tree, CANDIDATE_OVERLAY), join(tree, CANDIDATE_CLIENT))
  const paths: string[] = []
  for (const name of CANDIDATE_FILES) {
    if (name === 'agent-director-admin' || name === 'install.sh') {
      try { lstatSync(join(sourceDir, name)) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw new Error('AD candidate optional input unreadable')
      }
    }
    paths.push(name)
  }
  const inputs = [...paths.map(name => join(sourceDir, name)), join(tree, CANDIDATE_OVERLAY), join(tree, CANDIDATE_CLIENT)]
  requireSeparateInputs(process.env, ...inputs)
  try { requireInputFiles(process.env, inputs) }
  catch { throw new Error('AD candidate input missing, unreadable or not a regular file') }
  const files = Object.fromEntries(paths.map(name => [name, fileDigest(join(sourceDir, name))]))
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
    requireSeparateInputs(process.env, ctx, join(ctx, CANDIDATE_OVERLAY), join(ctx, CANDIDATE_CLIENT))
    const rebuilt = { ...snapshotCandidate(tree, dist, candidate.buildNonce), sourceDir: candidate.sourceDir }
    if (JSON.stringify(rebuilt) !== JSON.stringify(candidate)
      || JSON.stringify(strictNames(dist).sort()) !== JSON.stringify(Object.keys(candidate.files).sort())
      || fileDigest(join(ctx, CANDIDATE_OVERLAY)) !== candidate.overlaySha256
      || fileDigest(join(ctx, CANDIDATE_CLIENT)) !== candidate.clientFixtureSha256) throw new Error('Recorded AD candidate inputs changed')
  }
}
function stageCandidate(tree: string, ctx: string, candidate: Candidate, heavy: boolean): void {
  validateCandidate(candidate)
  requireSeparateInputs(process.env, tree, ctx, candidate.sourceDir)
  mkdirSync(join(ctx, 'ad-candidate'))
  for (const [name, digest] of Object.entries(candidate.files)) {
    const source = join(candidate.sourceDir, name), target = join(ctx, 'ad-candidate', name)
    if (fileDigest(source) !== digest) throw new Error('AD candidate dist changed during preparation')
    copyCheckedFile(source, target)
    if (fileDigest(target) !== digest) throw new Error('AD candidate dist changed during preparation')
  }
  copyCheckedFile(join(tree, CANDIDATE_OVERLAY), join(ctx, CANDIDATE_OVERLAY))
  if (fileDigest(join(ctx, CANDIDATE_OVERLAY)) !== candidate.overlaySha256 || fileDigest(join(ctx, CANDIDATE_CLIENT)) !== candidate.clientFixtureSha256) throw new Error('AD candidate helper changed during preparation')
  if (heavy) {
    const path = join(ctx, 'docker/real-agent-job.sh'), original = readCheckedFile(path).toString('utf8')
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
export function command(argv: string[], cwd: string, env: NodeJS.ProcessEnv, input?: Buffer, output?: number): Buffer {
  const result = spawnSync(argv[0]!, argv.slice(1), { cwd, env, input, maxBuffer: 128 * 1024 ** 2, timeout: 120_000,
    stdio: ['pipe', output ?? 'pipe', 'pipe'] })
  // Do not echo a child's output or argv: this includes npm and scheduler diagnostics.
  if (result.error || result.status !== 0) throw new Error(`${argv[0]} ${argv[1] ?? ''} failed (exit ${result.status ?? 'unknown'})`)
  return result.stdout ?? Buffer.alloc(0)
}
export function archiveCommit(repo: string, commit: string, output: string): string {
  requireSeparateInputs(process.env, repo, output)
  const tree = join(output, 'tree'), home = join(output, 'prepare-home')
  mkdirSync(tree, { recursive: true }); mkdirSync(home, { recursive: true, mode: 0o700 })
  const env = preparationEnv(home)
  const actual = command(['git', '-C', repo, 'rev-parse', '--verify', `${commit}^{commit}`], repo, env).toString().trim()
  if (actual !== commit) throw new Error('COMMIT does not identify the requested commit')
  // Source archives can exceed the diagnostic capture bound. Stream identical
  // Git bytes into our exclusive scratch file; keep the command's stderr and
  // timeout bounds, and never buffer the archive in the test/driver process.
  const archive = join(output, 'commit.tar')
  const fd = openSync(archive, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { command(['git', '-C', repo, 'archive', '--format=tar', commit], repo, env, undefined, fd) }
  finally { closeSync(fd) }
  command(['tar', '-x', '-f', archive, '-C', tree], repo, env)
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
/** Finish the metadata walk before hashing or copying the first file. */
export function inventory(root: string, exclude: readonly string[] = []) {
  const files: { path: string; rel: string; stat: Stats }[] = []
  if (!lstatSync(root).isDirectory()) throw new Error('Context/archive contains a non-regular file')
  const visit = (dir: string, prefix = '') => {
    for (const name of strictNames(dir).sort()) {
      if (exclude.includes(name)) continue
      const path = join(dir, name), rel = `${prefix}${name}`, stat = lstatSync(path)
      if (stat.isSymbolicLink()) throw new Error('Context/archive contains a symlink')
      if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!())) throw new Error('Context/archive contains a non-regular file')
      files.push({ path, rel, stat })
      if (stat.isDirectory()) visit(path, `${rel}/`)
    }
  }
  visit(root)
  return files
}
function digest(files: ReturnType<typeof inventory>): string {
  // Domain separation invalidates older, file-only proofs even on flat trees.
  const hash = createHash('sha256').update('cscb-tree-v2\0')
  for (const { path, rel, stat } of files) {
    const directory = stat.isDirectory()
    hash.update(`${directory ? 'd' : 'f'}\0${rel}\0${stat.mode & 0o777}\0`)
    if (!directory) {
      hash.update(`${stat.size}\0`)
      hash.update(readCheckedFile(path))
      hash.update('\0')
    }
  }
  return hash.digest('hex')
}

/** A saved key must never select a filesystem path. Validate both complete
 * inventories before hashing either one, including candidate-free resumes. */
export function verifyContexts(output: string, contexts: Record<string, string>): void {
  const names = ['lane', 'heavy']
  if (!contexts || typeof contexts !== 'object' || Object.keys(contexts).length !== names.length ||
      names.some(name => !Object.hasOwn(contexts, name) || typeof contexts[name] !== 'string' || !/^[a-f0-9]{64}$/.test(contexts[name]))) {
    throw new Error('Recorded tree/context changed')
  }
  const roots = names.map(name => join(output, name))
  requireSeparateInputs(process.env, ...roots)
  const entries = roots.map(root => {
    requireOwnedDirectory(root)
    const files = inventory(root)
    if (files.some(file => LOGIN_ENTRIES.includes(basename(file.rel)))) throw new Error('Recorded tree/context changed')
    return files
  })
  for (const [i, name] of names.entries()) {
    if (digest(entries[i]!) !== contexts[name]) throw new Error('Recorded tree/context changed')
  }
}
/** Already scanned collab1 evidence must not inspect a released login again,
 * even to check build metadata. All build and archive digests use the guard. */
export function treeDigest(root: string, purpose: 'build' | 'scanned-evidence' = 'build'): string {
  if (purpose === 'build') requireSeparateInputs(process.env, root)
  return digest(inventory(root))
}
export function copyCheckedTree(root: string, dest: string, exclude: readonly string[] = []): void {
  const entries = inventory(root, exclude)
  mkdirSync(dest, { mode: lstatSync(root).mode & 0o777 })
  for (const { path, rel, stat } of entries) {
    if (stat.isDirectory()) mkdirSync(join(dest, rel), { mode: stat.mode & 0o777 })
    else copyCheckedFile(path, join(dest, rel))
  }
}

// The native package pins and verifier live together in the archived installer.
const CODEX_INSTALLER = 'docker/install-real-codex.sh'
export const BASE_SCRIPTS = ['ad-client-check.sh', 'install-real-agents.sh']
const APT_HELPER = 'docker/ubuntu-apt-install.sh'

/** The old base recipe has no apt helper. Validate it when present before
 * reading the recipe, then require it if the recipe names it. */
export function checkBaseInputs(tree: string): void {
  const installer = join(tree, CODEX_INSTALLER), apt = join(tree, APT_HELPER)
  const files = [join(tree, 'docker/Dockerfile.test.base'), installer, apt, ...BASE_SCRIPTS.map(name => join(tree, 'docker', name))]
  requireSeparateInputs(process.env, tree, ...files)
  const info = lstatSync(installer)
  if (!info.isFile() || !info.size || info.nlink !== 1) throw new Error('Invalid Codex installer')
  requireInputFiles(process.env, files.filter(path => path !== apt || existsSync(apt)))
}
export function readBaseRecipe(tree: string): string {
  const base = readCheckedFile(join(tree, 'docker/Dockerfile.test.base')).toString()
  if (usesAptHelper(base) && !existsSync(join(tree, APT_HELPER))) throw new Error(`Missing/linked ${APT_HELPER}`)
  return base
}
function codexInstallerBytes(root: string): Buffer {
  const path = join(root, CODEX_INSTALLER)
  if (!lstatSync(path).isFile()) throw new Error('Invalid Codex installer')
  const bytes = readCheckedFile(path)
  if (!bytes.length) throw new Error('Invalid Codex installer')
  return bytes
}
export function stageCodexInstaller(tree: string, context: string): void {
  requireSeparateInputs(process.env, tree, context, join(tree, CODEX_INSTALLER))
  const target = join(context, CODEX_INSTALLER)
  writeFileSync(target, codexInstallerBytes(tree), { flag: 'wx' })
  chmodSync(target, 0o644)
}
export function checkCodexInstaller(tree: string, context: string): void {
  requireSeparateInputs(process.env, tree, context)
  if (!codexInstallerBytes(tree).equals(codexInstallerBytes(context))) throw new Error('Codex installer differs from archive')
}

export { CODEX_LOGIN_HELPERS } from './collab-proof.ts'
export function stageCodexLoginHelpers(tree: string, context: string, env = process.env): void {
  requireSeparateInputs(env, tree, context, join(tree, 'ci-live/lib'))
  requireInputFiles(env, CODEX_LOGIN_HELPERS.map(file => join(tree, file)))
  mkdirSync(join(context, 'ci-live/lib'), { recursive: true })
  for (const file of CODEX_LOGIN_HELPERS) {
    const source = join(tree, file), target = join(context, file)
    copyCheckedFile(source, target)
    chmodSync(target, 0o644)
  }
}

export function stageAuthProof(tree: string, context: string, env = process.env): void {
  requireSeparateInputs(env, tree, context, join(tree, 'scripts'))
  const source = join(tree, CODEX_AUTH_PROOF)
  requireInputFiles(env, [source])
  mkdirSync(join(context, 'scripts'), { recursive: true })
  copyCheckedFile(source, join(context, CODEX_AUTH_PROOF))
  chmodSync(join(context, CODEX_AUTH_PROOF), 0o644)
}

function usesAptHelper(base: string): boolean {
  return instructions(base).split('\n').some(line => line.trim() === `COPY ${APT_HELPER} /opt/cscb-ci/ubuntu-apt-install.sh`)
}
/** Stage only inputs requested by this commit's recipe; old archives stay old. */
export function stageUbuntuAptHelper(tree: string, context: string, base: string): void {
  const helper = APT_HELPER
  if (!usesAptHelper(base)) return
  requireSeparateInputs(process.env, tree, context, join(tree, helper))
  const source = join(tree, helper), target = join(context, helper)
  if (!existsSync(source) || !lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) throw new Error(`Missing/linked ${helper}`)
  mkdirSync(join(context, 'docker'), { recursive: true })
  copyCheckedFile(source, target)
  chmodSync(target, 0o644)
}
export const LOGIN_ENTRIES = ['.codex', 'auth.json', '.cscb-login', 'codex-login.lock', '.cscb-consumer']
/** Never copy a login or its runtime control files from a test tree. */
export function stageTestTree(tree: string, context: string, path: 'tests' | 'testplans', env = process.env) {
  requireSeparateInputs(env, tree, context, join(tree, path), join(context, path))
  copyCheckedTree(join(tree, path), join(context, path), LOGIN_ENTRIES)
}
const TEMPLATES = ['common.sh', 'entry-lane.sh', 'lane-report.sh', 'entry-heavy.sh']
const LANE_SCRIPTS = [...BASE_SCRIPTS, 'real-agent-job.sh', 'real-agent-codex-job.sh']

/** Check both complete trees and the individual kit inputs before importing
 * the archive, hashing either tree or running the packer. */
export function schedulerInputs(tree: string, output: string, candidateDir?: string) {
  requireSeparateInputs(process.env, tree, output, import.meta.dir,
    ...['docker', 'scripts', 'ci-live/lib', 'tests', 'testplans', 'src', 'docs', 'skills'].map(dir => join(tree, dir)),
    ...(candidateDir ? [candidateDir] : []))
  checkBaseInputs(tree)
  requireInputFiles(process.env, [
    ...TEMPLATES.map(name => join(import.meta.dir, 'template', name)),
    ...['Dockerfile.test', 'Dockerfile.real-agent', 'entrypoint.sh', ...LANE_SCRIPTS].map(name => join(tree, 'docker', name)),
  ])
  const kit = inventory(import.meta.dir), archive = inventory(tree)
  return {
    hashes: () => ({ kitHash: digest(kit), treeHash: digest(archive) }),
    prepare: (plan: Plan) => stageContexts(tree, output, plan),
  }
}
export function prepareContexts(tree: string, output: string, plan: Plan): Record<string, string> {
  return schedulerInputs(tree, output, plan.candidate?.sourceDir).prepare(plan)
}
function stageContexts(tree: string, output: string, plan: Plan): Record<string, string> {
  const base = readBaseRecipe(tree)
  const lane = readCheckedFile(join(tree, 'docker/Dockerfile.test')).toString()
  const heavyRecipe = readCheckedFile(join(tree, 'docker/Dockerfile.real-agent')).toString()
  if (lane.includes('ci-live/lib/codex-login-bridge.ts')) requireInputFiles(process.env, CODEX_LOGIN_HELPERS.map(file => join(tree, file)))
  if (heavyRecipe.includes(CODEX_AUTH_PROOF)) requireInputFiles(process.env, [join(tree, CODEX_AUTH_PROOF)])
  if (plan.candidate) {
    const candidate = plan.candidate
    validateCandidate(candidate)
    requireInputFiles(process.env, Object.keys(candidate.files).map(name => join(candidate.sourceDir, name)))
  }
  const home = join(output, 'prepare-home'), pack = join(output, 'pack')
  mkdirSync(pack)
  const packed = JSON.parse(command(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', pack], tree, preparationEnv(home)).toString()) as { filename: string }[]
  if (packed.length !== 1 || !/^[a-z0-9.-]+\.tgz$/.test(packed[0]!.filename)) throw new Error('npm pack produced no single package')
  const hashes: Record<string, string> = {}
  for (const image of ['lane', 'heavy']) {
    const ctx = join(output, image), kit = join(ctx, 'kit')
    mkdirSync(kit, { recursive: true })
    for (const path of ['tests', 'testplans'] as const) stageTestTree(tree, ctx, path)
    mkdirSync(join(ctx, 'docker'))
    stageUbuntuAptHelper(tree, ctx, base)
    stageCodexInstaller(tree, ctx)
    if (lane.includes('ci-live/lib/codex-login-bridge.ts')) stageCodexLoginHelpers(tree, ctx)
    for (const file of LANE_SCRIPTS) copyCheckedFile(join(tree, 'docker', file), join(ctx, 'docker', file))
    writeFileSync(join(ctx, 'docker/entrypoint.sh'), pidBoundEntrypoint(readCheckedFile(join(tree, 'docker/entrypoint.sh')).toString()))
    copyCheckedFile(join(pack, packed[0]!.filename), join(ctx, 'package.tgz'))
    for (const file of TEMPLATES) {
      const source = join(import.meta.dir, 'template', file), target = join(kit, file)
      if (file === 'entry-heavy.sh') {
        const entry = readCheckedFile(source).toString()
        const selectedHeavy = image === 'heavy' && plan.selection !== undefined && selectedJobs(plan).some(job => job.part === 'heavy' && job.matrix)
        // Keep full-run and lane contexts byte-identical to the original kit.
        writeFileSync(target, selectedHeavy ? entry : once(entry, /^# BEGIN SELECTED_HEAVY_DEADLINE\n[\s\S]*?^# END SELECTED_HEAVY_DEADLINE\n/m, 'bash "$script" "$@" || rc=$?\n'))
      } else copyCheckedFile(source, target)
      chmodSync(target, 0o755)
    }
    if (plan.candidate) stageCandidate(tree, ctx, plan.candidate, image === 'heavy')
    const heavy = image === 'heavy' ? heavyRecipe : null
    if (heavy?.includes(CODEX_AUTH_PROOF)) stageAuthProof(tree, ctx)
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
