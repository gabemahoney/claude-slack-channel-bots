/** D1 containment checks. Importing does no I/O; probes are injected. */
import { isAbsolute, relative, resolve } from 'node:path'
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, realpathSync, unlinkSync, writeSync, ftruncateSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { checkScratchLogin, CODEX_LOGIN_TARGET, type LoginRead } from '../../ci-live/lib/codex-auth.ts'
import { BOT_SCAN_LINE_MAX, BOT_SCAN_MATCH_MAX, botHeaderFactRank, type BotScanFacts, type BotScanMatch, type BotScanDiagnostics } from './codex-bot-catalogue.ts'

const CODEX_VERSION = '0.179.0'
export const CODEX_NATIVE = `/opt/codex/${CODEX_VERSION}/codex`
export const CODEX_AUTH_MOUNT = CODEX_LOGIN_TARGET
export const CODEX_NO_REPLY = "In this test there is no reply tool; answer only as the test's instructions say."

/** The runner authenticates the image's verifier. It checks the selected
 * executable and the complete release tree, including the companion binaries.
 * Only its exact, successful one-line response may leave this boundary. */
export function verifyCodexInstall(run: (argv: string[]) => {
  success: boolean; exitCode: number; stdout: Uint8Array
}) {
  const expected = {
    version: CODEX_VERSION,
    target: 'x86_64-unknown-linux-musl',
    archiveSha256: '415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf',
    executable: `/opt/codex/${CODEX_VERSION}/bin/codex`,
  }
  try {
    const selected = CODEX_NATIVE
    const { success, exitCode, stdout } = run(['/bin/bash', '/opt/cscb-ci/install-real-codex.sh', '--verify', selected])
    if (success !== true || exitCode !== 0 || !Buffer.from(JSON.stringify(expected) + '\n').equals(stdout)) return
    return { selected, release: JSON.parse(Buffer.from(stdout).toString('utf8')) as typeof expected }
  } catch { return } // Never expose a raw verifier error, path or output.
}

export function under(root: string, path: string): boolean {
  const part = relative(root, path)
  return part !== '' && part !== '..' && !part.startsWith('../') && !isAbsolute(part)
}

/** A retired native rollout is the only capture input. Refuse path aliases,
 * non-files, links, oversized/changing files and reads outside this scratch
 * home before returning bytes to the in-container projection. */
export type CodexCaptureScan = ((text: string | Buffer, artifact?: BotScanFacts['scanArtifact']) => void) & {
  header?(key: 'headerAccount' | 'headerUser', value: unknown, maskable: boolean, line: number): boolean
  canMask?(): boolean
  headerAvailable?(): boolean
  inspect?(text: string | Buffer, artifact?: BotScanFacts['scanArtifact']): void
}

