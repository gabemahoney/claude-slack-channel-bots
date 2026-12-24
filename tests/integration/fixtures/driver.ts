/** Real AD fresh/resume lifecycle and an unanswered startup hold. No native UI reads. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { captureLiveLife, sessionPresent, waitForLifeExit, type EndedLife } from './ended-life.ts'
if (!existsSync('/etc/cscb-ci-image')) throw new Error('CI image required')
const { readDriverRow, waitForDriverState } = await import('./driver-read-retry.ts')
const { isStoreBusyEnvelope } = await import('./ad-read-retry.ts')
const PKG = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
const { AgentDirectorError } = await import(import.meta.resolve('agent-director', join(PKG, 'src/agent-director-client.ts')))
const { runAgentDirectorStartupGate } = await import(`${PKG}/src/agent-director-startup.ts`)
const { initOutageState } = await import(`${PKG}/src/outage-state.ts`)
const { installSlackChannelBotTemplate } = await import(`${PKG}/src/agent-director-template.ts`)
const { spawnForPersona, setCscbServerLabelValue, setSystemPromptPreparer, setDeliveryPersonaLookup } = await import(`${PKG}/src/session-manager.ts`)
const { cscbServerLabelValue, personaInstanceId, personaKey } = await import(`${PKG}/src/persona-identity.ts`)
const { resolvePersonaConfig, resolveServerStateDir, isSupportedPersona, DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS } = await import(`${PKG}/src/config.ts`)
const { createLaunchPromptPreparer } = await import(`${PKG}/src/bot-system-prompt.ts`)
const { getClient } = await import(`${PKG}/src/agent-director-client.ts`)
const PERSONA_NAME = process.env.DRIVER_PERSONA ?? 'resume_test'
const PERSONA_CHANNEL = process.env.DRIVER_PERSONA_CHANNEL ?? 'C0RESUME1'
const WORKING_DIRECTORY = process.env.DRIVER_WORKING_DIRECTORY ?? '/tmp/test-repo-resume'
const UNUSED_CREDENTIALS_FILE = '/tmp/test-4-unused-credentials.json'
const readClock = { now: () => performance.now(), sleep: (ms: number) => Bun.sleep(ms) }
const isBusy = (error: unknown) => isStoreBusyEnvelope(error, AgentDirectorError)
function driverFail(reason: string): never { console.log(`DRIVER_FAIL: ${reason}`); process.exit(1) }
function expectAction(phase: string, action: string, expected: string) {
  if (action !== expected) driverFail(`${phase} unexpected launch action`)
}
async function waitState(instance: string, allowed: string[]) {
  return waitForDriverState(() => getClient().get({ instance_id: instance }), allowed,
    readClock.now() + 90000, isBusy, readClock)
}
// Barrier failures name their cause (tmux exit and diagnostic label, process
// probe, or the exit deadline), never one generic message.
function barrierError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
function captureLife(phase: string, row: Parameters<typeof captureLiveLife>[0]): EndedLife {
  try { return captureLiveLife(row) }
  catch (error) { driverFail(`${phase.toLowerCase()} ${barrierError(error)}`) }
}
async function exitBarrier(phase: string, life: EndedLife) {
  try {
    if (sessionPresent(life)) console.log(`DRIVER: ${phase}_OLD_SESSION_PRESENT_AT_ENDED`)
    await waitForLifeExit(life)
  } catch (error) { driverFail(`${phase.toLowerCase()} ${barrierError(error)}`) }
}
async function main() {
  const personaCfg: import('../../../src/config.ts').PersonaConfig = resolvePersonaConfig(
    {
      personas: [
        {
          name: PERSONA_NAME,
          agent: 'claude', agent_delivery: 'busy_send',
          credentials_file: UNUSED_CREDENTIALS_FILE,
          working_directory: WORKING_DIRECTORY,
          channels: [{ id: PERSONA_CHANNEL, delivery: 'all' }],
          permission_prompts: PERSONA_CHANNEL,
        },
      ],
      bind: '127.0.0.1',
      port: 3100,
    },
    WORKING_DIRECTORY,
  )
  const key = personaKey(PERSONA_NAME)
  const persona = personaCfg.personas.find((p: { key: string }) => p.key === key)
  if (personaCfg.personas.length !== 1 || !persona) {
    driverFail(`config: expected one persona with key ${key}, got ${personaCfg.personas.length}`)
  }
  if (!isSupportedPersona(persona)) driverFail('config: expected a supported persona')

  // Real AD Client via the production startup gate (installs the singleton).
  await runAgentDirectorStartupGate()

  // spawnForPersona goes through withSpawnDetection/withOutageDetection, which
  // need outage-state wired. The persona notice hook is log-only (no Slack in CI).
  initOutageState({
    getClient,
    notify: (key: string, text: string) => {
      console.error(`[driver] outage-notice persona=${key}: ${text}`)
    },
  })

  const stateDir = resolveServerStateDir()
  mkdirSync(stateDir, { recursive: true })
  setCscbServerLabelValue(cscbServerLabelValue(realpathSync(stateDir)))

  setDeliveryPersonaLookup((wanted: string) => personaCfg.personas.find((p) => p.key === wanted && isSupportedPersona(p)), () => personaCfg)
  // Exercise the same template and launch prompt preparer as the daemon; its
  // one configuration is both the persona's and the applied top level.
  if (typeof createLaunchPromptPreparer !== 'function') driverFail('the installed package exports no createLaunchPromptPreparer')
  setSystemPromptPreparer(createLaunchPromptPreparer({
    appliedConfig: () => personaCfg,
    stateDir,
    removeLegacyReplyHooks: () => {},
    log: (line: string) => console.error(line),
  }))
  await installSlackChannelBotTemplate()


  const instanceId = personaInstanceId(key)
  const fresh = await spawnForPersona(persona, personaCfg, true)
  expectAction('phase1', fresh.action, 'spawned')
  const first = await waitState(instanceId, ['waiting'])
  if (!first.session_id) driverFail('fresh launch has no AD session identity')
  console.log(`DRIVER: SESSION_ID ${first.session_id}`)
  console.log('DRIVER: PHASE1_OK')
  const firstLife = captureLife('PHASE1', first)
  await getClient().sendKeys({ instance_id: instanceId, text: '__CSCB_TEST_EXIT__' })
  const ended = await waitState(instanceId, ['ended', 'missing'])
  if (!ended.session_id) driverFail('terminal row has no AD session identity')
  console.log('DRIVER: PRECONDITION_OK')
  await exitBarrier('PHASE2', firstLife)
  const resumed = await spawnForPersona(persona, personaCfg, true)
  expectAction('phase2', resumed.action, 'resumed')
  const second = await waitState(instanceId, ['waiting'])
  if (second.session_id !== first.session_id) driverFail('phase2 changed AD session identity')
  console.log('DRIVER: PHASE2_OK')
  const secondLife = captureLife('PHASE2', second)
  await getClient().sendKeys({ instance_id: instanceId, text: '__CSCB_TEST_EXIT__' })
  await waitState(instanceId, ['ended', 'missing'])
  await exitBarrier('PHASE3', secondLife)
  const modeFile = process.env.DRIVER_STUB_MODES_FILE
  if (!modeFile) driverFail('missing private stub mode file')
  writeFileSync(modeFile, `manual-start\t${WORKING_DIRECTORY}\n`)
  const trailPath = join(homedir(), '.config', 'agent-director', 'ad-trail.jsonl')
  const before = readFileSync(trailPath, 'utf8').split('\n').length
  const held = await spawnForPersona(persona, personaCfg, false)
  expectAction('phase3', held.action, 'resumed')
  const pending = await waitState(instanceId, ['pending'])
  if (pending.session_id !== first.session_id) driverFail('phase3 changed AD session identity')
  // No startup handler should type or read UI, including after its former first poll.
  await Bun.sleep(2000)
  const row = await readDriverRow(() => getClient().get({ instance_id: instanceId }),
    readClock.now() + DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS, isBusy, readClock)
  if (row.state !== 'pending') driverFail('unanswered startup hold unexpectedly reported in')
  const calls = readFileSync(trailPath, 'utf8').split('\n').slice(before - 1).filter(Boolean).map(line => JSON.parse(line))
  if (calls.some(r => r.instance_id === instanceId && ['ad.send_keys.called', 'ad.read_pane.called'].includes(r.event)))
    driverFail('startup hold caused native pane access or automatic keys')
  console.log('DRIVER: STARTUP_HOLD_UNANSWERED_OK')
  await getClient().kill({ instance_id: instanceId })
  console.log('DRIVER: DONE')
  process.exit(0)
}
main().catch(() => driverFail('AD lifecycle driver failed'))
