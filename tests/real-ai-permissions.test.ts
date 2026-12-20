import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const reply = 'mcp__slack-channel-router__reply'
const react = 'mcp__slack-channel-router__react'
const edit = 'mcp__slack-channel-router__edit_message'
const relayCallers = new Set(['real-agent/test-101-fmk-real-busy.sh', 'integration/test-71-fmk-real-memory.sh'])
const aiEntries = [11, 12, 15, 20, 23, 91, 106].map(ac => `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`)
const reviewedCallers: Record<string, string[]> = {
  'integration/test-32-fmk-real-order.sh': [react, edit],
  'integration/test-33-fmk-real-keys.sh': [],
  'integration/test-34-fmk-real-compact.sh': [],
  'integration/test-35-fmk-real-restarts.sh': [],
  'integration/test-36-fmk-real-crash.sh': [],
  'integration/test-37-fmk-real-mcp.sh': [],
  'integration/test-38-fmk-real-cron.sh': [],
  'integration/test-39-fmk-real-fidelity.sh': [],
  'integration/test-40-fmk-real-downgrade.sh': [],
  'integration/test-71-fmk-real-memory.sh': [],
  'real-agent/test-101-fmk-real-busy.sh': ['Bash(sleep *)', reply, edit, react],
  'real-agent/test-102-fmk-real-replies.sh': [reply],
  'real-agent/test-103-fmk-real-latency100.sh': [],
  'real-agent/test-104-fmk-real-idle-compact.sh': [],
  // Tests 105/106 source covered-custody.sh; its gate is an allowed MCP tool, not a prompt.
  'real-agent/covered-custody.sh': ['mcp__custody_gate__hold', reply, edit, react],
  'real-agent/burst-scenario.sh': ['mcp__custody_gate__hold', 'Bash(printf burst-start)', reply, edit, react],
  'real-agent/test-107-fmk-real-legacy-input.sh': [],
  'real-agent/test-108-fmk-real-idle-wake.sh': [],
  'real-agent/ai-scenario.sh': [reply],
}

function prepareCalls(source: string): string[] {
  return source.replace(/\\\r?\n[ \t]*/g, ' ').match(/^[ \t]*real_prepare(?:[ \t]+[^\n]*)?$/gm) ?? []
}

