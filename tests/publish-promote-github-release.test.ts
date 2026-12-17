/**
 * b.41e D2: run the real promote preconditions and SR-5 steps, stopping at
 * SR-6.1, like the other publish-promote extraction harnesses. Nothing after
 * that boundary (registry polling, global installs, daemon restart) executes.
 *
 * SAFETY: the child PATH contains ONLY a scratch bin. git, gh, npm and bun
 * are recording stubs, with no forwarding to real executables. Only named
 * local file/text utilities are linked into that bin. In the missing-gh case
 * there is no gh anywhere on PATH. No ambient credentials enter the child.
 * Every spawn has a kill timeout, below Bun's default test timeout.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const REPO_ROOT = resolve(import.meta.dir, '..')
const script = readFileSync(join(REPO_ROOT, 'scripts/publish-promote.sh'), 'utf8')
const boundary = script.search(/^# SR-6\.1 — poll/m)
if (boundary < 0) throw new Error('promote harness: SR-6.1 boundary missing')
// Preserve the complete precondition/push/release prefix, not a test-written
// rendition of the step. The marker distinguishes reaching SR-6.1 from exit 0
// somewhere earlier in that prefix.
const promotePrefix = script.slice(0, boundary) + '\nprintf "reached SR-6.1\\n"\n'
const CLIENT_PIN: string = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).dependencies['agent-director']
const FINAL_VERSION = '8.7.6'
const COMMIT = 'a'.repeat(40)
const CHILD_TIMEOUT_MS = 2_000
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const RECORD = `
record() { printf '%s' "$1" >> "$CASE_ROOT/calls"; shift; printf '\\t%s' "$@" >> "$CASE_ROOT/calls"; printf '\\n' >> "$CASE_ROOT/calls"; }
`
const GIT = `${RECORD}
record git "$@"
case "$*" in
  'rev-parse --show-toplevel') printf '%s\\n' "$CASE_ROOT/repo" ;;
  'rev-parse HEAD'|'rev-parse --verify refs/tags/'*) printf '%s\\n' "$CASE_COMMIT" ;;
  'diff --name-only') ;;
  "show $CASE_COMMIT:package.json") cat "$CASE_ROOT/prepared-package.json" ;;
  "show $CASE_COMMIT:CHANGELOG.md") cat "$CASE_ROOT/prepared-CHANGELOG.md" ;;
  'remote get-url --push --all origin') cat "$CASE_ROOT/origin-push-urls" ;;
  "ls-remote $CASE_PUSH_URL refs/heads/main")
    if [ -f "$CASE_ROOT/main-pushed" ]; then printf '%s\\trefs/heads/main\\n' "$CASE_COMMIT"; fi ;;
  "ls-remote $CASE_PUSH_URL refs/tags/"*)
    if [ -f "$CASE_ROOT/tag-pushed" ]; then printf '%s\\trefs/tags/v%s\\n' "$CASE_COMMIT" "$CASE_VERSION"; fi ;;
  'push origin main') : > "$CASE_ROOT/main-pushed" ;;
  'push origin v'*) : > "$CASE_ROOT/tag-pushed" ;;
  *) printf 'unexpected git call: %s\\n' "$*" >&2; exit 97 ;;
esac
`
const NPM = `${RECORD}
record npm "$@"
case "$*" in
  "view claude-slack-channel-bots@$CASE_VERSION version")
    [ -f "$CASE_ROOT/npm-published" ] || exit 1
    printf '%s\\n' "$CASE_VERSION" ;;
  "view claude-slack-channel-bots@$CASE_VERSION dist.shasum")
    [ -f "$CASE_ROOT/npm-published" ] || exit 1
    printf '%s\\n' "$CASE_SHA1" ;;
  "publish $CASE_ROOT/package.tgz")
    if [ "$CASE_PUBLISH_FAIL" = 1 ]; then printf 'fixture publish failure\\n' >&2; exit 9; fi
    : > "$CASE_ROOT/npm-published" ;;
  *) printf 'unexpected npm call: %s\\n' "$*" >&2; exit 97 ;;
esac
`
const GH = `${RECORD}
record gh "$@"
printf '%s\\t%s\\t%s\\n' "$2" "\${GH_HOST-}" "\${GH_REPO-}" >> "$CASE_ROOT/gh-env"
case "$1 $2" in
  'release view') [ -f "$CASE_ROOT/release-exists" ] ;;
  'release create')
    shift 2
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--notes-file' ]; then cp "$2" "$CASE_ROOT/release-notes"; shift; fi
      shift
    done
    if [ "$CASE_CREATE_FAIL" = 1 ]; then printf 'fixture create failure\\n' >&2; exit 9; fi
    : > "$CASE_ROOT/release-exists" ;;
  *) printf 'unexpected gh call: %s\\n' "$*" >&2; exit 97 ;;
esac
`

function executable(bin: string, name: string, body: string): void {
  writeFileSync(join(bin, name), '#!/bin/bash\nset -euo pipefail\n' + body, { mode: 0o755 })
}

type NpmState = 'published' | 'absent' | 'publish-fails'

interface FixtureOptions {
  missingGh?: boolean
  missingSection?: boolean
  npmState?: NpmState
  originPushUrls?: readonly string[]
  githubEnv?: { GH_REPO: string; GH_HOST: string }
}

function fixture(version = FINAL_VERSION, options: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'promote-github-'))
  roots.push(root)
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  for (const dir of [bin, home, repo, join(repo, 'scripts')]) mkdirSync(dir, { recursive: true })
  // No system directory is added to PATH: even when gh is absent it cannot
  // resolve to the host's gh. These utilities do only local file/text work.
  for (const tool of ['bash', 'jq', 'node', 'awk', 'grep', 'tr', 'sha1sum', 'dirname', 'basename', 'mktemp', 'sed', 'cat', 'cp', 'rm']) {
    const source = Bun.which(tool)
    if (!source) throw new Error(`promote fixture needs local utility ${tool}`)
    symlinkSync(source, join(bin, tool))
  }
  executable(bin, 'git', GIT)
  executable(bin, 'npm', NPM)
  executable(bin, 'bun', `${RECORD}\nrecord bun "$@"\nexit 97\n`)
  if (!options.missingGh) executable(bin, 'gh', GH)
  const target = join(repo, 'scripts/publish-promote.sh')
  writeFileSync(target, promotePrefix)
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'claude-slack-channel-bots', version, dependencies: { 'agent-director': CLIENT_PIN } }))
  const section = `## ${version} (2026-12-17)\n\n### Fixed\n\n- Target notes with **formatting** and [a link](docs/migration.md).\n- Keep every target bullet.\n`
  // A version with this one as a prefix must not satisfy the precondition.
  writeFileSync(join(repo, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n- Future notes.\n\n' +
    (options.missingSection ? '' : section + '\n') +
    `## ${version}0 (2026-12-16)\n\n- Neighbor notes.\n\n## 1.0.0 (2026-01-01)\n\n- Old notes.\n`)
  writeFileSync(join(root, 'prepared-package.json'), readFileSync(join(repo, 'package.json')))
  writeFileSync(join(root, 'prepared-CHANGELOG.md'), readFileSync(join(repo, 'CHANGELOG.md')))
  const pushUrls = options.originPushUrls ?? ['https://github.com/fixture/never-contact.git']
  writeFileSync(join(root, 'origin-push-urls'), pushUrls.join('\n') + '\n')
  const tarball = join(root, 'package.tgz')
  const payload = 'inert prepared tarball fixture'
  writeFileSync(tarball, payload)
  const sha1 = createHash('sha1').update(payload).digest('hex')
  const manifest = join(repo, '.publish-state.json')
  const manifestBytes = JSON.stringify({ bump_kind: 'patch', next_version: version, commit_sha: COMMIT, tag_name: `v${version}`, tarball_path: tarball, tarball_sha1: sha1, smoke_passed: true })
  writeFileSync(manifest, manifestBytes)
  writeFileSync(join(root, 'calls'), '')
  // The stub exposes a version only once published. This state survives a
  // second script invocation, like the simulated remote commit/tag/release.
  if ((options.npmState ?? 'published') === 'published') writeFileSync(join(root, 'npm-published'), '')
  return {
    root, repo, manifest, manifestBytes, section, tarball,
    calls: () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map((line) => line.split('\t')),
    ghEnvs: () => readFileSync(join(root, 'gh-env'), 'utf8').trim().split('\n').map((line) => line.split('\t')),
    run(createFail = false) {
      const child = spawnSync('/bin/bash', [target], {
        cwd: repo,
        env: hostSafeChildEnv(home, {
          tools: [], pathDirs: [bin],
          extras: { TMPDIR: root, SLACK_STATE_DIR: join(home, 'state'), CASE_ROOT: root, CASE_VERSION: version, CASE_COMMIT: COMMIT, CASE_SHA1: sha1, CASE_CREATE_FAIL: createFail ? '1' : '0', CASE_PUBLISH_FAIL: options.npmState === 'publish-fails' ? '1' : '0', CASE_PUSH_URL: pushUrls[0] ?? '', GIT_CONFIG_NOSYSTEM: '1', ...options.githubEnv },
        }),
        encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
      })
      expect(child.error).toBeUndefined()
      expect(child.signal).toBeNull()
      return { code: child.status, stdout: child.stdout, stderr: child.stderr }
    },
  }
}

/** Only effect-bearing release operations, in captured invocation order. */
function releaseEffects(calls: string[][]): string[][] {
  return calls.filter((c) => (c[0] === 'git' && c[1] === 'push') || (c[0] === 'npm' && c[1] === 'publish') || (c[0] === 'gh' && c[2] === 'create'))
}