export function readCodexCapture(home: string, path: string, scan?: CodexCaptureScan): Buffer {
  try {
    const root = join(home, 'sessions'), limit = 32 * 1024 * 1024
    if (!under(root, path) || realpathSync(path) !== path || realpathSync(root) !== root) throw new Error()
    const before = lstatSync(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid!() || before.size > limit) throw new Error()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error()
      const bytes = Buffer.alloc(before.size)
      let offset = 0
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (!n) throw new Error()
        offset += n
      }
      const after = lstatSync(path), final = fstatSync(fd)
      if (!after.isFile() || after.isSymbolicLink() || after.nlink !== 1 || after.dev !== before.dev || after.ino !== before.ino
        || final.size !== before.size || final.mtimeMs !== before.mtimeMs || after.size !== before.size || realpathSync(path) !== path) throw new Error()
      // Validate every span before changing this single guarded allocation.
      // A refusal scans the original bytes; no raw buffer copy is retained.
      const masks: [number, number][] = []
      const fields = [['creator_account_id', 'headerAccount'], ['creator_user_id', 'headerUser']] as const
      // Keep structural key observations before consulting JSON.parse's
      // selected values. A discarded payload must not turn an ID into absent.
      const structure = (line: string) => {
        const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g
        let depth = 0, payloadDepth = 0, rootObject = false, pending: string | undefined
        let typeCount = 0, payloadCount = 0, typeValues = 0, header = false, ambiguousRoot = false, ambiguousCreator = false, escapedType = false
        const creatorCounts = new Map<string, number>()
        for (let match; (match = tokens.exec(line));) {
          const raw = match[0]
          if (raw === '{' || raw === '[') {
            if (depth === 0) rootObject = raw === '{'
            if (rootObject && depth === 1 && pending === 'payload' && raw === '{') {
              payloadDepth = 2; creatorCounts.clear()
            }
            depth++; continue
          }
          if (raw === '}' || raw === ']') { if (depth === payloadDepth) payloadDepth = 0; depth--; continue }
          if (raw === ',') { if (depth === 1) pending = undefined; continue }
          if (!raw.startsWith('"')) continue
          let next = tokens.lastIndex
          while (next < line.length && /\s/.test(line[next])) next++
          if (line[next] !== ':') {
            if (rootObject && depth === 1 && pending === 'type') {
              typeValues++; header ||= JSON.parse(raw) === 'session_meta'
            }
            continue
          }
          const key = JSON.parse(raw), escaped = raw !== JSON.stringify(key)
          if (rootObject && depth === 1) {
            pending = key
            if (key === 'type') { typeCount++; ambiguousRoot ||= escaped; escapedType ||= escaped }
            if (key === 'payload') { payloadCount++; ambiguousRoot ||= escaped }
          } else if (payloadDepth && depth === payloadDepth && fields.some(([name]) => name === key)) {
            const count = (creatorCounts.get(key) ?? 0) + 1; creatorCounts.set(key, count)
            ambiguousCreator ||= escaped || count > 1
          }
        }
        return { header, ambiguous: ambiguousRoot || typeCount > 1 || payloadCount > 1 || ambiguousCreator,
          typeEstablished: rootObject && typeCount === 1 && typeValues === 1 && !escapedType }
      }
      let start = 0, lineNumber = 1, rejected = false
      while (start < bytes.length) {
        const newline = bytes.indexOf(10, start), end = newline < 0 ? bytes.length : newline
        const rawLine = bytes.subarray(start, end)
        const malformed = () => {
          for (const [key, fact] of fields) if (rawLine.includes(`"${key}"`)) {
            rejected = true; scan?.header?.(fact, {}, false, lineNumber)
          }
        }
        // Partial ordinary tails retain their established bounded behavior.
        if (newline < 0) { malformed(); break }
        try {
          const line = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawLine), row = JSON.parse(line)
          const shape = structure(line), ambiguousHeader = shape.header && shape.ambiguous
          const unknownTypeCreator = !shape.typeEstablished && fields.some(([key]) => rawLine.includes(`"${key}"`))
          if (ambiguousHeader || unknownTypeCreator) {
            rejected = true
            for (const [, fact] of fields) scan?.header?.(fact, {}, false, lineNumber)
          } else if (row?.type === 'session_meta') {
            // Depth-specific uniqueness is established above. The exact
            // creator key/value spelling must still be unique in this line.
            for (const [key, fact] of fields) {
              const value = row.payload?.[key]
              const needle = typeof value === 'string' ? `"${key}":"${value}"` : ''
              const index = needle ? line.indexOf(needle) : -1
              const maskable = typeof value === 'string' && /^[\x20-\x21\x23-\x5b\x5d-\x7e]*$/.test(value)
                && index >= 0 && line.indexOf(needle, index + 1) < 0
                && !/\s/.test(line.replace(/"(?:[^"\\]|\\.)*"/g, '')) && scan?.canMask?.() !== false
              const badClass = scan?.header?.(fact, value, maskable, lineNumber) === true
              if (value != null && !maskable || badClass) rejected = true
              if (maskable && !badClass) {
                const offset = start + Buffer.byteLength(line.slice(0, index)) + key.length + 4
                masks.push([offset, offset + Buffer.byteLength(value)])
              }
            }
          }
        } catch { malformed() }
        start = end + 1; lineNumber++
      }
      if (rejected) {
        // Diagnostic scans keep matching despite a prior sticky refusal. The
        // ordinary exact scanner still throws, and no bytes escape either way.
        if (scan?.inspect) scan.inspect(bytes, 'rollout')
        else try { scan?.(bytes, 'rollout') } catch { /* sticky facts already recorded */ }
        throw scratchRefusal()
      }
      for (const [from, until] of masks) bytes.fill(0x7e, from, until)
      return bytes
    } finally { closeSync(fd) }
  } catch { throw new Error('Codex receipt capture file unavailable or invalid') }
}

