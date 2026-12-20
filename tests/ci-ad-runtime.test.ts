/** b.iy3: execute the gate's selection/check shell with isolated inputs.
 * Docker, git and credential lookup are recording shell functions. The
 * client checks execute only their version comparisons, never a client or
 * agent-director binary. Real image/runtime proof still belongs to /ci.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { AGENT_DELIVERY_FLOOR_VERSION, CODEX_BOTS_FLOOR_VERSION, PHASE1_FLOOR_VERSION } from '../src/ad-version-gate.ts'
import { BELOW_CLIENT_MIN_VERSION, CLIENT_MIN_VERSION, PRE_CODEX_BOTS_AD_VERSION, CODEX_BOTS_VERSION, CODEX_BOTS_RC_VERSION, OLD_AD_VERSION, PRE_AGENT_DELIVERY_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_CLIENT_VERSION, CI_AD_RUNTIME_COMMIT, CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const repo = join(import.meta.dir, '..')
const source = (file: string) => readFileSync(join(repo, file), 'utf8')

function block(text: string, start: string, end: string): string {
  const from = text.indexOf(start), to = text.indexOf(end, from)
  if (from < 0 || to <= from) throw new Error(`Missing executable check block ${start}`)
  return text.slice(from, to)
}

function shell(program: string, extras: Record<string, string> = {}, files: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cscb-ad-runtime-'))
  try {
    for (const [name, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(home, name)), { recursive: true })
      writeFileSync(join(home, name), contents)
    }
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${program}`], {
      cwd: repo,
      env: hostSafeChildEnv(home, {
        tools: ['bash', 'bun', 'head', 'jq', 'cat', 'sed', 'mktemp', 'rm', 'grep', 'sha256sum', 'cp'],
        extras: { TMPDIR: tmpdir(), SLACK_STATE_DIR: join(home, 'state'), ...extras },
      }),
      encoding: 'utf8', timeout: 3000,
    })
    expect(result.error).toBeUndefined()
    expect(result.signal).toBeNull()
    return result
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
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

  test.each(['valid', 'missing asset', 'missing manifest', 'bad manifest', 'bad bytes', 'relative kit', 'build failure'])('checked local kit: %s', mode => {
    const assets = {
      'agent-director-linux-amd64': 'inert CLI, never run',
      'agent-director-admin-linux-amd64': 'inert admin, never run',
      'install.sh': '#!/bin/sh\nexit 77\n',
      [`agent-director-${CI_AD_CLIENT_VERSION}.tgz`]: 'inert tarball, never extracted on the host',
    }
    const digests = Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]))
    const files: Record<string, string> = {
      'docker/Dockerfile.test.base': [
        `ARG AD_VERSION=${CI_AD_RUNTIME_VERSION}`, `ARG AD_CLIENT_VERSION=${CI_AD_CLIENT_VERSION}`,
        `ARG AD_SHA256=${digests['agent-director-linux-amd64']}`, `ARG AD_ADMIN_SHA256=${digests['agent-director-admin-linux-amd64']}`,
        `ARG AD_INSTALL_SH_SHA256=${digests['install.sh']}`, `ARG AD_CLIENT_TGZ_SHA256=${digests[`agent-director-${CI_AD_CLIENT_VERSION}.tgz`]}`,
      ].join('\n') + '\n',
      'kit/SHA256SUMS': Object.entries(digests).map(([name, digest]) => `${digest}  ${name}`).join('\n') + '\n',
      'kit/private-file': 'must not enter the build context',
      ...Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [`kit/${name}`, bytes])),
    }
    if (mode === 'missing asset') delete files['kit/agent-director-linux-amd64']
    if (mode === 'missing manifest') delete files['kit/SHA256SUMS']
    if (mode === 'bad manifest') files['kit/SHA256SUMS'] = 'not the pinned manifest\n'
    if (mode === 'bad bytes') files['kit/install.sh'] += 'corrupt\n'
    const result = shell(`
cd "$HOME"
CSCB_AD_KIT_DIR="$HOME/kit"
[[ "$KIT_TEST_MODE" != 'relative kit' ]] || CSCB_AD_KIT_DIR=kit
gh() { return 1; }
docker() {
    local arg context='' source=''
    for arg in "$@"; do
        case "$arg" in
            agent-director-install=*) context="\${arg#*=}" ;;
            AD_SOURCE=*) source="\${arg#*=}" ;;
        esac
    done
    [[ "$source" == kit && -f "$context/SHA256SUMS" && -f "$context/install.sh" && ! -e "$context/private-file" ]] || return 91
    set -- "$context"/*
    [[ "$#" == 5 ]] || return 92
    printf 'context=%s\\n' "$context"
    [[ "$KIT_TEST_MODE" != 'build failure' ]] || return 47
}
source '${join(repo, 'scripts/ci-base-build.sh')}'
`, { KIT_TEST_MODE: mode }, files)
    expect(result.status).toBe(mode === 'valid' ? 0 : mode === 'build failure' ? 47 : 1)
    const context = /^context=(.+)$/m.exec(result.stdout)?.[1]
    if (mode === 'valid' || mode === 'build failure') {
      expect(context).toBeDefined()
      expect(existsSync(context!)).toBe(false)
      expect(result.stderr).toBe('')
    } else {
      expect(context).toBeUndefined()
      expect(result.stderr).toContain('non-runnable:')
    }
  })

  test('base build selects the approved runtime installer tag, regardless of source checkout HEAD', () => {
    const result = shell(`
CSCB_AD_SRC_DIR="$HOME/source-checkout"
export CSCB_AD_SRC_DIR
git() {
    [[ "$1" == -C && "$2" == "$CSCB_AD_SRC_DIR" ]] || return 91
    shift 2
    case "$1" in
        rev-parse) [[ "$*" == "rev-parse --verify --quiet refs/tags/"* ]] || return 92 ;;
        show) printf 'installer from %s\\n' "$2" ;;
        *) return 93 ;;
    esac
}
# No credential discovery or real build: all calls terminate here.
gh() { return 1; }
docker() {
    [[ "$1" == build ]] || return 94
    local arg context=''
    for arg in "$@"; do
        case "$arg" in agent-director-install=*) context="\${arg#*=}" ;; esac
    done
    [[ -n "$context" && -f "$context/install.sh" ]] || return 95
    cat "$context/install.sh"
}
source scripts/ci-base-build.sh
`)
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout.trim()).toBe(`installer from v${CI_AD_RUNTIME_VERSION}:skills/install-agent-director/install.sh`)
  })

  test.each([
    ['latest client above the host floor', CI_AD_CLIENT_VERSION, CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, 0],
    ['client differs from its record', PHASE1_FLOOR_VERSION, CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, 1],
    ['package pin differs from its client', CI_AD_CLIENT_VERSION, PHASE1_FLOOR_VERSION, PHASE1_FLOOR_VERSION, 1],
    ['matching package/client below the highest floor', PRE_CODEX_BOTS_AD_VERSION, PRE_CODEX_BOTS_AD_VERSION, PHASE1_FLOOR_VERSION, 1],
  ] as const)('client provenance: %s', (_label, clientVersion, packagePin, floor, exitCode) => {
    const check = source('docker/ad-client-check.sh')
    const result = shell(`
SCRATCH="$HOME"
TARGET="$HOME"
CLIENT_DIR="$HOME"
MODE=--package
CANDIDATE=false
PHASE1_MODULE=src/ad-version-gate.ts
PLAIN_RELEASE_RE='^[0-9]+\\.[0-9]+\\.[0-9]+$'
fail() { printf '%s: %s\\n' "$1" "$2" >&2; exit 1; }
first_line() { printf 'unexpected import failure'; }
# The only bun call in this block reads the package floor. No module loads.
bun() { printf '%s\n' "$PACKAGE_FLOOR" "$DELIVERY_FLOOR" "$CODEX_FLOOR"; }
${block(check, '# --- 2 version', '# --- 3 content')}
`, {
      AD_VERSION: CI_AD_RUNTIME_VERSION,
      AD_CLIENT_VERSION: clientVersion === PRE_CODEX_BOTS_AD_VERSION ? PRE_CODEX_BOTS_AD_VERSION : CI_AD_CLIENT_VERSION,
      PACKAGE_FLOOR: floor,
      DELIVERY_FLOOR: AGENT_DELIVERY_FLOOR_VERSION,
      CODEX_FLOOR: CODEX_BOTS_FLOOR_VERSION,
    }, { 'package.json': JSON.stringify({ version: clientVersion, dependencies: { 'agent-director': packagePin } }) })
    expect(result.status).toBe(exitCode)
    if (exitCode === 0) expect(result.stderr).toBe('')
    else expect(result.stderr).toContain('2 (version)')
    if (clientVersion === PRE_CODEX_BOTS_AD_VERSION) {
      expect(result.stderr).toContain(`package pin ${PRE_CODEX_BOTS_AD_VERSION} below CSCB Codex Bots floor ${CODEX_BOTS_FLOOR_VERSION}`)
    }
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
  }, nativeFloor = CLIENT_MIN_VERSION, pin = PRE_CODEX_BOTS_AD_VERSION) {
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
    AD_CLIENT_VERSION: candidate ? version : CODEX_BOTS_VERSION }, {
    'package.json': JSON.stringify({ dependencies: { 'agent-director': pin } }),
    'client/package.json': JSON.stringify({ version: candidate ? version : CODEX_BOTS_VERSION }),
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
