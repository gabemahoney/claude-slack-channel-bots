/** Real rollback/asset shell helpers with an inert installer and no native AD/tmux/network. */
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { MIN_CLAUDE_CODE_VERSION } from './test-helpers/agent-director-versions.ts'

const source = (name: string) => readFileSync(join(import.meta.dir, 'integration', name), 'utf8')
const declaration = (text: string, name: string) => {
  const result = text.match(new RegExp('^' + name + '\\(\\) \\{[\\s\\S]*?^\\}', 'm'))?.[0]
  if (!result) throw new Error('missing ' + name)
  return result
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

test.each(['roundtrip', 'bad-binary', 'bad-admin', 'bad-installer', 'old-start-with-candidate',
  'old-start-without-rollback', 'live-server', 'live-worker', 'unverified-worker', 'tmux-remains', 'restore-live-server'])(
  'joint rollback preserves separate stores and fails closed: %s', mode => {
    const root = mkdtempSync(join(process.env.HOME!, 'joint-ad-'))
    const home = join(root, 'home'), active = join(home, '.config/agent-director')
    const seed = join(root, 'seed-ad')
    const assets = ['agent-director-linux-amd64', 'agent-director-admin-linux-amd64', 'install.sh']
    const candidateBytes = '#!/bin/bash\nprintf \'{"version":"0.19.0","commit":"' + 'a'.repeat(40) + '"}\\n\'\n'
    const oldBytes = '#!/bin/bash\nprintf \'{"version":"0.18.8","commit":"' + 'b'.repeat(40) + '"}\\n\'\n'
    try {
      mkdirSync(join(seed, 'bin'), { recursive: true })
      mkdirSync(join(seed, 'versions/retained'), { recursive: true })
      writeFileSync(join(seed, 'versions/retained/manifest'), 'candidate immutable layout\n')
      const candidateState = Buffer.from([0, 1, 2, 255, 10])
      writeFileSync(join(seed, 'state.db'), candidateState)
      writeFileSync(join(seed, 'state.db-wal'), 'candidate WAL bytes')
      writeFileSync(join(seed, 'config.toml'), 'candidate configuration\n')
      writeFileSync(join(seed, 'bin/agent-director.real'), candidateBytes, { mode: 0o700 })
      writeFileSync(join(root, 'candidate-binary'), candidateBytes, { mode: 0o700 })
      writeFileSync(join(seed, 'bin/agent-director-shim.log'), 'candidate calls\n')
      writeFileSync(join(seed, 'bin/agent-director-shim.log.ends'), 'candidate ends\n')
      writeFileSync(join(root, 'candidate-release.json'), JSON.stringify({ version: '0.19.0', commit: 'a'.repeat(40), binary_sha256: digest(candidateBytes) }))
      const kit = join(root, 'kit/v0.18.8'); mkdirSync(kit, { recursive: true })
      const record: Record<string, string> = { version: '0.18.8', commit: 'b'.repeat(40) }
      assets.forEach((asset, index) => {
        const bytes = index === 0 ? oldBytes : `inert ${asset}\n`
        record[['binary_sha256', 'admin_sha256', 'installer_sha256'][index]!] = digest(bytes)
        writeFileSync(join(kit, asset), mode === ['bad-binary', 'bad-admin', 'bad-installer'][index] ? 'corrupt' : bytes)
      })
      writeFileSync(join(root, 'historical-release.json'), JSON.stringify(record))
      const scenario = source('lib/scenario.sh')
      const result = spawnSync('/bin/bash', ['-c', `set -euo pipefail
SCENARIO_ROOT="$1"; SCENARIO_AD_ROOT="$HOME/.config/agent-director"
mkdir -p "$HOME/.config"
mv "$SCENARIO_ROOT/seed-ad" "$SCENARIO_AD_ROOT"
SCENARIO_AD_BIN="$SCENARIO_AD_ROOT/bin/agent-director"
SCENARIO_INSTALLED_AD_RECORD="$SCENARIO_ROOT/candidate-release.json"
SCENARIO_CLAUDE_DELIVERY_ARGS=(--delivery typed)
PRINTER=unused; REAL_CLAUDE=/fixture/native-${MIN_CLAUDE_CODE_VERSION}; MODE="$2"
fail() { printf '%s\\n' "$*" >&2; exit 1; }
require_ci_image() { :; }
${declaration(scenario, 'require_scenario_home')}
${declaration(scenario, 'check_ad_runtime')}
${declaration(scenario, 'ad_capture_retry')}
${source('lib/historical-ad.sh')}
${source('lib/joint-ad-rollback.sh')}
server_pid() { if [[ "$MODE" == live-server ]]; then printf '42\\n'; fi; }
_scenario_stop_tmux() { [[ "$MODE" != tmux-remains ]]; }
ad_capture() {
    [[ "$*" == list ]]
    AD_RC=0; AD_OUT="$SCENARIO_ROOT/list.json"
    local state=ended
    [[ "$MODE" != live-worker ]] || state=working
    [[ "$MODE" != unverified-worker ]] || state=pending
    printf '{"spawns":[{"state":"%s"}]}\\n' "$state" > "$AD_OUT"
}
bun() { [[ "$*" == 'unused preAgentDeliveryRelease' ]]; cat "$SCENARIO_ROOT/historical-release.json"; }
install_ad_release() {
    # This is the only inert boundary. Real acquisition/digest/identity,
    # caller guards, directory switches, trace copies and start guard run.
    [[ ! -e "$SCENARIO_AD_ROOT/state.db" && ! -e "$SCENARIO_AD_ROOT/state.db-wal" ]]
    cmp "$JOINT_CURRENT_DIR/state.db" "$SCENARIO_ROOT/candidate-state"
    [[ "$SCENARIO_RELEASE_RECORD" == "$JOINT_ASSETS/release.json" ]]
    [[ "$SCENARIO_RELEASE_ADMIN" == "$JOINT_ASSETS/agent-director-admin-linux-amd64" ]]
    [[ "$SCENARIO_RELEASE_INSTALL_SH" == "$JOINT_ASSETS/install.sh" ]]
    cp "$SCENARIO_RELEASE_BIN" "$SCENARIO_AD_BIN.real"
    printf 'historical store\\n' > "$SCENARIO_AD_ROOT/state.db"
    printf 'historical calls\\n' >> "$SCENARIO_AD_ROOT/bin/agent-director-shim.log"
    printf 'historical ends\\n' >> "$SCENARIO_AD_ROOT/bin/agent-director-shim.log.ends"
    SCENARIO_INSTALLED_AD_RECORD="$SCENARIO_RELEASE_RECORD"
    SCENARIO_CLAUDE_DELIVERY_ARGS=()
    touch "$SCENARIO_ROOT/installed"
}
start_server() { [[ "$*" == --live ]]; touch "$SCENARIO_ROOT/old-started"; }
cp "$SCENARIO_AD_ROOT/state.db" "$SCENARIO_ROOT/candidate-state"
if [[ "$MODE" == old-start-without-rollback ]]; then joint_ad_start_historical; exit 97; fi
joint_ad_rollback "$SCENARIO_ROOT/kit"
[[ "$(cat "$SCENARIO_AD_ROOT/state.db")" == 'historical store' ]]
[[ ! -e "$SCENARIO_AD_ROOT/state.db-wal" && ! -e "$SCENARIO_AD_ROOT/versions/retained/manifest" ]]
if [[ "$MODE" == old-start-with-candidate ]]; then cp "$SCENARIO_ROOT/candidate-binary" "$SCENARIO_AD_BIN.real"; fi
joint_ad_start_historical
if [[ "$MODE" == restore-live-server ]]; then MODE=live-server; fi
joint_ad_restore
cmp "$SCENARIO_AD_ROOT/state.db" "$SCENARIO_ROOT/candidate-state"
[[ "$SCENARIO_INSTALLED_AD_RECORD" == "$SCENARIO_ROOT/candidate-release.json" ]]
[[ "\${SCENARIO_CLAUDE_DELIVERY_ARGS[*]}" == '--delivery typed' ]]
[[ "$JOINT_ROLLBACK_ACTIVE" == 0 ]]
`, 'fixture', root, mode], { encoding: 'utf8', timeout: 3000,
        env: hostSafeChildEnv(home, { tools: ['jq', 'cp', 'cmp', 'mv', 'mkdir', 'chmod', 'sha256sum', 'python3', 'cat', 'touch', 'realpath'] }) })
      expect(result.error).toBeUndefined()
      expect(result.stderr).not.toMatch(/command not found|unbound variable/)
      expect(result.status).toBe(mode === 'roundtrip' ? 0 : 1)
      expect(existsSync(join(root, 'old-started'))).toBe(['roundtrip', 'restore-live-server'].includes(mode))
      if (mode === 'roundtrip') {
        expect(result.stderr).toBe('')
        expect(readFileSync(join(active, 'state.db'))).toEqual(candidateState)
        expect(readFileSync(join(active, 'state.db-wal'), 'utf8')).toBe('candidate WAL bytes')
        expect(readFileSync(join(active, 'config.toml'), 'utf8')).toBe('candidate configuration\n')
        expect(readFileSync(join(active, 'versions/retained/manifest'), 'utf8')).toBe('candidate immutable layout\n')
        expect(readFileSync(join(active, 'bin/agent-director-shim.log'), 'utf8')).toBe('candidate calls\nhistorical calls\n')
        expect(readFileSync(join(active, 'bin/agent-director-shim.log.ends'), 'utf8')).toBe('candidate ends\nhistorical ends\n')
        expect(readFileSync(join(root, 'historical-ad-after-downgrade/state.db'), 'utf8')).toBe('historical store\n')
        expect(readFileSync(join(root, 'historical-ad-after-downgrade/config.toml'), 'utf8')).toBe(`[launch]\nclaude_path = "/fixture/native-${MIN_CLAUDE_CODE_VERSION}"\n`)
      } else if (['bad-binary', 'bad-admin', 'bad-installer'].includes(mode)) {
        expect(result.stderr).toContain('historical asset missing or immutable hash mismatch')
        expect(existsSync(join(root, 'installed'))).toBe(false)
        expect(existsSync(join(root, 'candidate-ad-before-downgrade'))).toBe(false)
        expect(readFileSync(join(active, 'state.db'))).toEqual(candidateState)
      } else if (mode.startsWith('old-start')) expect(result.stderr).toContain('refusing historical CSCB')
      else expect(result.stderr).toMatch(/requires a stopped CSCB server|owned tmux callers remain|live or unverified caller/)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

test('test-20 and test-40 source the same acquisition; test-40 guards old start and restores AD before current start', () => {
  for (const name of ['test-20-fmk-old-binary.sh', 'test-40-fmk-real-downgrade.sh']) {
    expect(source(name)).toContain('source "$(dirname "$0")/lib/historical-ad.sh"')
  }
  const script = source('test-40-fmk-real-downgrade.sh')
  const rollback = script.indexOf('\njoint_ad_rollback\n'), old = script.indexOf('\njoint_ad_start_historical\n')
  const restore = script.indexOf('\njoint_ad_restore\n')
  expect(rollback).toBeGreaterThan(script.indexOf('\nstop_server --stop-bots\n'))
  expect(old).toBeGreaterThan(rollback)
  expect(restore).toBeGreaterThan(old)
  expect(script.indexOf('\nstart_server --live\n', restore)).toBeGreaterThan(restore)
  expect(script.slice(old, restore)).not.toContain('\nstart_server --live\n')
})