// Every non-comment mention of real_prepare, whatever its call form. A mention
// that prepareCalls does not extract (`real_prepare;`, `then real_prepare ...`)
// fails closed instead of escaping the inventory.
function prepareMentions(source: string): number {
  return source.split('\n').filter(line => !/^[ \t]*#/.test(line))
    .reduce((count, line) => count + (line.match(/\breal_prepare\b/g)?.length ?? 0), 0)
}

const prepareDefinition = 'integration/lib/real-scenario.sh'

// Discover calls rather than testing only a fixed glob of scenario names. A new
// caller needs inventory review even though dontAsk is the fail-safe default.
function scenarioSources(): Map<string, string> {
  const sources = new Map<string, string>()
  for (const dir of ['integration', 'real-agent']) {
    for (const name of readdirSync(join(import.meta.dir, dir), { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.sh')) continue
      const path = `${dir}/${name}`
      if (path === prepareDefinition) continue
      const source = readFileSync(join(import.meta.dir, path), 'utf8')
      if (prepareMentions(source) || /\bsource [^\n]*\/ai-scenario\.sh["']/.test(source)) sources.set(path, source)
    }
  }
  return sources
}

function inventoryProblems(path: string, source: string): string[] {
  const problems: string[] = []
  const calls = prepareCalls(source)
  if (prepareMentions(source) !== calls.length) problems.push('unsupported real_prepare call form')
  if (calls.length !== (aiEntries.includes(path) ? 0 : 1)) problems.push('unexpected real_prepare call count')
  const relay = relayCallers.has(path)
  const optOut = calls.filter(call => /(?:^|\s)--permission-relay(?:\s|$)/.test(call)).length
  if (optOut !== (relay ? 1 : 0)) problems.push('relay opt-out differs from reviewed list')
  // Conservative source audit: even a newly documented Agent/Task request
  // needs relay-list review. Cover shell, JSON, Python and jq rule spellings.
  if (!relay && /\b(?:Agent|Task)\b/.test(source)) problems.push('non-relay scenario names Agent or Task')
  if (!relay && /\.\s*ask\b|["']ask["']\s*(?::|\])/.test(source)) problems.push('non-relay scenario sets an ask rule')
  return problems
}

test('real_prepare caller inventory and relay opt-out match the reviewed sources', () => {
  const sources = scenarioSources()
  expect([...sources.keys()].sort()).toEqual([...Object.keys(reviewedCallers), ...aiEntries].sort())
  for (const [path, source] of sources) expect({ path, problems: inventoryProblems(path, source) }).toEqual({ path, problems: [] })
})

test.each([
  ['unreviewed relay opt-out', 'integration/new-scenario.sh', 'real_prepare 9.8.7 --permission-relay', 'relay opt-out differs from reviewed list'],
  ['lost relay opt-out', 'real-agent/test-101-fmk-real-busy.sh', 'real_prepare 9.8.7', 'relay opt-out differs from reviewed list'],
  ['lost memory relay opt-out', 'integration/test-71-fmk-real-memory.sh', 'real_prepare 9.8.7', 'relay opt-out differs from reviewed list'],
  ['Agent request', 'integration/new-scenario.sh', 'real_prepare\nreal_dm "$REAL_LABEL" "Use Agent to inspect this."', 'non-relay scenario names Agent or Task'],
  ['Task request', 'integration/new-scenario.sh', 'real_prepare\nreal_persona sample "Use Task for this work."', 'non-relay scenario names Agent or Task'],
  ['Python ask rule', 'integration/new-scenario.sh', "real_prepare\nsettings['permissions']['ask'] = ['Bash(printf probe)']", 'non-relay scenario sets an ask rule'],
  ['JSON ask rule', 'integration/new-scenario.sh', 'real_prepare\nreal_write_config \'{"permissions":{"ask":["Bash(*)"]}}\'', 'non-relay scenario sets an ask rule'],
  ['jq ask rule', 'integration/new-scenario.sh', 'real_prepare\njq \'.permissions.ask = ["Bash(*)"]\' settings.json', 'non-relay scenario sets an ask rule'],
  ['terminated new call', 'integration/new-scenario.sh', 'real_prepare;', 'unsupported real_prepare call form'],
  ['conditional relay opt-out in a reviewed caller', 'integration/test-35-fmk-real-restarts.sh', 'real_prepare\nif true; then real_prepare 9.8.7 --permission-relay; fi', 'unsupported real_prepare call form'],
])('inventory guard rejects %s', (_label, path, source, problem) => {
  expect(inventoryProblems(path!, source!)).toContain(problem!)
})

// Execute each actual caller with the real argument parser/settings writer,
// omitting native launch, credential onboarding and AD setup. No network.
const modeCases = Object.entries(reviewedCallers).map(([path, allow]) => ({
  label: path, call: prepareCalls(readFileSync(join(import.meta.dir, path), 'utf8'))[0]!,
  allow, mode: relayCallers.has(path) ? 'default' : 'dontAsk',
}))
modeCases.push(
  { label: 'explicit AI alias', call: `real_prepare 9.8.7 --ai-dont-ask ${reply}`, allow: [reply], mode: 'dontAsk' },
  { label: 'explicit relay option', call: `real_prepare 9.8.7 --permission-relay ${reply}`, allow: [reply], mode: 'default' },
  { label: 'no version or options', call: 'real_prepare', allow: [], mode: 'dontAsk' },
)
test.each(modeCases.flatMap(c => ['', 'test-model'].map(modelPin => ({ ...c, modelPin }))))('real_prepare settings for $label (model pin: "$modelPin")', ({ call, allow, mode, modelPin }) => {
  const helper = readFileSync(new URL('./integration/lib/real-scenario.sh', import.meta.url), 'utf8')
  const prepare = helper.slice(helper.indexOf('real_prepare() {')).split('\n}\n')[0]!
  const parser = prepare.slice(0, prepare.indexOf('    [[ -x '))
  const invocation = prepare.match(/^    python3 - .*<<'PY'$/m)?.[0]
  const python = prepare.match(/<<'PY'\n([\s\S]*?)\nPY/)?.[1]
  expect(invocation).toBeDefined(); expect(python).toBeDefined()
  const header = python!.slice(0, python!.indexOf('\np = pathlib.Path(config)'))
  const settings = python!.slice(python!.indexOf('settings = {'))
  const script = 'require_scenario_home() { :; }\nfail() { printf "%s\\n" "$1" >&2; exit 1; }\n'
    + parser + invocation + '\n' + header + '\n' + settings + '\nPY\n}\n'
    + call
  const root = mkdtempSync(join(tmpdir(), 'ai-permissions-')), home = join(root, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  try {
    const result = spawnSync('bash', ['-c', script], {
      env: hostSafeChildEnv(home, { tools: ['bash', 'python3'], extras: {
        SCENARIO_AD_ROOT: root, REAL_AGENT_CLAUDE_VERSION: '9.8.7', REAL_AGENT_MODEL_PIN: modelPin,
      } }), encoding: 'utf8', timeout: 5_000,
    })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    const written = JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'))
    expect(written.env?.DISABLE_PROMPT_CACHING).toBe('1')
    expect(written.permissions).toEqual({
      allow, defaultMode: mode,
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
