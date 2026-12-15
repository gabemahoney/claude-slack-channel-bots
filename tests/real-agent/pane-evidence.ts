/** Human-only pane retention. Secret checks never supply agent state or a verdict. */
import { closeSync, constants, existsSync, openSync, writeFileSync } from 'node:fs'

/** Decode before checking wrapped/capture-boundary fragments. No raw bytes reach disk. */
export async function retainPaneEvidence(path: string, envelope: string, env: Record<string, string | undefined>) {
  const { debugLogRedactor } = await import('./real-debug-log.ts')
  const compact = (text: string) => text.replace(/[\s\p{White_Space}]/gu, '')
  const fragments = new Set<string>()
  for (const [name, value] of Object.entries(env)) {
    if (!/KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL/i.test(name) || !value) continue
    const secret = compact(value)
    for (let i = 0; i + 8 <= secret.length; i++) fragments.add(secret.slice(i, i + 8))
  }
  const hasFragment = (text: string) => {
    const pane = compact(text)
    for (let i = 0; i + 8 <= pane.length; i++) if (fragments.has(pane.slice(i, i + 8))) return true
    return false
  }
  // Fewer than eight characters: even the fixed marker cannot contain an
  // eight-character secret fragment. Keep this path free of further transforms.
  let retained = '[omit]\n'
  try {
    const value = JSON.parse(envelope)
    if (typeof value?.pane === 'string' && !hasFragment(value.pane)) {
      const redact = debugLogRedactor(env)
      const masked = value.pane.split('\n').map(redact).join('\n')
      // A masking marker could itself coincide with a known credential fragment.
      if (!hasFragment(masked)) retained = masked
    }
  } catch { /* Malformed envelopes are withheld, never retained as raw text. */ }
  // Same exclusive/private/no-symlink creation as the debug sink, with no
  // subsequent log-line transformations that could reintroduce a fragment.
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, retained) } finally { closeSync(fd) }
}

if (import.meta.main) {
  if (!existsSync('/etc/cscb-ci-image')) process.exit(1)
  let envelope = ''
  try { envelope = await Bun.stdin.text() } catch { /* Treat unreadable input as malformed. */ }
  try { await retainPaneEvidence(process.argv[2]!, envelope, process.env) }
  catch { process.exitCode = 1 }
}
