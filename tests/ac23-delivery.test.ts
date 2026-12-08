import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_TOKEN_PREFIX, BOT_TOKEN_PREFIX, assertNoLeak, fakeToken } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const scenario = readFileSync(new URL('./real-agent/ai-scenario.sh', import.meta.url), 'utf8')
const library = readFileSync(new URL('./integration/lib/real-scenario.sh', import.meta.url), 'utf8')
const setup = scenario.slice(scenario.indexOf('AI_DELIVERY=busy_send\n'), scenario.indexOf('\nreal_start_stub\n'))
const configWriters = library.slice(library.indexOf('real_persona() {'), library.indexOf('\nreal_start_stub() {'))

// Exercise the real AI setup and persona/config writers without sourcing a
// scenario, starting a bridge or launching a native agent. AC12/20 retain Typed;
// AC23 alone changes delivery so its existing /compact input is accepted.
test.each([
  [11, 'busy_send'], [12, 'typed'], [15, 'busy_send'], [20, 'typed'],
  [23, 'typed'], [91, 'busy_send'], [106, 'busy_send'],
] as const)('AC%i writes its reviewed per-persona Agent Delivery %s', (criterion, delivery) => {
  const home = mkdtempSync(join(tmpdir(), 'ac23-delivery-'))
  try {
    writeFileSync(join(home, '.claude.json'), '{"projects":{}}')
    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', `
fail() { exit 1; }
persona_key() { printf '%s' "$1"; }
make_workdir() { mkdir -p "${home}/$1"; printf '%s' "${home}/$1"; }
fake_token() {
  case "$1" in
    bot) printf '%s' "\${FIXTURE_BOT_TOKEN}" ;;
    app) printf '%s' "\${FIXTURE_APP_TOKEN}" ;;
    *) fail ;;
  esac
}
write_file() { cat > "$1"; }
write_config() { cat; }
${configWriters}
${setup}
`], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'jq', 'cat', 'mkdir', 'mv', 'python3'], extras: {
        AI_CRITERION: String(criterion), SCENARIO_ROOT: home, SCENARIO_PORT: '12345',
        REAL_PERSONAS: join(home, 'personas.jsonl'), REAL_TOKENS: join(home, 'tokens.jsonl'),
        FIXTURE_BOT_TOKEN: fakeToken(BOT_TOKEN_PREFIX, 'ac23-bot'),
        FIXTURE_APP_TOKEN: fakeToken(APP_TOKEN_PREFIX, 'ac23-app'),
      } }), encoding: 'utf8', timeout: 5000,
    })
    let config: { personas: { name: string; agent_delivery: string }[]; resume_enabled?: boolean } | undefined
    let parseError: unknown
    try { config = JSON.parse(result.stdout) } catch (error) { parseError = error }
    // Credentials files intentionally contain secrets; capture public outputs only.
    assertNoLeak({ stdout: result.stdout, stderr: result.stderr, error: result.error, parseError, config })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(parseError).toBeUndefined()
    const corpus = [11, 12, 20].includes(criterion)
    expect(config!.personas.map(persona => [persona.name, persona.agent_delivery]))
      .toEqual([...(corpus ? [['corpuspeer', delivery]] : []), [`aiac${criterion}`, delivery]])
    // AC23 must retain resume; only the existing corpus criteria disable it.
    expect(config!.resume_enabled).toBe(corpus ? false : undefined)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
