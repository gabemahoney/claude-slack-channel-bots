/** Bundle the real client and CSCB option dependencies with one identity.
 * The parent supplies a disposable HOME; all executables here are inert. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const repo = resolve(import.meta.dir, '../../..')
const clientEntry = process.argv[2] ? join(resolve(process.argv[2]), 'dist/index.js') : Bun.resolveSync('agent-director', repo)
const root = mkdtempSync(join(process.env.HOME!, 'reconnect-shim-'))
try {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'reconnect-shim-client.ts')],
    target: 'bun', packages: 'external', outdir: root,
    plugins: [{ name: 'explicit-inert-client', setup(build) {
      build.onResolve({ filter: /^agent-director$/ }, () => ({ path: clientEntry }))
    } }],
  })
  assert(built.success, built.logs.map(String).join('\n'))
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  const child = spawnSync(process.execPath, ['--no-install', join(root, 'reconnect-shim-client.js'),
    join(root, 'wire'), join(import.meta.dir, 'agent-director-shim.sh')], { encoding: 'utf8', timeout: 30000 })
  process.stdout.write(child.stdout); process.stderr.write(child.stderr)
  assert.equal(child.status, 0, 'inert real-shim client must complete')
} finally { rmSync(root, { recursive: true, force: true }) }
