/** Static restart ordering only: never execute the paid AI scenario. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const script = readFileSync(join(import.meta.dir, 'real-agent/ai-scenario.sh'), 'utf8')
const baseline = 'DOWN_SOCKETS="$(case_assert socket-tickets "${SCENARIO_SLACK_RECORD}" "${REAL_LABEL}")"'
const stop = 'stop_server --stop-bots'
const start = 'start_server --live'
const launch = 'real_wait_launch "${REAL_KEY}"'
const wait = 'wait_until 60 \'new Slack socket absent\' case_assert socket-reopened "${SCENARIO_SLACK_RECORD}" "${REAL_LABEL}" "${DOWN_SOCKETS}"'
const sites = [
  {
    name: 'corpus isolation (AC11 and both AC12/AC20 phases)',
    marker: 'if [[ "${FIXTURE}" == hz_* || ( "${AI_CRITERION}" == 11 && "${FIXTURE}" == ex3_peer_bot_spoof ) ]]; then',
    input: 'slack_stub_push "${REAL_LABEL}" "${EVENT}"',
    restart: [stop, start, launch],
  },
  {
    name: 'AC12/AC20 resumed setup',
    marker: 'if [[ "${AI_DELIVERY_PHASE}" == resumed && ( "${n}" == 1 || "${FIXTURE}" == hz_* ) ]]; then',
    input: 'slack_stub_push "${REAL_LABEL}" "${EVENT}"',
    restart: ['real_prove_resume "${REAL_KEY}" typed'],
  },
  {
    name: 'AC23 resume',
    marker: 'if [[ "${stage}" == resume ]]; then',
    input: 'real_dm "${REAL_LABEL}" "Read sender attributes"',
    restart: [stop, start, launch],
  },
]
type Site = typeof sites[number]

function assertRestartSocketWait(source: string, site: Site) {
  const lines = source.split('\n').map(line => line.trim().replace(/[\t ]+/g, ' '))
    .filter(line => line !== '' && !line.startsWith('#'))
  const marker = lines.indexOf(site.marker)
  expect(marker, `${site.name}: restart block exists`).toBeGreaterThanOrEqual(0)
  const inputCommand = site.input.split(' ').slice(0, 2).join(' ') + ' '
  const input = lines.findIndex((line, i) => i > marker && line.startsWith(inputCommand))
  expect(input, `${site.name}: next push/DM exists`).toBeGreaterThan(marker)
  const region = lines.slice(marker + 1, input)
  const snapshot = region.indexOf(baseline)
  const reopened = region.findIndex(line => /^wait_until 60 '[^'\n]+' case_assert socket-reopened "\$\{SCENARIO_SLACK_RECORD\}" "\$\{REAL_LABEL\}" "\$\{DOWN_SOCKETS\}"$/.test(line))
  expect(snapshot, `${site.name}: pre-stop socket baseline`).toBeGreaterThanOrEqual(0)
  let previous = snapshot
  for (const command of site.restart) {
    const index = region.indexOf(command)
    expect(index, `${site.name}: ${command} follows prior step`).toBeGreaterThan(previous)
    previous = index
  }
  expect(reopened, `${site.name}: new socket wait follows launch before next push/DM`).toBeGreaterThan(previous)
  expect(region.indexOf('fi'), `${site.name}: barrier stays inside restart block`).toBeGreaterThan(reopened)
}

for (const site of sites) {
  const fixture = [site.marker, baseline, ...site.restart, wait, 'fi', site.input].join('\n')
  test(`${site.name} waits for a new Slack socket before its next push/DM`, () => {
    assertRestartSocketWait(script, site)
  })
  test(`${site.name} guard tolerates indentation, spacing and comment decoys`, () => {
    assertRestartSocketWait(fixture.split('\n').map(line => '\t  ' + line.replace(/ /g, '\t ')).join('\n'), site)
    assertRestartSocketWait('# ' + site.input + '\n# fi\n' + fixture, site)
  })
  const mutations: Record<string, string> = {
    'missing baseline': fixture.replace(baseline, ''),
    'commented baseline': fixture.replace(baseline, '# ' + baseline),
    'late baseline': fixture.replace(baseline + '\n', '').replace(site.restart[0]!, site.restart[0]! + '\n' + baseline),
    'baseline wrong record': fixture.replace(baseline, baseline.replace('${SCENARIO_SLACK_RECORD}', '${OTHER_RECORD}')),
    'baseline wrong label': fixture.replace(baseline, baseline.replace('${REAL_LABEL}', 'corpuspeer')),
    'baseline wrong variable': fixture.replace(baseline, baseline.replace('DOWN_SOCKETS=', 'OTHER_SOCKETS=')),
    'missing wait': fixture.replace(wait, ''),
    'commented wait': fixture.replace(wait, '# ' + wait),
    'early wait': fixture.replace(wait + '\n', '').replace(site.restart.at(-1)!, wait + '\n' + site.restart.at(-1)!),
    'late wait': fixture.replace(wait + '\n', '') + '\n' + wait,
    'wait outside block': fixture.replace(wait + '\n', '').replace('fi', 'fi\n' + wait),
    'wait wrong bound': fixture.replace(wait, wait.replace('60', '30')),
    'wait wrong record': fixture.replace(wait, wait.replace('${SCENARIO_SLACK_RECORD}', '${OTHER_RECORD}')),
    'wait wrong label': fixture.replace(wait, wait.replace('${REAL_LABEL}', 'corpuspeer')),
    'wait wrong baseline': fixture.replace(wait, wait.replace('${DOWN_SOCKETS}', '${OTHER_SOCKETS}')),
    'missing launch/resume': fixture.replace(site.restart.at(-1)!, ''),
  }
  test.each(Object.entries(mutations))(`${site.name} guard rejects %s`, (_name, changed) => {
    expect(() => assertRestartSocketWait(changed, site)).toThrow()
  })
}