describe('SR-5.5 GitHub release (b.41e D2)', () => {
  test.each([
    ['already-published final', FINAL_VERSION, '--latest', '--prerelease', 'published'],
    ['already-published prerelease', `${FINAL_VERSION}-rc.2`, '--prerelease', '--latest', 'published'],
    ['fresh final', FINAL_VERSION, '--latest', '--prerelease', 'absent'],
  ] as const)('%s creates v%s with %s and exact version notes', (_name, version, flag, excludedFlag, npmState) => {
    const f = fixture(version, { npmState })
    const result = f.run()
    expect(result).toEqual({ code: 0, stdout: expect.stringContaining('reached SR-6.1'), stderr: '' })
    const calls = f.calls()
    const creates = calls.filter((c) => c[0] === 'gh' && c[2] === 'create')
    expect(creates).toHaveLength(1)
    const create = creates[0]!
    expect(create.slice(0, 4)).toEqual(['gh', 'release', 'create', `v${version}`])
    expect(create).toContain('--verify-tag')
    expect(create[create.indexOf('--title') + 1]).toBe(`v${version}`)
    expect(create).toContain('--notes-file')
    expect(create).toContain(flag)
    expect(create).not.toContain(excludedFlag)
    expect(releaseEffects(calls)).toEqual([
      ['git', 'push', 'origin', 'main'],
      ...(npmState === 'absent' ? [['npm', 'publish', f.tarball]] : []),
      ['git', 'push', 'origin', `v${version}`],
      create,
    ])
    expect(existsSync(join(f.root, 'npm-published'))).toBe(true)
    expect(calls.filter((c) => c[0] === 'gh' && c[2] === 'view')).toEqual([['gh', 'release', 'view', `v${version}`, '--repo', 'fixture/never-contact']])
    const notes = readFileSync(join(f.root, 'release-notes'), 'utf8')
    expect(notes).toContain(f.section.trim())
    const pair = `Install pair: claude-slack-channel-bots ${version} + agent-director ${CLIENT_PIN}`
    expect(notes.split('\n').filter((line) => line === pair)).toHaveLength(1)
    for (const other of ['Future notes.', 'Neighbor notes.', 'Old notes.']) expect(notes).not.toContain(other)
  })

  test.each(['published', 'absent'] as const)('rerun from npm %s views the existing release and does not publish, create or push twice', (npmState) => {
    const f = fixture(FINAL_VERSION, { npmState })
    expect(f.run().code).toBe(0)
    expect(f.run().code).toBe(0)
    const calls = f.calls()
    expect(calls.filter((c) => c[0] === 'gh' && c[2] === 'view')).toHaveLength(2)
    expect(calls.filter((c) => c[0] === 'gh' && c[2] === 'create')).toHaveLength(1)
    expect(calls.filter((c) => c[0] === 'git' && c[1] === 'push')).toHaveLength(2)
    expect(calls.filter((c) => c[0] === 'npm' && c[1] === 'publish')).toEqual(npmState === 'absent' ? [['npm', 'publish', f.tarball]] : [])
  })

  test.each(['published', 'absent'] as const)('create failure from npm %s exits 53 with SR-5.5 recovery and unchanged manifest after tag push', (npmState) => {
    const f = fixture(FINAL_VERSION, { npmState })
    const result = f.run(true)
    expect(result.code).toBe(53)
    expect(result.stderr).toContain('SR-5.5')
    expect(result.stderr).toMatch(/operator recovery/i)
    expect(result.stderr).not.toContain('SR-99.0 (uncaught)')
    expect(result.stdout).not.toContain('reached SR-6.1')
    expect(existsSync(join(f.root, 'tag-pushed'))).toBe(true)
    expect(existsSync(join(f.root, 'npm-published'))).toBe(true)
    expect(f.calls().filter((c) => c[0] === 'npm' && c[1] === 'publish')).toEqual(npmState === 'absent' ? [['npm', 'publish', f.tarball]] : [])
    expect(readFileSync(f.manifest, 'utf8')).toBe(f.manifestBytes)
  })

  test('npm publish failure stops before any tag push or GitHub release creation', () => {
    const f = fixture(FINAL_VERSION, { npmState: 'publish-fails' })
    const result = f.run()
    expect(result.code).toBe(51)
    expect(result.stderr).toContain('SR-5.3')
    expect(result.stderr).not.toContain('SR-99.0 (uncaught)')
    expect(result.stdout).not.toContain('reached SR-6.1')
    expect(releaseEffects(f.calls())).toEqual([
      ['git', 'push', 'origin', 'main'],
      ['npm', 'publish', f.tarball],
    ])
    expect(existsSync(join(f.root, 'npm-published'))).toBe(false)
    expect(existsSync(join(f.root, 'tag-pushed'))).toBe(false)
    expect(existsSync(join(f.root, 'release-exists'))).toBe(false)
    expect(readFileSync(f.manifest, 'utf8')).toBe(f.manifestBytes)
  })

  test.each([
    ['gh missing on PATH', { missingGh: true }, /gh/i],
    ['CHANGELOG lacks the exact version section', { missingSection: true }, /changelog/i],
  ] as const)('%s refuses with exit 1 before any push or publish', (_name, options, diagnostic) => {
    const f = fixture(FINAL_VERSION, { ...options, npmState: 'absent' })
    const result = f.run()
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/precondition/i)
    expect(result.stderr).toMatch(diagnostic)
    expect(f.calls().filter((c) => (c[0] === 'git' && c[1] === 'push') || (c[0] === 'npm' && c[1] === 'publish') || (c[0] === 'gh' && c[2] === 'create') || c[0] === 'bun')).toEqual([])
    expect(readFileSync(f.manifest, 'utf8')).toBe(f.manifestBytes)
  })

  test('CR1: notes use prepared metadata despite working-copy pair and CHANGELOG drift at the same CSCB version', () => {
    const f = fixture(FINAL_VERSION, { npmState: 'absent' })
    const packagePath = join(f.repo, 'package.json')
    const changelogPath = join(f.repo, 'CHANGELOG.md')
    const workingPackage = JSON.parse(readFileSync(packagePath, 'utf8'))
    const workingPin = `${Number(CLIENT_PIN.split('.')[0]) + 1}.0.0`
    workingPackage.dependencies['agent-director'] = workingPin
    const workingPackageBytes = JSON.stringify(workingPackage)
    const workingChangelog = readFileSync(changelogPath, 'utf8').replace(f.section, `## ${FINAL_VERSION} (2026-12-17)\n\n- Unprepared operator notes.\n`)
    writeFileSync(packagePath, workingPackageBytes)
    writeFileSync(changelogPath, workingChangelog)

    expect(f.run().code).toBe(0)
    const notes = readFileSync(join(f.root, 'release-notes'), 'utf8')
    expect(notes).toContain(f.section.trim())
    expect(notes.split('\n')).toContain(`Install pair: claude-slack-channel-bots ${FINAL_VERSION} + agent-director ${CLIENT_PIN}`)
    expect(notes).not.toContain(`agent-director ${workingPin}`)
    expect(notes).not.toContain('Unprepared operator notes.')
    expect(f.calls().filter((c) => c[0] === 'git' && c[1] === 'show')).toEqual([
      ['git', 'show', `${COMMIT}:package.json`],
      ['git', 'show', `${COMMIT}:CHANGELOG.md`],
    ])
    expect(readFileSync(packagePath, 'utf8')).toBe(workingPackageBytes)
    expect(readFileSync(changelogPath, 'utf8')).toBe(workingChangelog)
  })

  test.each(['package.json', 'CHANGELOG.md'])('CR1: unreadable prepared %s refuses before any remote write', (file) => {
    const f = fixture(FINAL_VERSION, { npmState: 'absent' })
    // Valid working-copy content remains; it must not become a fallback.
    rmSync(join(f.root, `prepared-${file}`))
    const result = f.run()
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/precondition/i)
    expect(result.stderr).toContain(file)
    expect(result.stderr).toContain('prepared commit')
    expect(result.stderr).not.toContain('SR-99.0 (uncaught)')
    expect(releaseEffects(f.calls())).toEqual([])
    expect(f.calls().filter((c) => c[0] === 'gh' || c[0] === 'bun')).toEqual([])
    expect(readFileSync(f.manifest, 'utf8')).toBe(f.manifestBytes)
  })

  test.each([
    ['https://github.com/push-owner/prepared-release.git/', 'push-owner/prepared-release'],
    ['git@github.com:push-owner/prepared-release.git', 'push-owner/prepared-release'],
    ['ssh://git@github.com/push-owner/prepared-release', 'push-owner/prepared-release'],
  ])('CR2: both gh calls target origin push URL %s as %s despite conflicting GitHub defaults', (url, repo) => {
    const githubEnv = { GH_REPO: 'ambient-owner/wrong-repo', GH_HOST: 'ghe.invalid' }
    const f = fixture(FINAL_VERSION, { npmState: 'absent', originPushUrls: [url], githubEnv })
    expect(f.run().code).toBe(0)
    const calls = f.calls()
    const ghCalls = calls.filter((c) => c[0] === 'gh')
    expect(ghCalls.map((c) => c.slice(0, 4))).toEqual([
      ['gh', 'release', 'view', `v${FINAL_VERSION}`],
      ['gh', 'release', 'create', `v${FINAL_VERSION}`],
    ])
    for (const call of ghCalls) {
      expect(call).toContain('--repo')
      expect(call[call.indexOf('--repo') + 1]).toBe(repo)
    }
    expect(f.ghEnvs()).toEqual([
      ['view', 'github.com', githubEnv.GH_REPO],
      ['create', 'github.com', githubEnv.GH_REPO],
    ])
    expect(calls.filter((c) => c[0] === 'git' && c[1] === 'remote')).toEqual([['git', 'remote', 'get-url', '--push', '--all', 'origin']])
    expect(calls.filter((c) => c[0] === 'git' && c[1] === 'ls-remote')).toEqual([
      ['git', 'ls-remote', url, 'refs/heads/main'],
      ['git', 'ls-remote', url, `refs/tags/v${FINAL_VERSION}`],
    ])
  })

  test.each([
    ['non-github.com', ['https://ghe.invalid/push-owner/prepared-release.git']],
    ['unparseable', ['not-a-github-repository']],
    ['multiple', ['https://github.com/push-owner/prepared-release.git', 'https://github.com/other-owner/other-release.git']],
  ] as const)('CR2: %s origin push URLs refuse before any remote write', (_name, urls) => {
    const f = fixture(FINAL_VERSION, { npmState: 'absent', originPushUrls: urls })
    const result = f.run()
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/precondition/i)
    expect(result.stderr).toMatch(/origin.*push destination/i)
    expect(result.stderr).not.toContain('SR-99.0 (uncaught)')
    expect(releaseEffects(f.calls())).toEqual([])
    expect(f.calls().filter((c) => c[0] === 'gh' || c[0] === 'bun')).toEqual([])
    expect(readFileSync(f.manifest, 'utf8')).toBe(f.manifestBytes)
  })
})