export function codexContainment(env: Record<string, string | undefined>, realpath: (path: string) => string) {
  if (env.TMUX !== undefined) throw new Error('TMUX must be unset')
  const root = env.SCENARIO_ROOT, home = env.HOME, tmux = env.TMUX_TMPDIR, model = env.CODEX_TEST_MODEL
  if (!root || !home || !tmux || ![root, home, tmux].every(isAbsolute)) throw new Error('scratch root, HOME and TMUX_TMPDIR are required')
  if (!under('/tmp', resolve(root)) || !under(root, home) || !under(root, tmux)) throw new Error('HOME and TMUX_TMPDIR must be under the scratch root in /tmp')
  const actualRoot = realpath(root), actualHome = realpath(home), actualTmux = realpath(tmux)
  if (!under(realpath('/tmp'), actualRoot) || !under(actualRoot, actualHome) || !under(actualRoot, actualTmux)) throw new Error('scratch paths escape after resolution')
  if (!model || !/^[A-Za-z0-9._:/-]+$/.test(model)) throw new Error('CODEX_TEST_MODEL must be a safe selected model')
  return { root: actualRoot, home: actualHome, tmux: actualTmux, model }
}

export function codexArguments(model: string): string[] {
  if (!/^[A-Za-z0-9._:/-]+$/.test(model)) throw new Error('invalid selected Codex model')
  // rust-v0.166.0, 6ff1e1ca3b30fc8b914720681fcf5fe62e95f856:
  // codex-rs/tui/src/app/startup_prompts.rs:273-280 returns before optional
  // tooltip persistence. Instructions live in AGENTS.md; b.e37 readiness
  // precedes genuine input and must not depend on a startup prompt.
  return ['-c', `model="${model}"`, '-c', 'check_for_update_on_startup=false', '-c', 'cli_auth_credentials_store="file"', '-c', 'tui.show_tooltips=false',
    '--disable=mentions_v2', '-a', 'never', '-s', 'workspace-write']
}

/** Only the scenario AD config is written by the harness. */
export function configureScratchCodex(root: string, home: string, selected: string) {
  if (selected !== CODEX_NATIVE && selected !== join(root, 'bin/codex-bot-native')) throw new Error('invalid Codex selector')
  const config = join(home, '.config/agent-director/config.toml')
  if (!under(root, realpathSync(dirname(config)))) throw new Error('agent-director config parent escapes scratch')
  let absent = false
  try {
    const stat = lstatSync(config)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !under(root, realpathSync(config))) throw new Error('agent-director config is not private')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    absent = true
  }
  const fd = openSync(config, constants.O_RDWR | constants.O_NOFOLLOW | (absent ? constants.O_CREAT | constants.O_EXCL : 0), 0o600)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('agent-director config is not private')
    const previous = readFileSync(fd, 'utf8').replace(/^\[launch\][\s\S]*?(?=^\[|$(?![\s\S]))/gm, '')
    const bytes = Buffer.from(`${previous}\n[launch]\ncodex_path = ${JSON.stringify(selected)}\n`)
    // Reading advanced the fd offset: write explicitly from byte zero.
    writeSync(fd, bytes, 0, bytes.length, 0)
    ftruncateSync(fd, bytes.length)
  } finally { closeSync(fd) }
}

type CheckPhase = 'absent' | 'active' | 'cleaned'
export type LoginRequest = (root: string, operation: 'activate' | 'observe' | 'finish' | 'fail',
  home: string, stopped?: () => boolean) => Promise<void>

