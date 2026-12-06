import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plan } from './plan.ts'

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
  base = once(base, /^ARG AD_CLIENT_VERSION=/m, 'RUN chmod 0755 /opt/agent-director/check/ad-client-check.sh\nARG AD_CLIENT_VERSION=')
  base = once(base, /^ENV DEBIAN_FRONTEND=noninteractive/m, shell`ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i -E 's#http://(archive|security)\.ubuntu\.com/ubuntu/?#http://mirrors.mit.edu/ubuntu/#g' /etc/apt/sources.list \
    && printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries`)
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
export function imageDockerfile(base: string, lane: string, heavy: string | null, commit: string): string {
  const layer = (text: string) => instructions(text).replace(/^FROM .*\n/m, '').replace(/^ENTRYPOINT .*\n?/gm, '').replace(/COPY --chmod=0755 /g, 'COPY ')
  let result = baseDockerfile(base) + '\n' + layer(lane)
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
    for (const file of ['ad-client-check.sh', 'install-real-agents.sh', 'install-real-codex.sh', 'real-agent-job.sh', 'real-agent-codex-job.sh']) copyFileSync(join(tree, 'docker', file), join(ctx, 'docker', file))
    writeFileSync(join(ctx, 'docker/entrypoint.sh'), pidBoundEntrypoint(readFileSync(join(tree, 'docker/entrypoint.sh'), 'utf8')))
    copyFileSync(join(pack, packed[0]!.filename), join(ctx, 'package.tgz'))
    for (const file of ['common.sh', 'entry-lane.sh', 'lane-report.sh', 'entry-heavy.sh']) {
      copyFileSync(join(import.meta.dir, 'template', file), join(kit, file)); chmodSync(join(kit, file), 0o755)
    }
    const dockerfile = imageDockerfile(base, lane, image === 'heavy' ? readFileSync(join(tree, 'docker/Dockerfile.real-agent'), 'utf8') : null, plan.commit)
    writeFileSync(join(ctx, 'Dockerfile'), dockerfile)
    for (const job of plan.jobs.filter(j => j.executor === 'scheduler' && (j.matrix ? 'heavy' : 'lane') === image)) {
      // Full commit + part cannot fit jobsched's 40-character name limit.
      writeFileSync(join(ctx, `Dockerfile.${job.key}`), `${dockerfile}\nLABEL cscb.sched-lanes.part="${job.key}"\n`)
    }
    hashes[image] = treeDigest(ctx)
  }
  return hashes
}
