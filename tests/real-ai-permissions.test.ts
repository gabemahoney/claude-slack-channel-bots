import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

// Execute the real argument parser and settings writer, omitting native launch,
// credential onboarding and AD setup. No agent, API key or CI image is needed.
test.each(['AI scenario', 'AI opt-in', 'non-AI caller'])('real_prepare permissions for %s', caller => {
  const helper = readFileSync(new URL('./integration/lib/real-scenario.sh', import.meta.url), 'utf8')
  const prepare = helper.slice(helper.indexOf('real_prepare() {')).split('\n}\n')[0]!
  const parser = prepare.slice(0, prepare.indexOf('    [[ -x '))
  const invocation = prepare.match(/^    python3 - .*<<'PY'$/m)?.[0]
  const python = prepare.match(/<<'PY'\n([\s\S]*?)\nPY/)?.[1]
  expect(invocation).toBeDefined(); expect(python).toBeDefined()
  const header = python!.slice(0, python!.indexOf('\np = pathlib.Path(config)'))
  const settings = python!.slice(python!.indexOf('settings = {'))
  const scenario = readFileSync(new URL('./real-agent/ai-scenario.sh', import.meta.url), 'utf8')
  const aiCall = scenario.match(/^real_prepare .*$/m)?.[0]
  expect(aiCall).toBeDefined()
  const script = 'require_scenario_home() { :; }\nfail() { printf "%s\\n" "$1" >&2; exit 1; }\n'
    + parser + invocation + '\n' + header + '\n' + settings + '\nPY\n}\n'
    + (caller === 'AI scenario' ? aiCall : 'real_prepare "$@"')
  const root = mkdtempSync(join(tmpdir(), 'ai-permissions-')), home = join(root, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  try {
    const result = spawnSync('bash', ['-c', script, 'settings-control', '9.8.7',
      ...(caller === 'AI opt-in' ? ['--ai-dont-ask'] : []), 'mcp__slack-channel-router__reply'], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'python3'], extras: {
        SCENARIO_AD_ROOT: root, REAL_AGENT_CLAUDE_VERSION: '9.8.7',
      } }), encoding: 'utf8', timeout: 5_000,
    })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8')).permissions).toEqual({
      allow: ['mcp__slack-channel-router__reply'], defaultMode: caller === 'non-AI caller' ? 'default' : 'dontAsk',
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('AI scenario requires runtime dontAsk proof on every readback', () => {
  const source = readFileSync(new URL('./real-agent/ai-scenario.sh', import.meta.url), 'utf8')
  const declaration = source.slice(source.indexOf('ai_readback() {')).split('\n}')[0] + '\n}'
  const root = mkdtempSync(join(tmpdir(), 'ai-permission-wiring-'))
  try {
    const result = spawnSync('bash', ['-c', 'bun() { printf "%s\\n" "$@"; }\n' + declaration + '\nai_readback /expected.json 3'], {
      env: hostSafeChildEnv(root, { tools: ['bash'], extras: { SLACK_STATE_DIR: join(root, 'state'), REAL_KEY: 'control', SCENARIO_AD_SHIM_LOG: '/unused/shim' } }),
      encoding: 'utf8', timeout: 5_000,
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout.trimEnd().split('\n').slice(-3)).toEqual(['/expected.json', '3', '--require-dont-ask'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
