/** b.iy3: execute the gate's selection/check shell with isolated inputs.
 * Docker, git and credential lookup are recording shell functions. The
 * client checks execute only their version comparisons, never a client or
 * agent-director binary. Real image/runtime proof still belongs to /ci.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION, PHASE1_FLOOR_VERSION } from '../src/ad-version-gate.ts'
import { ROLLBACK_INSTALL_PAIR_AD_VERSION, BELOW_CLIENT_MIN_VERSION, CLIENT_MIN_VERSION, PRE_CODEX_BOTS_AD_VERSION, CODEX_BOTS_VERSION, CODEX_BOTS_RC_VERSION, OLD_AD_VERSION, PRE_AGENT_DELIVERY_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_ADMIN_SHA256, CI_AD_BINARY_SHA256, CI_AD_CLIENT_SHA256, CI_AD_CLIENT_VERSION, CI_AD_INSTALLER_SHA256, CI_AD_RUNTIME_COMMIT, CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { makeFakeCodexHome } from './test-helpers/ci-run.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { hostSafeChildEnv, resolveToolDir } from './test-helpers/host-safe-env.ts'

const repo = join(import.meta.dir, '..')
const source = (file: string) => readFileSync(join(repo, file), 'utf8')

function block(text: string, start: string, end: string): string {
  const from = text.indexOf(start), to = text.indexOf(end, from)
  if (from < 0 || to <= from) throw new Error(`Missing executable check block ${start}`)
  return text.slice(from, to)
}

const homes: string[] = []
function scratchHome() {
  const home = mkdtempSync(join(tmpdir(), 'cscb-ad-runtime-'))
  homes.push(home)
  return home
}
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function shell(program: string, extras: Record<string, string> = {}, files: Record<string, string> = {}, home = scratchHome(), arg0 = 'fixture') {
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(home, name)), { recursive: true })
    writeFileSync(join(home, name), contents)
  }
  // A missing function in a fresh Bash must never fall through to a real
  // git, gh or docker in the same directory as one of these tools.
  const bin = join(home, 'bin')
  mkdirSync(bin)
  for (const tool of ['bash', 'bun', 'head', 'jq', 'cat', 'sed', 'mktemp', 'rm', 'grep', 'sha256sum', 'cp', 'ln']) {
    const dir = resolveToolDir(tool)
    if (!dir) throw new Error(`Missing fixture tool ${tool}`)
    symlinkSync(join(dir, tool), join(bin, tool))
  }
  const result = spawnSync('bash', ['-c', `set -euo pipefail\n${program}`, arg0], {
    cwd: repo,
    env: hostSafeChildEnv(home, {
      tools: [], pathDirs: [bin],
      extras: { TMPDIR: tmpdir(), SLACK_STATE_DIR: join(home, 'state'), ...extras },
    }),
    encoding: 'utf8', timeout: 3000,
  })
  assertNoLeak(result)
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  return result
}

function clientProvenance(clientVersion: string, packagePin: string, floor: string,
  record: { AD_VERSION?: string; AD_CLIENT_VERSION?: string } = {}) {
  const check = source('docker/ad-client-check.sh')
  return shell(`
SCRATCH="$HOME"
TARGET="$HOME"
CLIENT_DIR="$HOME"
MODE=--package
PHASE1_MODULE=src/ad-version-gate.ts
${block(check, 'PLAIN_RELEASE_RE=', '\n\nif [ ! -e')}
fail() { printf '%s: %s\\n' "$1" "$2" >&2; exit 1; }
first_line() { printf 'unexpected import failure'; }
# The only bun call in this block reads the package floor. No module loads.
bun() { printf '%s\\n' "$PACKAGE_FLOOR" "$DELIVERY_FLOOR" "$CODEX_FLOOR"; }
${block(check, '# --- 2 version', '# --- 3 content')}
`, {
    AD_VERSION: CI_AD_RUNTIME_VERSION, AD_CLIENT_VERSION: CI_AD_CLIENT_VERSION,
    PACKAGE_FLOOR: floor, DELIVERY_FLOOR: AGENT_DELIVERY_FLOOR_VERSION, CODEX_FLOOR: CODEX_BOTS_FLOOR_VERSION, ...record,
  }, { 'package.json': JSON.stringify({ version: clientVersion, dependencies: { 'agent-director': packagePin } }) })
}

describe('b.iy3 current AD runtime provenance', () => {
  test.each([
    ['', 0, ''],
    ['--sha256 "${AD_SHA256}" --admin-sha256 "${AD_ADMIN_SHA256}"', 2, '--sha256 only applies with --from-release'],
    ['--admin-sha256 "${AD_ADMIN_SHA256}"', 2, '--admin-sha256 only applies with --from-release'],
    ['--from-release "${AD_TAG}"', 2, '--from-release and --binary are mutually exclusive'],
  ] as const)('local kit installer argument validation: %s', (extra, status, message) => {
    // Execute only the real installer's copied parser/validation block. The
    // supplied paths need not exist, and no install or binary can be reached.
    const call = /bash "\$\{AD_INSTALL_SH\}" \\\n([\s\S]*?)\s+> "\$\{STAGE\}\/install.out"/.exec(source('docker/Dockerfile.test.base'))
    expect(call).not.toBeNull()
    const args = call![1]!.replace(/\\\n/g, ' ').replace(/\\\s*$/, '').trim()
    expect(args).toContain('--binary "${INSTALL_CTX}/agent-director-linux-amd64"')
    expect(args).toContain('--admin-binary "${INSTALL_CTX}/agent-director-admin-linux-amd64"')
    const result = shell(`
INSTALL_CTX="$HOME/inert-inputs"
set -- ${args} ${extra}
${source('tests/fixtures/ad-installer-arguments.sh')}
printf 'argument-validation-only\\n'
`, { AD_SHA256: 'a'.repeat(64), AD_ADMIN_SHA256: 'b'.repeat(64), AD_TAG: 'inert-release' })
    expect(result.status).toBe(status)
    expect(result.stderr.trim()).toBe(message ? `install.sh: ${message}` : '')
    expect(result.stdout).toBe(status === 0 ? 'argument-validation-only\n' : '')
  })

  const assets = [
    ['agent-director-linux-amd64', 'AD_SHA256', CI_AD_BINARY_SHA256, 'inert CLI, never run'],
    ['agent-director-admin-linux-amd64', 'AD_ADMIN_SHA256', CI_AD_ADMIN_SHA256, 'inert admin, never run'],
    ['install.sh', 'AD_INSTALL_SH_SHA256', CI_AD_INSTALLER_SHA256, '#!/bin/sh\nexit 77\n'],
    [`agent-director-${CI_AD_CLIENT_VERSION}.tgz`, 'AD_CLIENT_TGZ_SHA256', CI_AD_CLIENT_SHA256, 'inert tarball, never extracted on the host'],
  ] as const
  const leaves = ['SHA256SUMS', ...assets.map(([name]) => name)]
  const overlap = 'non-runnable: Codex login home must be separate from all build inputs.\n'
  const staged = ['alloc', ...assets.flatMap(() => ['grep', 'copy', 'hash']), 'copy']
  const kitBuild = [...staged, 'gh', 'gh', 'docker']
  const releaseBuild = ['alloc', 'git-rev-parse', 'git-show', 'gh', 'gh', 'docker']
  const builder = join(repo, 'scripts/ci-base-build.sh')
  // A checksum reader would open the synthetic login even for a wrong digest.
  const outsideRecord = (path: string) => `${'0'.repeat(64)}  ${path}`

  function runBuilder(home: string, login: ReturnType<typeof makeFakeCodexHome>, setup: string,
    extras: Record<string, string> = {}, files: Record<string, string> = {}) {
    const temp = join(home, extras.KIT_TEST_MODE === 'newline context' ? `tmp\n${outsideRecord(login.auth)}\n` : 'tmp')
    const trace = join(home, 'calls')
    mkdirSync(temp, { recursive: true })
    writeFileSync(trace, '')
    utimesSync(login.auth, 1, 1)
    // Check every import in the new Bash before the builder runs, including
    // the stand-ins that should never be called on a refusal.
    const result = shell(`
mark() { printf '%s\\n' "$1" >> "$HOME/calls"; }
mktemp() { mark alloc; command mktemp "$@"; }
gh() { mark gh; return 1; }
${setup}
export -f mark mktemp git gh docker
export CODEX_HOME="$LOGIN_HOME" BASH_ENV="$HOME/require-functions"
exec bash "$BUILDER"
`, { TMPDIR: temp, LOGIN_HOME: login.home, BUILDER: builder, ...extras }, {
      ...files,
      'require-functions': `declare -F mark mktemp git gh docker${extras.KIT_TEST_MODE ? ' bun grep cp sha256sum' : ''} >/dev/null || exit 97\n`,
    }, home)
    assertNoLeak(writtenFile(trace))
    expect(readdirSync(temp).filter(name => name.startsWith('cscb-ci-ad-install-'))).toEqual([])
    expect(lstatSync(login.auth).atimeMs).toBe(1000)
    const calls = readFileSync(trace, 'utf8').split('\n').filter(Boolean)
    return { result, calls, temp }
  }

  type KitOptions = { leaf?: string, client?: string, badPin?: string, reader?: { row: string, exit: string } }
  function runKit(mode: string, { leaf, client = CI_AD_CLIENT_VERSION, badPin, reader }: KitOptions = {}) {
    const home = scratchHome()
    const login = makeFakeCodexHome(join(home, 'account'))
    // Keep the unused checkout overlapping even with the default login location.
    if (mode === 'unused checkout') symlinkSync(login.home, join(home, '.codex'))
    const kit = mode === 'at login' || mode === 'alias' || mode === 'link/..' ? login.home
      : mode === 'under login' ? join(login.home, 'kit')
      : mode === 'contains login' ? dirname(login.home)
      : join(home, mode === 'raw byte' || mode === 'U+FFFD' ? 'kit\uFFFD' : 'kit')
    mkdirSync(kit, { recursive: true })
    let selected = mode === 'relative kit' ? 'kit' : kit
    if (mode === 'alias' || mode === 'link/..') {
      // The lexical parent of the link is disjoint even in the link/.. case.
      const alias = join(home, 'outside/jump')
      mkdirSync(dirname(alias))
      mkdirSync(join(kit, 'child'))
      symlinkSync(mode === 'alias' ? kit : join(kit, 'child'), alias)
      selected = mode === 'alias' ? alias : alias + '/..'
    }
    // Reproduce the linked CLI with the shipped recipe and matching manifest.
    // Other cases have real matching digests through the last (client) asset.
    const stock = (mode === 'login symlink' || mode === 'raw byte') && leaf === assets[0][0]
    const recipe = [`ARG AD_VERSION=${CI_AD_RUNTIME_VERSION}`, `ARG AD_CLIENT_VERSION=${client}`]
    const manifest = assets.map(([name, pin, shipped, bytes]) => {
      const digest = stock ? shipped : createHash('sha256').update(bytes).digest('hex')
      let value = digest
      if (pin === badPin) {
        // Keep the real manifest line so it can still match the second declaration.
        if (mode === 'duplicate') recipe.push(`ARG ${pin}=${outsideRecord(login.auth)}`)
        if (mode === 'repeated') recipe.push(`ARG ${pin}=${digest}`)
        if (mode === 'uppercase') value = digest.toUpperCase()
        if (mode === 'non-hex') value = 'g' + digest.slice(1)
        if (mode === 'short') value = digest.slice(1)
        if (mode === 'long') value = digest + '0'
      }
      recipe.push(`ARG ${pin}=${value}`)
      writeFileSync(join(kit, name), bytes)
      return `${digest}  ${name}\n`
    }).join('')
    writeFileSync(join(kit, 'SHA256SUMS'), mode === 'bad manifest' ? 'not the pinned manifest\n' : manifest)
    writeFileSync(join(kit, 'private-file'), 'must not enter the build context')
    if (mode === 'missing asset') unlinkSync(join(kit, assets[0][0]))
    if (mode === 'missing manifest') unlinkSync(join(kit, 'SHA256SUMS'))
    if (mode === 'bad bytes') writeFileSync(join(kit, 'install.sh'), 'corrupt\n')
    const paths: (string | Buffer)[] = [login.auth, ...leaves.map(name => join(kit, name))]
    const outside = join(home, 'outside')
    if (reader?.row === '--file=') {
      // Without --, grep takes the entire pattern (including both spaces
      // and the asset name) as the option's filename.
      writeFileSync(outside, 'harmless pattern\n')
      symlinkSync(outside, join(home, `patterns  ${assets[0][0]}`))
      utimesSync(outside, 1, 1)
    }
    if (mode === 'raw byte') {
      // Linux keeps these siblings distinct. A lossy argv decoder sees only
      // the regular U+FFFD kit when Bash actually selected the linked one.
      const raw = Buffer.concat([Buffer.from(join(home, 'kit')), Buffer.of(0xff)])
      mkdirSync(raw)
      expect(lstatSync(raw).ino).not.toBe(lstatSync(kit).ino)
      for (const name of leaves) {
        const path = Buffer.concat([raw, Buffer.from('/' + name)])
        if (name === leaf) symlinkSync(login.auth, path)
        else writeFileSync(path, readFileSync(join(kit, name)))
        paths.push(path)
      }
    } else if (leaf) {
      const path = join(kit, leaf)
      // A second name for the original file defeats a login-only link check.
      if (mode === 'hard link') linkSync(path, join(home, 'unrelated'))
      else {
        unlinkSync(path)
        if (mode === 'login symlink') symlinkSync(login.auth, path)
        if (mode === 'dangling') symlinkSync(join(login.home, 'missing'), path)
        if (mode === 'directory') mkdirSync(path)
        if (mode === 'FIFO') makeFifo(path)
      }
    }
    const watched = paths.filter(path => lstatSync(path, { throwIfNoEntry: false })?.isFile())
    for (const path of watched) utimesSync(path, 1, 1)
    const files = {
      ...Object.fromEntries(['scripts/codex-login.ts', 'ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts',
        'ci-live/lib/redact.ts', 'ci-live/lib/strict-names.ts', 'src/codex-config-keys.ts', 'docker/Dockerfile.test.base.dockerignore']
        .map(name => ['build/' + name, source(name)])),
      'build/docker/Dockerfile.test.base': stock ? source('docker/Dockerfile.test.base') : recipe.join('\n') + '\n',
    }
    // Record before each operation, including in command substitutions. Never
    // let a regressed grep or cp block on an unwritten FIFO in a grandchild.
    const run = runBuilder(home, login, `
cd "$HOME/build"
bun() {
    if [[ -z "$READER_EXIT" || "\${4-}" != -- || "\${5-}" != ${assets[0][1]} ]]; then
        command bun "$@"
        return
    fi
    # Forward the real reader output before injecting a late failure or row.
    local rc=0
    command bun "$@" || rc=$?
    case "$READER_ROW" in
        repeated|stale) printf '%s %s\\n' "$5" "$CLI_DIGEST" ;;
        unknown) printf 'AD_UNKNOWN %s\\n' "$CLI_DIGEST" ;;
        --file=) printf '%s --file=%s/patterns\\n' "$5" "$HOME" ;;
    esac
    mark "reader-$rc"
    case "$READER_EXIT" in
        SIGKILL)
            [[ "$BASHPID" != "$$" ]] || { mark wrong-shell; return 99; }
            kill -KILL "$BASHPID" || mark signal-failed ;;
        73) return 73 ;;
        *) return "$rc" ;;
    esac
}
grep() {
    if [[ "$2" == -- ]]; then mark grep; else mark missing-delimiter; fi
    [[ ! -p "\${!#}" ]] && command grep "$@"
}
cp() {
    mark copy
    [[ ! -p "$1" ]] && command cp "$@" || return 1
    if [[ "$KIT_TEST_MODE" == 'late link' && "$1" == */SHA256SUMS ]]; then
        ln "$1" "$HOME/second-name" || return 1
        mark linked
    fi
}
sha256sum() { mark hash; command sha256sum "$@"; }
git() { mark git; return 1; }
docker() (
    mark docker
    local arg context='' source='' name
    for arg in "$@"; do
        case "$arg" in
            agent-director-install=*) context="\${arg#*=}" ;;
            AD_SOURCE=*) source="\${arg#*=}" ;;
        esac
    done
    [[ "$source" == kit && -d "$context" ]] || return 91
    shopt -s dotglob nullglob
    set -- "$context"/*
    [[ "$#" == ${leaves.length} ]] || return 92
    for name in ${leaves.join(' ')}; do
        [[ -f "$context/$name" && ! -L "$context/$name" ]] || return 92
    done
    printf 'context=%s\\n' "$context"
    [[ "$KIT_TEST_MODE" != 'build failure' ]] || return 47
)
export -f bun grep cp sha256sum
export CSCB_AD_KIT_DIR="$SELECTED"
if [[ "$KIT_TEST_MODE" == 'raw byte' ]]; then
    CSCB_AD_KIT_DIR="$HOME/kit"$'\\xff'
    [[ -d "$CSCB_AD_KIT_DIR" && ! "$CSCB_AD_KIT_DIR" -ef "$SELECTED" ]] || exit 93
fi
if [[ "$KIT_TEST_MODE" == 'unused checkout' ]]; then export CSCB_AD_SRC_DIR="$LOGIN_HOME"; fi
`, {
      KIT_TEST_MODE: mode, SELECTED: selected, CLI_DIGEST: manifest.slice(0, 64),
      READER_ROW: reader?.row ?? '', READER_EXIT: reader?.exit ?? '',
    }, files)
    if (reader?.row === '--file=') expect(lstatSync(outside).atimeMs).toBe(1000)
    return { ...run, unread: watched.every(path => lstatSync(path).atimeMs === 1000) }
  }

  test.each(['valid', 'missing asset', 'missing manifest', 'bad manifest', 'bad bytes', 'relative kit', 'build failure'])('checked local kit: %s', mode => {
    const { result, calls } = runKit(mode)
    expect(calls).not.toContain('missing-delimiter')
    expect(result.status).toBe(mode === 'valid' ? 0 : mode === 'build failure' ? 47 : 1)
    const context = /^context=(.+)$/m.exec(result.stdout)?.[1]
    if (mode === 'valid' || mode === 'build failure') {
      expect(calls).toEqual(kitBuild)
      expect(context).toBeDefined()
      expect(existsSync(context!)).toBe(false)
      expect(result.stderr).toBe('')
    } else {
      expect(context).toBeUndefined()
      expect(calls).not.toContain('docker')
      expect(calls).not.toContain('gh')
      expect(result.stderr).toContain('non-runnable: ' + {
        'missing asset': 'cannot stage local AD kit asset',
        'missing manifest': 'CSCB_AD_KIT_DIR holds no SHA256SUMS',
        'bad manifest': 'local AD kit manifest differs',
        'bad bytes': 'local AD kit digest mismatch',
        'relative kit': 'CSCB_AD_KIT_DIR must be absolute',
      }[mode])
    }
  })

  describe('fresh Bash kit preflight', () => {
    function expectRefused(mode: string, reason: string, options?: KitOptions,
      expectedCalls = mode === 'login symlink' || mode === 'hard link' ? ['alloc'] : []) {
      const { result, calls, unread } = runKit(mode, options)
      expect([result.status, result.stdout, result.stderr]).toEqual([1, '', reason])
      expect(unread).toBe(true)
      expect(calls).toEqual(expectedCalls)
    }

    test.each(['at login', 'under login', 'contains login', 'alias', 'link/..'])(
      'refuses root %s before allocation', mode => expectRefused(mode, overlap))

    test.each([assets[0][0], 'SHA256SUMS'])(
      'refuses raw 0xff kit with linked %s beside a regular U+FFFD kit before allocation',
      leaf => expectRefused('raw byte', overlap, { leaf }))

    function unsafeLeaf(mode: string, leaf: string) {
      const missing = leaf === 'SHA256SUMS' ? 'CSCB_AD_KIT_DIR holds no SHA256SUMS' : `cannot stage local AD kit asset ${leaf}`
      expectRefused(mode, mode === 'login symlink' || mode === 'hard link' ? overlap : `non-runnable: ${missing}\n`, { leaf })
    }
    test.each(['login symlink', 'dangling', 'hard link', 'directory'].flatMap(mode => leaves.map(leaf => [mode, leaf] as const)))(
      'refuses %s at %s before reading any kit file', unsafeLeaf)
    test.skipIf(!mkfifoAvailable()).each(leaves)(
      'refuses FIFO at %s before reading any kit file (requires mkfifo)', leaf => unsafeLeaf('FIFO', leaf))

    test.each([
      ['traversal', 'x/../../.codex/auth.json'], ['slash', 'bad/child'], ['backslash', 'bad\\child'],
      ['duplicate', `x\nARG AD_CLIENT_VERSION=${CI_AD_CLIENT_VERSION}`],
    ] as const)('rejects %s in the client pin before staging', (_kind, value) => {
      expectRefused('invalid pin', 'non-runnable: invalid local AD kit client version\n', { client: value })
    })

    test.each([
      ...assets.flatMap(([, pin]) => ['duplicate', 'non-hex', 'short', 'long'].map(kind => [kind, pin] as const)),
      // Two otherwise valid declarations still violate uniqueness. Uppercase
      // hex has the correct length but is not a canonical recipe pin.
      ['repeated', assets[0][1]], ['uppercase', assets[0][1]],
    ] as const)('rejects %s digest pin %s before reading any kit file', (kind, pin) => {
      expectRefused(kind, `non-runnable: local AD kit manifest differs from ${pin}\n`, { badPin: pin })
    })

    test.each([
      ['none', '73'], ['none', 'SIGKILL'], ['repeated', '0'], ['unknown', '0'],
      ['--file=', '0'], ['--file=', '73'], ['stale', 'preserved'],
    ] as const)('rejects pin reader with extra row %s and exit %s before allocation', (row, exit) => {
      const stale = row === 'stale'
      const reason = stale ? `manifest differs from ${assets[0][1]}` : 'pins unavailable'
      expectRefused(stale ? 'repeated' : 'valid', `non-runnable: local AD kit ${reason}\n`, {
        reader: { row, exit }, badPin: stale ? assets[0][1] : undefined,
      }, [stale ? 'reader-65' : 'reader-0'])
    })

    test('a newline context cannot add an outside file to the checksum input', () => {
      const { result, calls, temp } = runKit('newline context')
      expect(calls).toEqual(kitBuild)
      expect([result.status, result.stderr]).toEqual([0, ''])
      expect(temp.includes('\n') && result.stdout.startsWith(`context=${temp}/cscb-ci-ad-install-`)).toBe(true)
    })

    test.each(['unused checkout', 'U+FFFD'])('stages exactly five kit files (%s)', mode => {
      const { result, calls } = runKit(mode)
      expect(calls).toEqual(kitBuild)
      expect([result.status, result.stderr]).toEqual([0, ''])
      expect(result.stdout).toMatch(/^context=.+\n$/)
    })

    test('refuses a new manifest link after staging before credentials or Docker', () => {
      const { result, calls } = runKit('late link')
      expect(calls).toEqual([...staged, 'linked'])
      expect([result.status, result.stdout, result.stderr]).toEqual([1, '', overlap])
    })
  })

  test('base build selects the approved runtime installer tag, regardless of source checkout HEAD', () => {
    const home = scratchHome()
    const { result, calls } = runBuilder(home, makeFakeCodexHome(join(home, 'account')), `
export CSCB_AD_SRC_DIR="$HOME/source-checkout"
git() {
    mark "git-$3"
    [[ "$1" == -C && "$2" == "$HOME/source-checkout" ]] || return 91
    shift 2
    case "$1" in
        rev-parse) [[ "$*" == "rev-parse --verify --quiet refs/tags/"* ]] || return 92 ;;
        show) printf 'installer from %s\\n' "$2" ;;
        *) return 93 ;;
    esac
}
# No credential discovery or real build: all calls terminate here.
docker() {
    mark docker
    [[ "$1" == build ]] || return 94
    local arg context=''
    for arg in "$@"; do
        case "$arg" in agent-director-install=*) context="\${arg#*=}" ;; esac
    done
    [[ -n "$context" && -f "$context/install.sh" ]] || return 95
    cat "$context/install.sh"
}
`)
    expect(calls).toEqual(releaseBuild)
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout.trim()).toBe(`installer from v${CI_AD_RUNTIME_VERSION}:skills/install-agent-director/install.sh`)
  })

  describe.each(['default', 'strict'])('sourcing in %s Bash', policy => {
    // Use a pipe for /dev/stdin. A second read of a regular file can replay
    // the script, hiding the empty stream that a second Bash would see.
    test.each(['source "$BUILDER"', '. "$BUILDER"', 'source "$0"', '. /dev/stdin < <(cat "$BUILDER")'])(
      'refuses %s before any tool call and returns control to the unchanged caller', form => {
        const home = scratchHome(), trace = join(home, 'calls')
        const tools = ['bun', 'sed', 'mktemp', 'rm', 'grep', 'cp', 'sha256sum', 'git', 'gh', 'docker']
        // Record a return separately from EXIT so an early exit 1 cannot pass.
        const result = shell(`
${policy === 'default' ? 'set +eu +o pipefail' : ''}
${tools.map(name => `${name}() { echo called >> "$HOME/calls"; return 91; }`).join('\n')}
export -f ${tools.join(' ')}
trap 'echo caller-exit >> "$HOME/calls"' EXIT
before="$(trap -p EXIT)"
options="$SHELLOPTS"
BASE_TAG=caller
set -- 'caller arg' '' last
status=0
${form} || status=$?
[[ "$BASE_TAG" == caller && "$SHELLOPTS" == "$options" && "$(trap -p EXIT)" == "$before" ]] || exit 98
[[ $# == 3 && $1 == 'caller arg' && $2 == '' && $3 == last ]] || exit 99
echo returned >> "$HOME/calls"
exit "$status"
`, { BUILDER: builder, TMPDIR: home }, { calls: '' }, home, form === 'source "$0"' ? builder : 'fixture')
        assertNoLeak(writtenFile(trace))
        expect([result.status, result.stdout, result.stderr]).toEqual([
          1, '', 'non-runnable: sourcing is unsupported. Run bash scripts/ci-base-build.sh.\n',
        ])
        expect(readFileSync(trace, 'utf8')).toBe('returned\ncaller-exit\n')
      })
  })

  test.each([
    ['latest client above the host floor', CI_AD_CLIENT_VERSION, CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, 0],
    ['client differs from its record', PHASE1_FLOOR_VERSION, CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, 1],
    ['package pin differs from its client', CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, PHASE1_FLOOR_VERSION, 1],
    ['matching package/client below the highest floor', PRE_CODEX_BOTS_AD_VERSION, PRE_CODEX_BOTS_AD_VERSION, PHASE1_FLOOR_VERSION, 1],
  ] as const)('client provenance: %s', (_label, clientVersion, packagePin, floor, exitCode) => {
    const result = clientProvenance(clientVersion, packagePin, floor,
      clientVersion === PRE_CODEX_BOTS_AD_VERSION ? { AD_CLIENT_VERSION: clientVersion } : {})
    expect(result.status).toBe(exitCode)
    if (exitCode === 0) expect(result.stderr).toBe('')
    else expect(result.stderr).toContain('2 (version)')
    if (clientVersion === PRE_CODEX_BOTS_AD_VERSION) {
      expect(result.stderr).toContain(`package pin ${PRE_CODEX_BOTS_AD_VERSION} below CSCB Codex Bots floor ${CODEX_BOTS_FLOOR_VERSION}`)
    }
  })

  test('a matching plain release remains admissible', () => {
    const version = ROLLBACK_INSTALL_PAIR_AD_VERSION
    const result = clientProvenance(version, version, PHASE1_FLOOR_VERSION, { AD_VERSION: version, AD_CLIENT_VERSION: version })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
  })

  test.each(['AD_VERSION', 'AD_CLIENT_VERSION'] as const)('%s refuses non-exact and malformed published versions', field => {
    const core = CI_AD_CLIENT_VERSION.split('-')[0]!
    for (const version of [`v${core}`, `^${core}`, `0${core}`, `${core}+build.1`,
      `${core}-rc.`, `${core}-rc.01`, `${core}-rc.-1`, `${core}-rc.2.extra`, `${core}-beta.1`,
      ` ${core}`, `${core} `]) {
      const result = clientProvenance(version, version, PHASE1_FLOOR_VERSION, {
        AD_VERSION: CI_AD_RUNTIME_VERSION, AD_CLIENT_VERSION: version, [field]: version,
      })
      expect(result.status, `${field}=${version}`).toBe(1)
      expect(result.stderr).toContain('2 (version)')
      expect(result.stderr).toContain(field === 'AD_VERSION' ? "record's version" : "record's client_version")
    }
  })

  test('a malformed package floor still refuses an otherwise matching rc client', () => {
    const result = packageFloorCheck(CI_AD_RUNTIME_VERSION, false, '--package', {
      PHASE1_FLOOR_VERSION: `${PHASE1_FLOOR_VERSION}-rc.1`,
      AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION,
    }, CLIENT_MIN_VERSION, CI_AD_CLIENT_VERSION, CI_AD_CLIENT_VERSION)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('2 (version)')
    expect(result.stderr).toContain('cannot read CSCB runtime floors')
  })

  test.each([
    ['client floor', CI_AD_RUNTIME_VERSION, PHASE1_FLOOR_VERSION, CI_AD_RUNTIME_VERSION.split('-')[0]!, 0],
    ['below client floor', OLD_AD_VERSION, PHASE1_FLOOR_VERSION, '', 1],
    ['below CSCB floor', PHASE1_FLOOR_VERSION, PHASE1_FLOOR_VERSION, CI_AD_RUNTIME_VERSION.split('-')[0]!, 1],
  ] as const)('numeric floor comparison is retained: %s', (label, binaryVersion, clientFloor, packageFloor, exitCode) => {
    const check = source('docker/ad-client-check.sh')
    const result = shell(`
fail() { printf '%s: %s\\n' "$1" "$2" >&2; exit 1; }
CSCB_FLOORS=()
CSCB_FLOOR_NAMES=('Phase 1')
if [[ -n "$PACKAGE_FLOOR" ]]; then CSCB_FLOORS=("$PACKAGE_FLOOR"); fi
${block(check, "CORE_RE=", '# --- 7 client-create')}
`, { BIN_VERSION: binaryVersion, FLOOR: clientFloor, PACKAGE_FLOOR: packageFloor, FLOOR_FILE: '/fixture/version-floor.json' })
    expect(result.status).toBe(exitCode)
    if (exitCode === 0) expect(result.stderr).toBe('')
    else expect(result.stderr).toContain('6 (floor)')
    if (label === 'below CSCB floor') expect(result.stderr).toContain('runtime below CSCB Phase 1 floor')
  })

  test.each([
    ['matching current runtime', CI_AD_RUNTIME_VERSION, CI_AD_RUNTIME_COMMIT, 0],
    ['stale cached runtime', PHASE1_FLOOR_VERSION, CI_AD_RUNTIME_COMMIT, 1],
    ['correct version but foreign commit', CI_AD_RUNTIME_VERSION, '0'.repeat(40), 1],
    ['old migration fixture on ordinary PATH', OLD_AD_VERSION, CI_AD_RUNTIME_COMMIT, 1],
  ] as const)('runtime provenance: %s', (_label, binaryVersion, binaryCommit, exitCode) => {
    const check = source('docker/ad-client-check.sh')
    // Execute the actual binary identity decision with already-read version
    // values. No command lookup or version probe can reach the host binary.
    const result = shell(`
fail() { printf '%s: %s\\n' "$1" "$2" >&2; exit 1; }
${block(check, 'if [ "${BIN_VERSION}"', '# --- 6 floor')}
`, {
      BIN: '/image-only/agent-director', BIN_VERSION: binaryVersion, BIN_COMMIT: binaryCommit,
      AD_VERSION: CI_AD_RUNTIME_VERSION, AD_COMMIT: CI_AD_RUNTIME_COMMIT,
      CLIENT_VERSION: PHASE1_FLOOR_VERSION,
    })
    expect(result.status).toBe(exitCode)
    if (exitCode === 0) expect(result.stderr).toBe('')
    else expect(result.stderr).toContain('5 (binary)')
  })
})


// Execute unchanged version/import and floor blocks with inert package exports.
// The importer is real Bun; no client or AD binary is loaded or called.
function packageFloorCheck(version: string, candidate: boolean, mode = '--package',
  floorExports: Record<string, unknown> = {
    PHASE1_FLOOR_VERSION, AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION,
  }, nativeFloor = CLIENT_MIN_VERSION, pin = PRE_CODEX_BOTS_AD_VERSION,
  clientVersion = candidate ? version : CODEX_BOTS_VERSION) {
  const check = source('docker/ad-client-check.sh')
  return shell(`
SCRATCH="$HOME"
TARGET="$HOME"
CLIENT_DIR="$HOME/client"
PHASE1_MODULE=floors.mjs
PLAIN_RELEASE_RE='^[0-9]+\\.[0-9]+\\.[0-9]+$'
fail() { printf '%s: %s\\n' "$1" "$2" >&2; exit 1; }
first_line() { head -n 1 "$1"; }
${block(check, '# --- 2 version', '# --- 3 content')}
${block(check, '# --- 6 floor', '# --- 7 client-create')}
printf 'accepted\\n'
`, { MODE: mode, CANDIDATE: String(candidate), BIN_VERSION: version, AD_VERSION: version,
    AD_CLIENT_VERSION: clientVersion }, {
    'package.json': JSON.stringify({ dependencies: { 'agent-director': pin } }),
    'client/package.json': JSON.stringify({ version: clientVersion }),
    'client/dist/version-floor.json': JSON.stringify({ min_binary_version: nativeFloor }),
    'floors.mjs': Object.entries(floorExports).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`).join('\n'),
  })
}

describe('package runtime floors survive the candidate pin exception', () => {
  test.each([
    [CODEX_BOTS_VERSION, true, PRE_CODEX_BOTS_AD_VERSION, undefined],
    [CODEX_BOTS_RC_VERSION, true, PRE_CODEX_BOTS_AD_VERSION, undefined],
    [PRE_CODEX_BOTS_AD_VERSION, true, PRE_CODEX_BOTS_AD_VERSION, 'Codex Bots'],
    [PRE_AGENT_DELIVERY_AD_VERSION, true, PRE_CODEX_BOTS_AD_VERSION, 'Agent Delivery'],
    [OLD_AD_VERSION, true, PRE_CODEX_BOTS_AD_VERSION, "client's floor"],
    [CODEX_BOTS_VERSION, false, CODEX_BOTS_VERSION, undefined],
    [PRE_CODEX_BOTS_AD_VERSION, false, CODEX_BOTS_VERSION, 'Codex Bots'],
    [CODEX_BOTS_VERSION, false, PRE_CODEX_BOTS_AD_VERSION, 'not exactly'],
  ] as const)('%s candidate=%s pin=%s refusal=%s', (version, candidate, pin, refusal) => {
    const result = packageFloorCheck(version, candidate, '--package', undefined, CLIENT_MIN_VERSION, pin)
    expect(result.status).toBe(refusal === undefined ? 0 : 1)
    if (refusal === undefined) expect(result.stdout.trim()).toBe('accepted')
    else expect(result.stderr).toContain(refusal)
  })
  test('Phase 1 precedence remains effective in candidate mode with a lower native minimum', () => {
    const result = packageFloorCheck(BELOW_CLIENT_MIN_VERSION, true, '--package', undefined, OLD_AD_VERSION)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('CSCB Phase 1 floor')
  })
  test.each(['PHASE1_FLOOR_VERSION', 'AGENT_DELIVERY_FLOOR_VERSION', 'CODEX_BOTS_FLOOR_VERSION'])(
    'missing or invalid export %s refuses before runtime admission', name => {
      for (const invalid of [undefined, null, 42, `${CODEX_BOTS_VERSION}-rc.1`, `0${CODEX_BOTS_VERSION}`]) {
        const exports: Record<string, unknown> = { PHASE1_FLOOR_VERSION, AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION }
        if (invalid === undefined) delete exports[name]; else exports[name] = invalid
        const result = packageFloorCheck(CODEX_BOTS_VERSION, true, '--package', exports)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('cannot read CSCB runtime floors')
        expect(result.stdout).toBe('')
      }
    })
  test('--client remains source independent and applies only the native minimum', () => {
    const result = packageFloorCheck(PRE_CODEX_BOTS_AD_VERSION, true, '--client', {})
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('accepted')
    expect(result.stderr).toBe('')
  })
})
