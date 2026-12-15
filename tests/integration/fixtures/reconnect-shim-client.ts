/** Real client -> verbatim real shim -> inert JSON stub. Run only through
 * reconnect-shim-controls.ts in a disposable HOME; never discover native AD. */
import assert from 'node:assert/strict'
import { copyFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from 'agent-director'
import { DEFAULT_STORE_PATH } from '../../../src/agent-director-startup.ts'
import { makeFilteredAdLogger } from '../../../src/agent-director-logger.ts'
import { COVERED_AD_VERSION } from '../../test-helpers/agent-director-versions.ts'

const [root, shimSource] = process.argv.slice(2)
assert(root && shimSource)
mkdirSync(root, { recursive: true })
const shim = join(root, 'agent-director')
copyFileSync(shimSource, shim); chmodSync(shim, 0o700)
const versionReply = JSON.stringify({ version: COVERED_AD_VERSION, commit: 'inert', config_dir: 'inert' })
// No store/HOME/tmux operations. Small inert command latency leaves room for
// whole-millisecond modeled log evidence between the actual shim calls.
writeFileSync(join(root, 'agent-director.real'), `#!/bin/bash -p
while (( $# )); do
  case "$1" in
    --store-path|--home|--tmux-command|--create-if-missing) shift 2 ;;
    --store-path=*|--home=*|--tmux-command=*|--create-if-missing=*) shift ;;
    *) break ;;
  esac
done
/usr/bin/sleep 0.02
case "$1" in
  version|--version) printf '%s\\n' '${versionReply}' ;;
  pause|send-keys) printf '{}\\n' ;;
  spawn) printf '{"instance_id":"cscb_mcp","pre_trust":"ok"}\\n' ;;
  resume) printf '{"status":"error","err_name":"ErrJsonlNeverWritten","err_description":"inert no transcript"}\\n' >&2; exit 1 ;;
  *) exit 72 ;;
esac
`, { mode: 0o700 })
// Exactly buildAdClientOptions(undefined), plus the explicit inert CLI path.
const options = { storePath: DEFAULT_STORE_PATH, createIfMissing: true, logger: makeFilteredAdLogger(console), _cliPath: shim }
const client = await Client.create(options as Parameters<typeof Client.create>[0])
const text = 'server restart reconnect ' + 'message-body-private-'.repeat(10)
try {
  for (let i = 0; i < 4; i++) {
    const instance_id = 'cscb_mcp'
    await client.pause({ instance_id, only_if_waiting: true } as Parameters<typeof client.pause>[0])
    try { await client.resume({ instance_id, delivery: 'typed' }); assert.fail('inert resume must refuse') }
    catch (error) { assert.equal((error as { errName?: string }).errName, 'ErrJsonlNeverWritten') }
    await client.spawn({ instance_id, cwd: root, agent: 'claude', delivery: 'typed', reuse_finished: true })
    const params: Parameters<typeof client.sendKeys>[0] = { instance_id, text: i ? 'later covered variant ' + i : text,
      caller_uuid: 'ee2055fe-d837-43bb-9b00-afcf8c78cf86', delivery_request_id: 'reconnect-proof-' + i,
      send_mode: 'steer_turn', confirmed_delivery: true }
    await client.sendKeys(params)
  }
  console.log('RECORDED::' + JSON.stringify({ text, storePath: options.storePath, createIfMissing: options.createIfMissing,
    shimLog: readFileSync(join(root, 'agent-director-shim.log'), 'utf8') }))
} finally { client.close() }