/** Shared with the runner. Only verified metadata may reach a checkpoint. */
export function scratchCodexContract(home: string, authPhase: CheckPhase, fsType?: (path: string) => number, observed?: LoginRead) {
  checkScratchLogin(home, authPhase === 'active' ? 'active' : 'absent', fsType, observed)
  let scratchConfigPresent = true
  try { lstatSync(join(home, 'config.toml')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw scratchRefusal()
    scratchConfigPresent = false
  }
  return { authPhase, privateRegular: authPhase === 'active', privateHome: true, scratchConfigPresent }
}

/** Keep every observed generation in this process only. A failed read or
 * match is sticky, including when a projection would have hidden the leak. */
export function createCodexScan() {
  const values = new Set<string>()
  const sources = new Map<string, { field: BotScanFacts['scanField']; refusal: BotScanFacts['scanRefusal'] }>()
  let unsafe = false
  let first: BotScanFacts | null = null
  const matches = new Map<string, BotScanMatch>()
  const headerSources = new Map<string, { field: NonNullable<BotScanFacts['scanField']>; refusal: BotScanMatch[2] }[]>()
  let headerAvailable = true
  let headerAccount: BotScanDiagnostics['headerAccount'] = 'absent', headerUser: BotScanDiagnostics['headerUser'] = 'absent'
  const bucket = (length: number): NonNullable<BotScanFacts['scanLength']> => length < 4 ? '1-3' : length < 8 ? '4-7'
    : length < 16 ? '8-15' : length < 32 ? '16-31' : length < 64 ? '32-63' : '64+'
  const remember = (facts: BotScanFacts) => {
    first ??= Object.freeze(facts); unsafe = true
    if (facts.scanField && facts.scanLength && facts.scanRefusal.startsWith('known-')) {
      const tuple: BotScanMatch = [facts.scanArtifact, facts.scanField, facts.scanRefusal as BotScanMatch[2], facts.scanLength]
      matches.set(JSON.stringify(tuple), tuple)
    }
  }
  function inspect(text: string | Buffer, scanArtifact: BotScanFacts['scanArtifact'] = 'other') {
    if (!first && (unsafe || !values.size)) remember(state(unsafe ? 'invalidated' : 'unseeded', scanArtifact))
    for (const value of values) if (text.includes(value)) {
      const source = sources.get(value)!, offset = text.indexOf(value)
      let line = 1
      for (let i = 0; i < offset && line <= BOT_SCAN_LINE_MAX; i++) if (typeof text === 'string' ? text[i] === '\n' : text[i] === 10) line++
      remember({ scanRefusal: source.refusal, scanArtifact, scanField: source.field,
        scanLength: bucket(Buffer.byteLength(value)), scanLine: line <= BOT_SCAN_LINE_MAX ? line : null })
    }
  }
  function header(key: 'headerAccount' | 'headerUser', value: unknown, maskable: boolean, line: number) {
    if (value != null && !maskable) headerAvailable = false
    if (!first && unsafe) remember(state('invalidated', 'rollout'))
    const entries = typeof value === 'string' ? headerSources.get(value) : undefined
    const forbidden: { field: NonNullable<BotScanFacts['scanField']>; refusal: BotScanMatch[2]; length: number }[] = []
    // A safe mask must not hide a known spelling embedded inside another ID.
    // Account identity is allowed only as the entire literal creator value.
    if (typeof value === 'string') for (const spelling of values) if (value.includes(spelling)) {
      for (const source of headerSources.get(spelling)!) if (source.field !== 'account'
          || source.refusal !== 'known-literal' || value !== spelling) forbidden.push({ ...source, length: Buffer.byteLength(spelling) })
    }
    for (const source of forbidden) remember({ scanRefusal: source.refusal, scanArtifact: 'rollout', scanField: source.field,
      scanLength: bucket(source.length), scanLine: line <= BOT_SCAN_LINE_MAX ? line : null })
    const outcome = value == null ? 'absent' : !maskable || forbidden.some(source => source.field === 'account') ? 'unmaskable'
      : forbidden.length ? `known-${forbidden[0].field}` : entries?.length ? 'known-account' : 'unknown'
    // Keep the strongest observation across repeated reads and resumed headers.
    if (key === 'headerAccount') {
      const next = outcome.startsWith('known-') && outcome !== 'known-account' ? 'unmaskable' : outcome
      if (botHeaderFactRank(next) > botHeaderFactRank(headerAccount)) headerAccount = next as typeof headerAccount
    } else if (botHeaderFactRank(outcome) > botHeaderFactRank(headerUser)) headerUser = outcome as typeof headerUser
    return forbidden.length > 0
  }
  function refuse(facts: BotScanFacts): never { remember(facts); throw scratchRefusal() }
  const state = (scanRefusal: 'invalidated' | 'unseeded', scanArtifact: BotScanFacts['scanArtifact'] = 'other'): BotScanFacts =>
    ({ scanRefusal, scanArtifact, scanField: null, scanLength: null, scanLine: null })
  function field(path: string[]): BotScanFacts['scanField'] {
    const key = path.at(-1)!.toLowerCase().replace(/[_. -]/g, '')
    const known: Record<string, BotScanFacts['scanField']> = { accesstoken: 'access', refreshtoken: 'refresh',
      idtoken: 'identity', accountid: 'account', apikey: 'api', openaiapikey: 'api',
      loginownerid: 'login-owner', tokentype: 'token-type' }
    if (Object.hasOwn(known, key)) return known[key]!
    if (path.at(-2)?.toLowerCase().replace(/[_. -]/g, '') === 'oauthprovenance') {
      if (key === 'issuer') return 'oauth-issuer'
      if (key === 'clientid') return 'oauth-client-id'
    }
    // An arbitrary string in a credential container is not proved metadata.
    return 'other-sensitive'
  }
  function retain(value: unknown, sensitive = false, path: string[] = []) {
    if (typeof value === 'string' && sensitive && value) {
      const add = (spelling: string, refusal: BotScanFacts['scanRefusal']) => {
        values.add(spelling)
        const entry = { field: field(path)!, refusal: refusal as BotScanMatch[2] }, all = headerSources.get(spelling) ?? []
        if (!all.some(source => source.field === entry.field)) all.push(entry)
        headerSources.set(spelling, all)
        if (!sources.has(spelling)) sources.set(spelling, { field: field(path), refusal })
      }
      add(value, 'known-literal')
      add(JSON.stringify(value).slice(1, -1), 'known-json-escaped')
      add(encodeURIComponent(value), 'known-uri-encoded')
    } else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) retain(entry, sensitive || /token|api.?key|secret/i.test(key), [...path, key])
    }
  }
  return {
    refusal: (): BotScanFacts | null => first && { ...first },
    diagnostics: (): BotScanDiagnostics => ({ headerAccount, headerUser, scanMatchCount: matches.size,
      scanMatchSet: [...matches.values()].slice(0, BOT_SCAN_MATCH_MAX).map(tuple => [...tuple]) }),
    invalidate() { unsafe = true },
    collect(read: LoginRead) {
      try { retain(read.json) } catch { refuse(state('invalidated')) }
      if (!values.size) refuse(state('unseeded'))
    },
    check: Object.assign(function check(text: string | Buffer, scanArtifact: BotScanFacts['scanArtifact'] = 'other') {
      if (unsafe || !values.size) refuse(state(unsafe ? 'invalidated' : 'unseeded', scanArtifact))
      for (const value of values) if (text.includes(value)) {
        const source = sources.get(value)!, length = Buffer.byteLength(value), offset = text.indexOf(value)
        let line = 1
        for (let i = 0; i < offset && line <= BOT_SCAN_LINE_MAX; i++) if (typeof text === 'string' ? text[i] === '\n' : text[i] === 10) line++
        refuse({ scanRefusal: source.refusal, scanArtifact, scanField: source.field,
          scanLength: length < 4 ? '1-3' : length < 8 ? '4-7' : length < 16 ? '8-15' : length < 32 ? '16-31' : length < 64 ? '32-63' : '64+',
          scanLine: line <= BOT_SCAN_LINE_MAX ? line : null })
      }
    }, { header, inspect, headerAvailable: () => headerAvailable, canMask: () => ![...values].some(value => value.includes('~')) }),
  }
}

