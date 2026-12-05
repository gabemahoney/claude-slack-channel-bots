import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** The native busy-send client publicly exports ErrCantSend. Read its shipped
 * contract independently of the serializer's argv (and of the version stamp,
 * which the development overlay retains until publication). This remains true
 * when the released client replaces the overlay at the published-client gate. */
export function clientHasBusySend(packagePath?: string): boolean {
  const entry = packagePath ? join(resolve(packagePath), 'dist/index.js') : Bun.resolveSync('agent-director', import.meta.dir)
  const declarations = readFileSync(join(dirname(entry), 'index.d.ts'), 'utf8')
  return /export\s*\{[^}]*\bErrCantSend\b[^}]*\}\s*from\s*["']\.\/errors\.js["']/s.test(declarations)
}
