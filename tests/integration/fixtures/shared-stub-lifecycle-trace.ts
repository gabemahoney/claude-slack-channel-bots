/** Image-only preload for the shared recovery scenarios' real AD calls.
 * No calls, agent/store mutation, binary replacement or native mock. */
import { existsSync, realpathSync, openSync, fstatSync, writeSync, closeSync, constants } from 'node:fs'
import { join, resolve, sep } from 'node:path'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: lifecycle trace requires CI image')
  process.exit(2)
}
const { installLifecycleTrace } = await import('./shared-stub-lifecycle.ts')
const root = realpathSync(process.env.SCENARIO_ROOT!)
if (!root.startsWith('/tmp/test-') || resolve(root) !== root) throw new Error('lifecycle trace requires scenario scratch')
const directory = realpathSync(join(root, 'evidence'))
if (!directory.startsWith(root + sep)) throw new Error('lifecycle trace outside scratch')
const path = join(directory, 'covered-lifecycle.jsonl')
const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
installLifecycleTrace(Client.prototype, row => {
  const fd = openSync(path, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > 4 * 1024 * 1024) throw new Error('lifecycle trace file invalid')
    // Each compact record is a single O_APPEND write, including concurrent
    // daemon/helper observations. No payload, error text or environment.
    const text = JSON.stringify(row) + '\n'
    if (writeSync(fd, text) !== Buffer.byteLength(text)) throw new Error('lifecycle trace incomplete')
  } finally { closeSync(fd) }
})