export function loginSummary(script: string, trial: number) {
  return [`recorded: codex-auth-context ${script}:${trial}`, 'recorded: codex-auth-private true', 'recorded: codex-auth-cleaned true']
}

type ConfigKeys = { readonly allowed: boolean; readonly keyNames: readonly string[]; readonly unknownKeyCount: number }
export type ScratchCodexCheck = ReturnType<typeof scratchCodexContract> & ConfigKeys & { nativeSpawnRecorded: boolean }
const scratchRefusal = () => new Error('scratch Codex auth/config lifecycle contract failed')

/** The names-only checker is loaded from the installed package by the driver.
 * A receipt is created only after a guarded spawn successfully returns. A
 * crash before that receipt is durable fails closed if a config appeared.
 * Receipt bytes bind the native launch to this exact private home inode;
 * neither a config alone nor an incomplete/prepared receipt grants provenance.
 */
export function createScratchCodexLifecycle(options: {
  root: string; home: string; stateDir: string; hostProjection: string | undefined
  checkConfigKeys(text: string | undefined, hostProjection: string | undefined): ConfigKeys
  onCheck?(checkpoint: string, check: ScratchCodexCheck): void
  request: LoginRequest
  observeLogin(root: string, home: string): Promise<LoginRead>
  scan: ReturnType<typeof createCodexScan>
  _fsType?(path: string): number
  receiptInstance?: string
  consumer?(): string
}) {
  const { root, home, stateDir } = options
  const receipt = join(stateDir, 'codex-native-spawn.json')
  let spawning: string | undefined, original: string | undefined
  const label = join(home, '.cscb-consumer')
  let consumer: { text: string; dev: number; ino: number } | undefined
  let finishing = false, failed = false, notified = false
  const exists = (path: string) => {
    try { lstatSync(path); return true }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw scratchRefusal() }
  }
  function directory(path: string) {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
      || stat.uid !== process.getuid!() || !under(root, path) || realpathSync(path) !== path) throw scratchRefusal()
    return stat
  }
  function readPrivate(path: string, limit: number) {
    const before = lstatSync(path)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid!()
      || (before.mode & 0o022) !== 0 || before.size > limit || !under(root, realpathSync(path))) throw scratchRefusal()
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1 || opened.size > limit) throw scratchRefusal()
      const bytes = Buffer.alloc(limit + 1)
      let length = 0
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, length)
        if (!count) break
        length += count
      }
      const after = lstatSync(path)
      if (length > limit || !after.isFile() || after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino
        || after.nlink !== 1 || !under(root, realpathSync(path))) throw scratchRefusal()
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))
    } finally { closeSync(fd) }
  }
  function identity() {
    if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw scratchRefusal()
    const stat = directory(home)
    directory(stateDir)
    const id = { version: 1, native: CODEX_NATIVE, home, device: stat.dev, inode: stat.ino }
    original ??= JSON.stringify(id)
    if (original !== JSON.stringify(id)) throw scratchRefusal()
    return id
  }
  function consumerLabel() {
    if (!consumer) throw scratchRefusal()
    identity()
    const stat = lstatSync(label)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid!()
      || (stat.mode & 0o7777) !== 0o600 || stat.dev !== consumer.dev || stat.ino !== consumer.ino
      || readPrivate(label, 1024) !== consumer.text) throw scratchRefusal()
  }
  function createConsumerLabel() {
    const text = options.consumer?.()
    if (!text || !/^(?:real-agent\/)?test-[0-9]+-fmk-real-codex(?:-bot|-ai-ac[0-9]+)?\.sh:[0-3]:cscb_[A-Za-z0-9_-]{1,128}$/.test(text)) throw scratchRefusal()
    identity()
    const fd = openSync(label, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      const bytes = Buffer.from(text, 'ascii')
      let offset = 0
      while (offset < bytes.length) {
        const count = writeSync(fd, bytes, offset, bytes.length - offset)
        if (!count) throw scratchRefusal()
        offset += count
      }
      fsyncSync(fd)
      const stat = fstatSync(fd)
      consumer = { text, dev: stat.dev, ino: stat.ino }
    } finally { closeSync(fd) }
    consumerLabel()
  }
  function hasReceipt() {
    const expected = identity()
    if (!exists(receipt)) return false
    const stat = lstatSync(receipt)
    if ((stat.mode & 0o777) !== 0o400) throw scratchRefusal()
    const value = JSON.parse(readPrivate(receipt, 4096))
    if (!value || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...Object.keys(expected), 'instance'].sort())
      || !Object.entries(expected).every(([key, wanted]) => value[key] === wanted)
      || (options.receiptInstance !== undefined && value.instance !== options.receiptInstance)
      || typeof value.instance !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.instance)) throw scratchRefusal()
    return true
  }
  function check(checkpoint: string | undefined, authPhase: CheckPhase, successfulSpawn = false, observed?: LoginRead): ScratchCodexCheck {
    try {
      if (failed) throw scratchRefusal()
      const nativeSpawnRecorded = hasReceipt()
      if (authPhase === 'active' && !observed) throw scratchRefusal()
      const contract = scratchCodexContract(home, authPhase, options._fsType, observed)
      if (observed) options.scan.collect(observed)
      // Validate the environment projection even when config is absent. Do
      // not open a preexisting config without successful native provenance.
      let keys = options.checkConfigKeys(undefined, options.hostProjection)
      if (contract.scratchConfigPresent) {
        if (!nativeSpawnRecorded && !successfulSpawn) throw scratchRefusal()
        keys = options.checkConfigKeys(readPrivate(join(home, 'config.toml'), 1024 * 1024), options.hostProjection)
      }
      const result = { ...contract, ...keys, nativeSpawnRecorded,
        ...(authPhase === 'cleaned' ? { persistenceVerified: true } : {}) }
      if (checkpoint) options.onCheck?.(checkpoint, result)
      if (!keys.allowed) throw scratchRefusal()
      return result
    } catch { failed = true; options.scan.invalidate(); throw scratchRefusal() }
  }
  async function reject(): Promise<never> {
    failed = true
    options.scan.invalidate()
    if (!notified) {
      notified = true
      try { await options.request('/tmp', 'fail', home) } catch { /* fail has no positive reply */ }
    }
    throw scratchRefusal()
  }
  async function active(checkpoint: string | undefined, successfulSpawn = false) {
    try {
      if (failed || finishing) throw scratchRefusal()
      identity()
      if (consumer) consumerLabel()
      const observed = await options.observeLogin('/tmp', home)
      return check(checkpoint, 'active', successfulSpawn, observed)
    } catch { return reject() }
  }
  return {
    reject, observe: (checkpoint: string) => active(checkpoint),
    // Pre-projection collection is not an additional lifecycle phase.
    collect: () => active(undefined),
    absent: (checkpoint = 'prepare') => check(checkpoint, 'absent'),
    async activate() {
      try {
        if (failed || finishing) throw scratchRefusal()
        check('before-activation', 'absent')
        options.scan.check('') // A failed certification permanently forbids another login use.
        createConsumerLabel()
        await options.request('/tmp', 'activate', home)
        return active('activation')
      } catch { return reject() }
    },
    async finish(stopped: () => boolean) {
      try {
        await active('before-removal')
        finishing = true
        let confirmed = false
        try { confirmed = stopped() === true } catch { /* unknown */ }
        await options.request('/tmp', 'finish', home, () => confirmed)
        if (!confirmed) throw scratchRefusal()
        consumerLabel()
        unlinkSync(label)
        if (exists(label)) throw scratchRefusal()
        consumer = undefined
        const result = check('cleanup', 'cleaned')
        finishing = false
        return result
      } catch { return reject() }
    },
    async beforeSpawn() { await active('prespawn'); spawning = JSON.stringify(identity()) },
    async afterSpawn(instance: string) {
      try {
        if (!spawning || spawning !== JSON.stringify(identity()) || !/^[A-Za-z0-9_-]{1,128}$/.test(instance)) throw scratchRefusal()
        spawning = undefined
        await active('postspawn', true)
        if (!hasReceipt()) {
          const bytes = Buffer.from(JSON.stringify({ ...identity(), instance }))
          const fd = openSync(receipt, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400)
          try {
            let offset = 0
            while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
            fsyncSync(fd)
          } finally { closeSync(fd) }
          const parent = openSync(stateDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
          try { fsyncSync(parent) } finally { closeSync(parent) }
        }
        return active('postspawn')
      } catch { return reject() }
    },
  }
}

/** Called only after a successful supported kill, never as process-exit proof. */
export async function codexRetirementCheckpoint(io: {
  findMissing(): Promise<unknown>; state(): Promise<string>
}): Promise<boolean> {
  await io.findMissing()
  const state = await io.state()
  return state === 'ended' || state === 'missing'
}
