import { expect, spyOn } from 'bun:test'
import fs, * as nodeFs from 'node:fs'

type ReadKind = 'file' | 'chunk'
type ReadSpy = { mock: { calls: unknown[] }; mockClear(): void; mockRestore(): void }

/** Bun exposes separate default and namespace bindings. Exercise each against
 * a harmless file before measuring reads of an untrusted login alias. */
export async function withLoginReadSpies(
  clean: string,
  check: (reads: (kind?: ReadKind) => number, clear: () => void) => void | Promise<void>,
) {
  const readers: { kind: ReadKind; spy: ReadSpy }[] = []
  const clear = () => { for (const { spy } of readers) spy.mockClear() }
  const reads = (kind?: ReadKind) => readers.filter(r => !kind || r.kind === kind).reduce((n, r) => n + r.spy.mock.calls.length, 0)
  try {
    for (const api of [nodeFs, fs]) {
      readers.push({ kind: 'file', spy: spyOn(api, 'readFileSync') })
      readers.push({ kind: 'chunk', spy: spyOn(api, 'readSync') })
      expect(api.readFileSync(clean).length).toBeGreaterThan(0)
      const fd = api.openSync(clean, 'r')
      try { expect(api.readSync(fd, Buffer.alloc(1), 0, 1, 0)).toBe(1) }
      finally { api.closeSync(fd) }
    }
    for (const { spy } of readers) expect(spy.mock.calls.length).toBeGreaterThan(0)
    clear()
    await check(reads, clear)
  } finally { for (const { spy } of readers.reverse()) spy.mockRestore() }
}
