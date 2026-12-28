/**
 * ci-live-docker.test.ts — Tests for how the /ci-live runner reaches docker
 * and child processes: the `docker run` argv and its guard
 * (`ci-live/lib/docker.ts`), the one `docker exec` path (`lib/container.ts`),
 * the minimal child environment (`lib/proc.ts`) and the run lock
 * (`lib/run-lock.ts`).
 *
 * The rules under test:
 * - the container is on the default network, publishes no port, shares no
 *   host namespace, is not privileged, bind-mounts nothing under the host's
 *   ~/.claude or holding it ($HOME, /home, /), by lexical or real path, and
 *   gets a secret only as a bare `--env NAME` (its value in the child
 *   environment, never an argv); the guard accepts only the runner's own
 *   flags, in any spelling, then the image and nothing after it, and a
 *   `--mount` only with the fields the runner writes, each named once, with
 *   no quote or line break;
 * - the container is capped: `--memory` and `--memory-swap` 8g (equal, so no
 *   swap on top) and `--pids-limit` 2048; the guard refuses a missing,
 *   repeated, unlimited (-1, 0) or unparseable cap, swap unequal to memory,
 *   docker's `-m` alias beside `--memory`, and `--oom-kill-disable`;
 *   `docker stats` for the memory watchdog parses strictly;
 * - a run's container is `cscb-live-<run id>-<owner PID>`, and the runner
 *   removes it (or, kept on a memory watchdog stop, stops it with
 *   `docker stop`) only when `docker inspect` (its ID and labels, never its
 *   env) shows this runner's PID as owner, by that ID; a stopped run's note
 *   says what became of it (`describeContainerEnd`);
 * - the container's Claude key comes from the host's `CI_ANTHROPIC_*`, never
 *   the host's own `ANTHROPIC_*`;
 * - a child process gets only an allowlisted environment: no `SLACK_*`,
 *   `ANTHROPIC_*`, `CI_ANTHROPIC_*` or `CSCB_LIVE_*` value;
 * - one run per mode holds the lock; a stale lock is removed with a WARNING
 *   naming its path and why it is stale (every command that takes the lock
 *   passes a sink for it), then replaced, and a leftover container whose
 *   runner is alive is never removed;
 * - the image's agent-director binary is the one given with
 *   `--agent-director-binary`, checked by reading only the given path and its
 *   real path (it must resolve to a regular file with the execute bit) and
 *   staged by its real path; a given path that does not qualify is refused
 *   with a reason naming the option, never replaced by a host binary. With
 *   none given it is the host's own, found as its client finds it
 *   (`~/.config/agent-director/bin` first, then PATH in order), by real path, and
 *   only a regular executable file (`lib/agent-director-binary.ts`). The
 *   runner only reads it and copies it into a fresh temp dir under the OS
 *   temp dir, the build's named context, removed in a finally: it never runs
 *   it on the host;
 * - a failed live image build is told apart by `Dockerfile.live`'s own ERROR
 *   lines (`liveBuildErrorLines`, `liveBuildFailureMessage`), never by docker's
 *   lines that quote the RUN text; no failure text, in any of the runner's
 *   `ci-live/` sources or `Dockerfile.live`, advises upgrading or installing the host's
 *   agent-director or names the install-agent-director skill;
 * - the runner waits for the boot it caused and accepts only that boot
 *   number with status `ok` (`lib/container-boot.ts`);
 * - every command that changes CSCB, tmux or agent-director runs through
 *   `docker exec` in a `cscb-live-` container; the host runs only the
 *   HOST check's read-only probes, npm pack, git and docker;
 * - SIGINT, SIGTERM and SIGHUP all clean up (Playwright's own handlers off),
 *   and the memory watchdog's abort takes the same stop path, closing Chrome
 *   alongside the container's removal rather than after it;
 * - the container's own logs are copied into the results before every
 *   removal or stop of the container (a memory watchdog stop waiting for
 *   them only briefly), once, and sealed before the closing scan, which
 *   covers them;
 * - the browser is bounded (one Chrome, at most two contexts and two pages,
 *   idle on about:blank between flows and after a sign-in), and its flows run
 *   one at a time (the prompt guard clicks while a check may);
 * - each account's emailed sign-in code is read from the test mailbox with
 *   its own address; the second account's address is registered with the
 *   redactor in every `addressForms` form before any sign-in (and by
 *   `mailbox`); and a second account the mailbox gave no code skips Checks
 *   14, 16 and 20 with a fixed reason naming no address;
 * - the prompt guard runs from the first plan check to the last (its hooks
 *   around each, stopped before Teardown, halted by a stop's cleanup, its
 *   report in the results), reaches the container only through the checks'
 *   helpers, and its one agent-director command, the fallback deny, runs
 *   behind the plan's `guard`;
 * - the /ci images carry agent-director's release, never a release
 *   candidate. They name one base tag, `BASE_IMAGE`: the `FROM` lines of
 *   `docker/Dockerfile.test`, `docker/Dockerfile.live` and
 *   `docker/Dockerfile.real-agent`, the `/ci`
 *   base-build step (`scripts/ci-base-build.sh`) and the `/ci` and
 *   `/ci-live` skills (a planted previous tag is refused). The base
 *   (`docker/Dockerfile.test.base`) reads the client-under-test check
 *   (`AD_CLIENT_CHECK_SOURCE`) and the two native agent installers from the
 *   repo context (never `package.json`), and only `install.sh` from its one named build context
 *   (no separate release-candidate context; the optional kit manifest is checked against the same pins); pins the approved current
 *   runtime independently of CSCB's Phase 1 floor and `package.json`'s npm
 *   client pin, with its commit and SHA-256s; checks `install.sh`
 *   against its SHA-256 before installing it off PATH; installs the release's
 *   binaries with that `install.sh --from-release` of the pinned tag and both
 *   pinned SHA-256s (no hooks, no symlink, a throwaway HOME); puts the binary
 *   alone in a directory first on PATH (never /usr/local/bin) and checks its
 *   SHA-256, version, commit and place on PATH; keeps `agent-director-admin`
 *   off PATH (not in a PATH directory, not linked there, checked by the
 *   build) with its SHA-256 checked; checks the npm client tarball before the
 *   release record names it; installs its global client from npm at the
 *   independent client pin as its one package install and runs the check's
 *   `--client` on it, writing nothing into it (no swap); fetches the 0.10.0
 *   binary for its pinned release off PATH, packs the 0.10.0 legs, installs
 *   `sqlite3` and `file` and writes the marker /etc/cscb-ci-image. Each rule
 *   is pinned by a row that plants its breach in the real base text.
 *   `Dockerfile.live` and the three `docker/live` scripts' PATH lines use the
 *   base's default binary directory. The `/ci` base-build step reads the release from
 *   the base's `ARG AD_VERSION`, extracts `install.sh` at its tag, passes
 *   only that context, fetches nothing and types no commit; the `/ci-live`
 *   skill downloads the release's linux-amd64 binary into a scratch
 *   directory, checks it against the base's `AD_SHA256`, only sets its
 *   execute bit (never runs it) and stages it in both runs. No image file
 *   (`docker/`, its docs aside), `ci-live/lib/` module or skill names a
 *   release-candidate version, context, directory variable, SHA256SUMS, swap
 * helper or pin, or a commit other than the release's; the contract's
 *   release-candidate-counts wording (`<P1>-rc.N` counts as `<P1>`) passes;
 * - the client under test (`ci-live/lib/ad-client-check.ts`): the check
 *   changes nothing (it writes only in its scratch directory and runs no
 *   package manager); `Dockerfile.live` copies no `package.json`, installs no
 *   agent-director (its one package install is Claude Code's) and runs
 *   `--client` on the base's global client after staging its binary,
 *   stopping the build on failure, with no swap; only the check's step 5
 *   (binary) routes to `--agent-director-binary`; test-1 runs `--package` on
 *   the package it installed into /test-repo right after the install,
 *   failing the test on failure, installs nothing else and writes nothing
 *   into node_modules, then, before its other steps, runs the Phase 1
 *   class-check fixture (`fixtures/phase1-client-check.ts`) with bun on that
 *   package, failing the test with the fixture's first FAIL line. Each place
 *   that loses its check, gains a swap or installs agent-director is refused
 *   by a planted row. The check's path is imported, never typed;
 * - `Dockerfile.live` pins Claude Code: one `ARG CLAUDE_CODE_VERSION=`
 *   declaration, assigned nowhere else, a plain major.minor.patch release at
 *   or above `MIN_CLAUDE_CODE_VERSION` (imported from
 *   `test-helpers/agent-director-versions.ts`) by `semver.gte`, and its one
 *   Claude Code install is
 *   `npm install -g` at that build-arg (no unpinned or "latest" install); a
 *   pin one patch below the minimum, a missing, repeated or unparseable
 *   declaration and an unpinned install are each refused, never skipped.
 *   `buildImageArgs` passes no Claude Code build-arg, so the pin is what is
 *   built. No Claude Code version is written in this file.
 * - the runner loads from outside `ci-live/` only three import-free modules:
 *   `src/`'s two text modules (`src/reload-preview-clauses.ts` and
 *   `src/startup-summary-ending.ts`) and the memory measure it shares with
 *   /ci (`scripts/non-reclaimable-memory.ts`), each imported by a
 *   runner file, and packages only node builtins and playwright-core; every
 *   form of load counts (type-only, re-export, dynamic, `require`, a
 *   `/// <reference path>` or `types` directive), and one
 *   the audit cannot follow is refused. None of the three imports anything, so
 *   the host runner never loads the Slack SDKs, the agent-director client or
 *   `bun:sqlite`.
 *
 * Docker calls go to a recording fake. The Codex installer runs only against
 * synthetic archives under scratch paths with a local download adapter. The wiring that
 * lives in `ci-live/runtime/` and `ci-live/main.ts` (which load
 * playwright-core, so no test imports them) and the /ci images' Dockerfiles,
 * skills and scripts are pinned by source audits.
 *
 * SPDX-License-Identifier: MIT
 */

import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { chmodSync, renameSync, truncateSync, linkSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import semver from 'semver'
import ts from 'typescript'
import { hostAgentDirectorBinary, selectAgentDirectorBinary, type BinaryProbe } from '../ci-live/lib/agent-director-binary.ts'
import { AGENT_DIRECTOR_BINARY_OPTION } from '../ci-live/lib/args.ts'
import { CODEX_LOGIN_RECOVERY, CODEX_LOGIN_TARGET, assertLiveCodexMounts } from '../ci-live/lib/codex-login.ts'
import { GUIDED_NATIVE_ROOT } from '../ci-live/lib/guided-setup.ts'
import { GuidedFailures } from '../ci-live/lib/guided-diagnostics.ts'
import { CODEX_NATIVE, CODEX_RELEASE, CODEX_VERIFIER } from '../ci-live/lib/codex-scratch.ts'
import { BOOT_DONE_FILE, bootProblem, bootReached, parseBootDone, type BootRecord } from '../ci-live/lib/container-boot.ts'
import { HELPERS_PATH, TestContainer } from '../ci-live/lib/container.ts'
import { CONTAINER_LOGS_URGENT_WAIT_MS, CONTAINER_LOGS_WAIT_MS } from '../ci-live/lib/container-logs.ts'
import {
  assertLiveBuildInputs,
  stageLiveBuildContext,
  readGuidedSources,
  GUIDED_DRIVER_FILES,
  assertSafeRunArgs,
  assertGuidedContainer,
  GuidedContainerError,
  BASE_IMAGE,
  buildExecArgs,
  buildImageArgs,
  buildRunArgs,
  claudeChildEnv,
  claudeEnvProblem,
  CONTAINER_CREDENTIALS_DIR,
  CONTAINER_MEMORY,
  CONTAINER_OWNER_LABEL_KEY,
  CONTAINER_PIDS_LIMIT,
  CONTAINER_STATS_FORMAT,
  CONTAINER_TARBALL,
  containerName,
  describeContainerEnd,
  DockerCli,
  INSPECT_OWNER_FORMAT,
  isLiveContainerName,
  liveBuildErrorLines,
  liveBuildFailureMessage,
  parseContainerOwnership,
  parseContainerStats,
  parseMemorySize,
  type ContainerEnd,
  type RunSpec,
} from '../ci-live/lib/docker.ts'
import { CHILD_ENV_ALLOWLIST, minimalChildEnv, type ProcResult, type SpawnOptions } from '../ci-live/lib/proc.ts'
import { isLiveRunnerPid, lockHolder, lockPid, nodeLockDeps, RunLock, type LockDeps } from '../ci-live/lib/run-lock.ts'
import { AD_CLIENT_CHECK, AD_CLIENT_CHECK_SOURCE } from '../ci-live/lib/ad-client-check.ts'
import { packDirectory, packedTarballName, withPackedTarball, UNSAFE_ENTRY_REASON } from '../ci-live/lib/strict-names.ts'
import { credentialsFileName } from '../ci-live/lib/personas.ts'
import { assertLiveCredentials, assertSeparateLiveInputs, LIVE_LOGIN_OVERLAP, UNSAFE_LIVE_CREDENTIALS, NotRunnableError } from '../ci-live/lib/secrets.ts'
import { DEBUG_SKILL_PATH, meetsPhase1Floor, PHASE1_FLOOR_VERSION } from '../src/ad-version-gate.ts'
import { LEGACY_DISPLAYED_STATE_AD_VERSION, LEGACY_DISPLAYED_STATE_AD_COMMIT, LIVE_CLAUDE_CODE_VERSION, MIN_CLAUDE_CODE_VERSION, OLD_AD_VERSION, PHASE1_RC_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_CLIENT_VERSION, CI_AD_RUNTIME_COMMIT, CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { splitFences } from './test-helpers/markdown.ts'
import { balancedAfter, callArguments, callsOf, indicesOf, objectProperties, onlyCallArguments, shellScriptCommands, splitTopLevel, stripComments } from './test-helpers/source-audit.ts'
import { APP_TOKEN_PREFIX, assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, LEAK_SENTINEL, writeCredentialsFile, writtenFile } from './test-helpers/credentials.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const HOME = '/home/tester'
/** The container of run 1700000000 started by runner PID 4242 (the owner `runSpec` labels it with). */
const NAME = 'cscb-live-1700000000-4242'
const GATEWAY_KEY = `gw-key-${LEAK_SENTINEL}`

/** A host environment holding every kind of value that must never reach a child. */
function hostEnv(): Record<string, string | undefined> {
  return {
    PATH: '/usr/bin:/bin',
    HOME,
    USER: 'tester',
    DOCKER_HOST: 'unix:///run/docker.sock',
    TMUX_TMPDIR: '/run/user/1000',
    LANG: '',
    SLACK_BOT_TOKEN: fakeToken(BOT_TOKEN_PREFIX, 'prod-bot'),
    SLACK_APP_TOKEN: fakeToken(APP_TOKEN_PREFIX, 'prod-app'),
    SLACK_STATE_DIR: `${HOME}/.config/claude-slack-channel-bots`,
    ANTHROPIC_API_KEY: `worker-own-${LEAK_SENTINEL}`,
    ANTHROPIC_BASE_URL: 'https://worker.invalid',
    CI_ANTHROPIC_API_KEY: GATEWAY_KEY,
    CI_ANTHROPIC_BASE_URL: 'https://gateway.invalid',
    CI_ANTHROPIC_MODEL: 'model-x',
    CSCB_LIVE_TEST_PASSWORD: `pw-${LEAK_SENTINEL}`,
    GH_TOKEN: `gh-${LEAK_SENTINEL}`,
  }
}

/** The spec the runner starts the container with: the tarball and the credentials dir, both read-only, and its owner's PID. */
function runSpec(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    name: NAME,
    mounts: [
      { source: '/tmp/pack/package.tgz', target: '/tmp/package.tgz', readOnly: true },
      { source: `${HOME}/.config/cscb-test/credentials`, target: '/home/testuser/.config/cscb-credentials', readOnly: true },
    ],
    secretEnvNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
    plainEnv: { CSCB_LIVE_TEST_HOST: NAME },
    labels: { [CONTAINER_OWNER_LABEL_KEY]: '4242' },
    ...overrides,
  }
}

/** Lexical paths only (no symlink resolution), for guard cases that must not depend on the host's file system. */
const lexical = (p: string): string => resolve(p)

interface SpawnCall {
  argv: string[]
  options: SpawnOptions
}

function recordingSpawn(result: Partial<ProcResult> = {}) {
  const calls: SpawnCall[] = []
  const spawn = async (argv: readonly string[], options: SpawnOptions): Promise<ProcResult> => {
    calls.push({ argv: [...argv], options })
    return { code: 0, stdout: '', stderr: '', timedOut: false, ...result }
  }
  return { calls, spawn }
}

function expectRefusal(run: () => unknown, message: string) {
  let error: unknown
  try { run() } catch (e) { error = e }
  assertNoLeak(error)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe(message)
}

// Compile just these public methods. Importing the runtime would load the browser.
function containerMethods(home: string, overrides: Record<string, unknown> = {}) {
  const source = code('runtime/container-run.ts')
  const methods = ['pack', 'start', 'restart', 'verifyGuided'].map(name => {
    const at = source.indexOf('async ' + name + '(')
    const body = source.slice(...balancedAfter(source, name === 'start' ? source.indexOf('Promise<TestContainer>', at) : at, '{', '}'))
    return 'async function ' + name + '(options) {' + body + '}'
  })
  const bindings = { homedir: () => home, tmpdir: () => home, join, mkdtempSync, rmSync, chmodSync, NotRunnableError,
    packDirectory, packedTarballName, withPackedTarball, assertLiveBuildInputs, assertLiveCredentials, TestContainer,
    CONTAINER_CREDENTIALS_DIR, CONTAINER_TARBALL, CONTAINER_OWNER_LABEL_KEY, CONTAINER_MEMORY, CONTAINER_PIDS_LIMIT,
    CODEX_LOGIN_TARGET, CODEX_LOGIN_RECOVERY, GuidedContainerError, assertGuidedContainer, assertLiveCodexMounts, buildRunArgs, assertSafeRunArgs,
    assertSeparateLiveInputs: (selected: string, paths: string[]) => assertSeparateLiveInputs(selected, paths, join(home, '.codex')),
    ...overrides }
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(methods.join('\n'))
  return new Function(...Object.keys(bindings), js + '; return { pack, start, restart, verifyGuided }')(...Object.values(bindings))
}

describe('F8 explicit live build inputs', () => {
  let root: string
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'live-inputs-'))) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = ['docker/Dockerfile.live', 'docker/install-real-codex.sh', 'docker/live/entrypoint.sh',
    'docker/live/cscb-live-helpers.sh', 'docker/live/cscb-live-preflight.sh', 'docker/live/release-api-key-helper.sh']
  function checkout() {
    const repo = join(root, 'repo'), stage = join(root, 'stage'), loginHome = join(root, 'login')
    mkdirSync(join(repo, 'docker/live'), { recursive: true })
    for (const file of inputs) writeFileSync(join(repo, file), 'synthetic ' + file)
    for (const file of GUIDED_DRIVER_FILES) {
      const path = join(repo, file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live' : 'ci-live/lib', file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'synthetic ' + file)
    }
    mkdirSync(stage)
    mkdirSync(loginHome)
    return { repo, stage, loginHome }
  }
  function inventory(path: string, prefix = ''): string[] {
    return readdirSync(path, { withFileTypes: true }).flatMap(e => e.isDirectory() ? inventory(join(path, e.name), prefix + e.name + '/') : [prefix + e.name]).sort()
  }
  const allInputs = [...inputs, ...GUIDED_DRIVER_FILES.map(file =>
    (file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live/' : 'ci-live/lib/') + file)]
  function expectBuildRefusal(f: ReturnType<typeof checkout>, operation: 'snapshot' | 'stage', message: string) {
    let error: unknown
    try {
      if (operation === 'snapshot') readGuidedSources(f.repo, f.loginHome)
      else stageLiveBuildContext(f.repo, f.stage, f.loginHome)
    } catch (e) { error = e }
    assertNoLeak({ error, staged: writtenFile(f.stage) })
    expect(error instanceof Error).toBe(true)
    expect(String(error)).toBe('Error: ' + message)
    expect(readdirSync(f.stage)).toEqual([])
  }
  test.each(['snapshot', 'stage'] as const)('r5 F2 %s rejects every reverse source alias and invalid leaf before staging', operation => {
    const f = checkout(), login = join(f.loginHome, 'auth.json'), ordinary = join(root, 'ordinary')
    const secret = fakeToken('', 'reverse-source-g1z')
    writeFileSync(login, secret, { mode: 0o600 })
    writeFileSync(ordinary, 'ordinary source', { mode: 0o600 })
    // Begin with a file this operation never reads. Only the complete
    // inventory can reject an image-only input during snapshot or vice versa.
    const other = operation === 'snapshot' ? inputs[0]! : allInputs.at(-1)!
    const late = operation === 'snapshot' ? allInputs.at(-1)! : inputs.at(-1)!
    for (const file of [other, ...allInputs.filter(p => p !== other)]) {
      const path = join(f.repo, file), original = readFileSync(path)
      const kinds = ['symlink', 'hardlink']
      if (file === late) kinds.push('unrelated link', 'missing', 'directory')
      for (const kind of kinds) {
        rmSync(path)
        if (kind === 'symlink' || kind === 'unrelated link') symlinkSync(kind === 'symlink' ? login : ordinary, path)
        if (kind === 'hardlink') linkSync(ordinary, path)
        if (kind === 'directory') mkdirSync(path)
        expect(statSync(login).nlink).toBe(1)
        expectBuildRefusal(f, operation, kind === 'symlink' ? 'Codex login home must be separate from all build inputs.'
          : 'Live build source is not a regular single-link file')
        expect(readFileSync(login, 'utf8') === secret).toBe(true)
        rmSync(path, { recursive: true, force: true })
        writeFileSync(path, original)
      }
    }
  })
  test.each(['snapshot', 'stage'] as const)('r5 F2 %s refuses a bounded-read failure without leaving a partial context', operation => {
    const f = checkout()
    const path = join(f.repo, operation === 'snapshot' ? 'ci-live/lib/personas.ts' : 'docker/live/cscb-live-preflight.sh')
    // A sparse over-limit source is regular and single-link, so the bounded
    // reader, rather than the inventory's type check, refuses it.
    writeFileSync(path, fakeToken('', 'bounded-source'))
    truncateSync(path, 64 * 1024 * 1024 + 1)
    expectBuildRefusal(f, operation, 'Guided Setup evidence file unavailable or invalid')
  })
  test('r5 F2 captured driver and verifier bytes survive every source being swapped after snapshot', () => {
    const f = checkout(), login = join(f.loginHome, 'auth.json')
    writeFileSync(login, fakeToken('', 'snapshot-private-g1z'), { mode: 0o600 })
    const files = [...GUIDED_DRIVER_FILES, 'install-real-codex.sh'] as const
    const expected = new Map(files.map(file => {
      const path = join(f.repo, file === 'install-real-codex.sh' ? 'docker' : file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live' : 'ci-live/lib', file)
      const text = `synthetic ${file} ../../ci-live/lib/guided-login.ts`
      writeFileSync(path, text)
      return [file, file === 'install-real-codex.sh' ? text : text.replaceAll('../../ci-live/lib/', './')] as const
    }))
    const source = readGuidedSources(f.repo, f.loginHome)
    for (const file of files) {
      const path = join(f.repo, file === 'install-real-codex.sh' ? 'docker' : file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live' : 'ci-live/lib', file)
      rmSync(path)
      symlinkSync(login, path)
    }
    const captured: string[] = []
    let error: unknown
    try { for (const file of files) captured.push(source(file)) } catch (e) { error = e }
    assertNoLeak({ error, captured })
    expect(error).toBeUndefined()
    expect(captured).toEqual(files.map(file => expected.get(file)!))
    expect(readdirSync(f.stage)).toEqual([])
  })
  test('dirty inputs stage exactly the reviewed image files and keep login, tests and arbitrary files outside the context', () => {
    const { repo, stage, loginHome } = checkout()
    mkdirSync(join(repo, 'tests/.codex'), { recursive: true })
    writeFileSync(join(repo, 'tests/.codex/auth.json'), fakeToken('', 'untracked-private'))
    writeFileSync(join(repo, 'untracked'), fakeToken('', 'dirty-private'))
    const context = stageLiveBuildContext(repo, stage, loginHome)
    expect(inventory(context)).toEqual([...inputs].sort())
    expect(inputs.every(f => readFileSync(join(context, f)).equals(readFileSync(join(repo, f))))).toBe(true)
    expect(buildImageArgs({ repoRoot: context, agentDirectorDir: join(stage, 'bin'), loginHome, uid: 1000, gid: 1000 }).at(-1)).toBe(context)
    assertNoLeak(writtenFile(context))
  })
  test.each(['nested', 'equal', 'parent', 'repo alias', 'login alias', 'missing leaf', 'dangling', 'source alias', 'stage', 'named binary'] as const)(
    'refuses %s overlap before copying any input', fault => {
      const f = checkout()
      let repo = f.repo, home = f.loginHome
      if (fault === 'nested') home = join(repo, 'tests/.codex')
      if (fault === 'equal') home = repo
      if (fault === 'parent') home = root
      if (fault === 'missing leaf') home = join(repo, 'missing/deeper/login')
      if (fault === 'repo alias') { repo = join(root, 'alias'); symlinkSync(f.repo, repo); home = join(f.repo, 'private') }
      if (fault === 'login alias') { home = join(root, 'alias'); symlinkSync(f.repo, home) }
      if (fault === 'dangling') { home = join(root, 'dangling'); symlinkSync(join(root, 'missing'), home) }
      if (fault === 'source alias') {
        rmSync(join(repo, 'docker/live'), { recursive: true })
        symlinkSync(home, join(repo, 'docker/live'))
      }
      if (fault === 'stage') home = join(f.stage, 'private')
      const before = inventory(f.stage)
      const action = fault === 'named binary'
        ? () => buildImageArgs({ repoRoot: repo, agentDirectorDir: home, loginHome: home, uid: 1000, gid: 1000 })
        : () => stageLiveBuildContext(repo, f.stage, home)
      let error: unknown
      try { action() } catch (e) { error = e }
      expect(String(error)).toBe('Error: Codex login home must be separate from all build inputs.')
      expect(inventory(f.stage)).toEqual(before)
      assertNoLeak({ error, stage: writtenFile(f.stage) })
    })
  test.each(['leaf symlink', 'hard link', 'link then parent', 'normalized path'] as const)(
    'R3 %s is refused before pack or any staging copy', async fault => {
      const f = checkout(), packedCalls: unknown[] = [], effects: string[] = []
      const secret = fakeToken('', 'build-alias'), target = join(f.repo, inputs[0]!)
      writeFileSync(target, secret)
      let home = f.loginHome
      if (fault === 'leaf symlink') symlinkSync(target, join(home, 'auth.json'))
      if (fault === 'hard link') linkSync(target, join(home, 'auth.json'))
      if (fault === 'link then parent' || fault === 'normalized path') {
        mkdirSync(join(f.repo, 'alias-parent'))
        mkdirSync(join(root, 'elsewhere/child'), { recursive: true })
        symlinkSync(join(root, 'elsewhere/child'), join(f.repo, 'alias-parent/link'))
        symlinkSync(join(f.repo, 'alias-parent'), join(root, 'outside-alias'))
        home = root + '/outside-alias/link/..'
        if (fault === 'normalized path') home = resolve(home)
      }
      const { pack } = containerMethods(root, {
        mkdtempSync() { effects.push('temporary directory'); return f.stage },
        rmSync() { effects.push('remove') },
      })
      const error = await expectRejection(pack.call({ loginHome: home, repoRoot: f.repo, runId: 'synthetic',
        host: async (...args: unknown[]) => { packedCalls.push(args); return { code: 0, stdout: 'package.tgz' } } }))
      assertNoLeak({ error, packedCalls, effects })
      expect(String(error)).toBe('Error: Codex login home must be separate from all build inputs.')
      expect(packedCalls).toEqual([])
      expect(effects).toEqual([])
      expectRefusal(() => stageLiveBuildContext(f.repo, f.stage, home), 'Codex login home must be separate from all build inputs.')
      expect(inventory(f.stage)).toEqual([])
      expect(readFileSync(target, 'utf8') === secret).toBe(true)
      assertNoLeak(writtenFile(f.stage))
    })

  test('ordinary sibling inputs are independent of the login lease', () => {
    const f = checkout()
    expect(() => assertLiveBuildInputs(f.loginHome, [f.repo, f.stage])).not.toThrow()
    // No auth, config or lock file exists at the otherwise accepted home.
    expect(inventory(f.loginHome)).toEqual([])
    stageLiveBuildContext(f.repo, f.stage, f.loginHome)
    expect(inventory(f.loginHome)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// docker run
// ---------------------------------------------------------------------------

describe('live non-login mounts', () => {
  let root: string
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'live-mounts-'))) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  const file = 'fixture-1.2.3.tgz'
  function replace(path: string) {
    writeFileSync(path + '.new', 'replaced')
    renameSync(path + '.new', path)
  }

  function livePack(fault = '') {
    const loginHome = join(root, 'login')
    const credentialsDir = join(root, 'credentials'), source = join(loginHome, 'auth.json')
    const repoRoot = join(root, 'repo'), logs: string[] = [], hosts: string[][] = []
    for (const dir of [loginHome, repoRoot, credentialsDir]) mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const letter of ['a', 'b', 'c'] as const) writeCredentialsFile(credentialsDir, credentialsFileName(letter))
    writeFileSync(source, fakeToken('', 'private-mount'), { mode: 0o600 })
    // A second, unrelated sensitive file keeps a link refusal independent
    // of the selected login's own link count and mount overlap checks.
    const outside = join(root, 'outside')
    writeFileSync(outside, fakeToken('', 'other-login'), { mode: 0o600 })
    const { calls, spawn } = recordingSpawn({ stdout: 'a'.repeat(64) })
    let dir = ''
    let advanceCtime = false
    const methods = containerMethods(root, {
      withPackedTarball: ((parentDir, parent, name, use) => withPackedTarball(parentDir, parent, name, (fd, st) => {
        if (advanceCtime) st.ctimeMs += 1
        const result = use(fd, st)
        if (fault === 'during callback') replace(join(parentDir, name))
        return result
      })) satisfies typeof withPackedTarball,
    })
    const context = { name: NAME, loginHome, repoRoot, runId: 'synthetic', docker: new DockerCli(spawn, {}),
      log: { info: (line: string) => logs.push(line) },
      // Skip only the native retirement and UID probes. Run the last
      // preflight and keep the packer's verifier across start and restart.
      starting: { async start(checks: (() => Promise<void>)[], run: () => Promise<ProcResult>) { await checks.at(-1)!(); return run() } },
      async verifyGuided() {}, async waitBoot() {}, async lastBoot() { return { boot: 1 } },
      async host(argv: string[]) {
        hosts.push(argv)
        if (argv[0] !== 'npm') return { code: 0, stdout: '' }
        dir = argv.at(-1)!
        if (fault === 'parent') { renameSync(dir, dir + '.original'); mkdirSync(dir, { mode: 0o700 }) }
        const path = join(dir, file)
        if (fault === 'hard link') linkSync(outside, path)
        else if (fault === 'symlink') symlinkSync(outside, path)
        else if (fault === 'directory') mkdirSync(path)
        else writeFileSync(path, 'original')
        if (fault === 'extra entry') writeFileSync(join(dir, 'extra'), 'other')
        if (fault === 'sibling') mkdirSync(join(root, 'sibling.tgz'))
        const stdout = fault === 'sibling' ? '../sibling.tgz' : fault === 'multiple lines' ? 'unexpected\n' + file
          : file + (fault === 'LF' ? '\n' : fault === 'CRLF' ? '\r\n' : '')
        return { code: 0, stdout, timedOut: fault === 'timeout' }
      } }
    return { calls, source, credentialsDir, outside, context, logs, get dir() { return dir },
      advancePackageCtime() { advanceCtime = true },
      pack: (): Promise<{ tarball: string; remove(): void }> => methods.pack.call(context),
      start: (tarball: string, guided = false, credentials = credentialsDir) => methods.start.call(context,
        { tarball, credentialsDir: credentials, withClaude: false, codex: guided ? { source: join(realpathSync(context.loginHome), 'auth.json'), model: 'fixture', hostConfigKeys: '[]' } : undefined }),
      restart: () => methods.restart.call(context),
      async allowed<T>(run: Promise<T>): Promise<T> {
        const outcome = await run.then(value => ({ value }), error => ({ error }))
        assertNoLeak({ outcome, calls, logs, hosts })
        expect('value' in outcome).toBe(true)
        if ('error' in outcome) throw outcome.error
        return outcome.value
      },
      async denied(run: Promise<unknown>, message: string) {
        const error = await expectRejection(run)
        assertNoLeak({ error, calls, logs, hosts })
        expect(calls).toEqual([])
        expect(error).toBeInstanceOf(NotRunnableError)
        expect((error as Error).message).toBe(message)
      } }
  }

  test.each(['../sibling.tgz', './name.tgz', '-flag.tgz', 'one.tgz\ntwo.tgz', 'name.tgz\n\n', 'name.tgz '])(
    'pack output must be exactly one plain basename, refusing %j', output => {
      expect(packedTarballName(output)).toBeNull()
    })

  test.each(['sibling', 'multiple lines', 'extra entry', 'parent', 'hard link', 'symlink', 'directory', 'during callback', 'timeout'])(
    'live pack refuses %s before returning a bind source', async fault => {
      const f = livePack(fault)
      await f.denied(f.pack().then(packed => f.start(packed.tarball)), 'npm pack failed: run npm install in the repo and rerun')
      expect(statSync(f.outside).mode & 0o777).toBe(0o600)
      if (fault === 'parent') expect(readdirSync(f.dir)).toEqual([file])
      else expect(existsSync(f.dir)).toBe(false)
      if (fault === 'sibling') expect(statSync(join(root, 'sibling.tgz')).isDirectory()).toBe(true)
    })

  test.each(['LF', 'CRLF'])('live pack accepts %s and binds a verified package and Slack alias on both routes', async ending => {
    const f = livePack(ending), packed = await f.allowed(f.pack()), alias = join(root, 'legacy')
    symlinkSync(f.credentialsDir, alias)
    expect(packed.tarball).toBe(join(f.dir, file))
    for (const guided of [false, true]) {
      await f.allowed(f.start(packed.tarball, guided, alias))
      expect(f.calls).toHaveLength(1)
      const args = f.calls.pop()!.argv
      expect(args.slice(0, 2)).toEqual(['docker', 'run'])
      expect(args).toContain('type=bind,source=' + packed.tarball + ',target=' + CONTAINER_TARBALL + ',readonly')
      expect(args).toContain('type=bind,source=' + alias + ',target=' + CONTAINER_CREDENTIALS_DIR + ',readonly')
      expect(args.filter(arg => arg.includes(f.source))).toEqual(guided ? ['type=bind,source=' + f.source + ',target=' + CODEX_LOGIN_TARGET] : [])
    }
    packed.remove()
    expect(existsSync(f.dir)).toBe(false)
  })

  test.each(['single replacement', 'parent', 'ctime change', 'changed bytes', 'different path', 'extra entry', 'restart'])(
    'live package check stops a late %s before binding', async fault => {
      const f = livePack(), packed = await f.allowed(f.pack())
      if (fault === 'restart') {
        await f.allowed(f.start(packed.tarball))
        expect(f.calls.splice(0)).toHaveLength(1)
      }
      let path = packed.tarball
      if (fault === 'parent') {
        renameSync(f.dir, f.dir + '.original')
        mkdirSync(f.dir, { mode: 0o700 })
        renameSync(join(f.dir + '.original', file), path)
      } else if (fault === 'different path') {
        path = join(root, file)
        writeFileSync(path, 'original')
      } else if (fault === 'ctime change') f.advancePackageCtime()
      else if (fault === 'changed bytes') writeFileSync(path, 'larger than the original')
      else if (fault === 'extra entry') writeFileSync(join(f.dir, 'extra'), 'extra')
      else replace(path)
      if (fault !== 'extra entry') expect(readdirSync(f.dir)).toEqual([file])
      await f.denied(fault === 'restart' ? f.restart() : f.start(path, true), 'The live package is missing, unsafe or changed since npm pack.')
      if (fault === 'parent') {
        expectRefusal(packed.remove, UNSAFE_ENTRY_REASON)
        expect(readdirSync(f.dir)).toEqual([file])
      }
    })

  test.each(['ordinary', 'Guided'])('live start and restart recheck the Slack inventory and login separation (%s)', async route => {
    const guided = route === 'Guided'
    const f = livePack(), packed = await f.allowed(f.pack())
    const d = writeCredentialsFile(f.credentialsDir, credentialsFileName('d'))
    await f.denied(f.start(packed.tarball, guided), UNSAFE_LIVE_CREDENTIALS)
    rmSync(d)
    await f.allowed(f.start(packed.tarball, guided))
    await f.allowed(f.restart())
    writeCredentialsFile(f.credentialsDir, credentialsFileName('d'))
    await f.allowed(f.restart())
    expect(f.calls.splice(0).map(c => c.argv[1])).toEqual(['run', 'restart', 'restart'])

    // The selected login stays separate, but the default home now aliases the valid A–D mount.
    const fallback = join(root, '.codex')
    const inputs = () => [f.source, packed.tarball, ...readdirSync(f.credentialsDir).sort().map(name => join(f.credentialsDir, name))]
    const before = new Map(inputs().map(path => [path, readFileSync(path)]))
    symlinkSync(f.credentialsDir, fallback)
    await f.denied(f.restart(), LIVE_LOGIN_OVERLAP)
    expect(inputs()).toEqual([...before.keys()])
    for (const [path, bytes] of before) expect(readFileSync(path).equals(bytes)).toBe(true)
    rmSync(fallback)

    writeFileSync(d, fakeToken('', 'invalid-d'))
    await f.denied(f.restart(), UNSAFE_LIVE_CREDENTIALS)
    rmSync(d)
    rmSync(join(f.credentialsDir, credentialsFileName('a')))
    await f.denied(f.restart(), UNSAFE_LIVE_CREDENTIALS)
  })

  test.each(['same directory', 'login ancestor', 'login descendant', 'login alias', 'credentials alias',
    'package alias', 'default home alias'] as const)('checks %s before ordinary and Guided launches', async kind => {
      const f = livePack(), { tarball } = await f.allowed(f.pack()), alias = join(root, 'alias')
      let dir = f.credentialsDir
      if (kind === 'same directory') dir = f.context.loginHome
      if (kind === 'login ancestor') { dir = join(f.context.loginHome, 'nested'); mkdirSync(dir) }
      if (kind === 'login descendant') { f.context.loginHome = join(dir, 'nested'); mkdirSync(f.context.loginHome) }
      if (kind === 'login alias') { symlinkSync(dir, alias); f.context.loginHome = alias }
      if (kind === 'credentials alias') { symlinkSync(f.context.loginHome, alias); dir = alias }
      if (kind === 'default home alias') symlinkSync(dir, join(root, '.codex'))
      if (kind === 'package alias') { rmSync(tarball); symlinkSync(f.source, tarball) }
      for (const guided of [false, true]) {
        await f.denied(f.start(tarball, guided, dir), LIVE_LOGIN_OVERLAP)
        expect(f.logs).toEqual([])
      }
    })

  test.each(['invalid ID', 'timeout'] as const)('a post-admission %s poisons the login with a verification site before inspection', async fault => {
    const f = livePack(), { tarball } = await f.allowed(f.pack()), failures = new GuidedFailures()
    let poisoned = 0, verified = 0
    const context = Object.assign(f.context, { guidedFailures: failures })
    context.verifyGuided = async () => { verified++ }
    context.docker.run = async () => ({ code: 0, stdout: fault === 'invalid ID' ? fakeToken('', 'bad-container-ID') : 'a'.repeat(64),
      stderr: '', timedOut: fault === 'timeout' })
    const login = { source: f.source, model: 'fixture', hostConfigKeys: '[]', fail() { poisoned++; throw new Error(CODEX_LOGIN_RECOVERY) } }
    const error = await expectRejection(containerMethods(root).start.call(context,
      { tarball, credentialsDir: f.credentialsDir, withClaude: false, codex: login }))
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    expect(poisoned).toBe(1)
    expect(verified).toBe(0)
    expect('guided' in context).toBe(false)
    const details = failures.takeDetails([])
    expect(details).toEqual(['first-failure: login=container-verification'])
    assertNoLeak({ error, details, logs: f.logs, calls: f.calls })
  })
})

describe('buildRunArgs and assertSafeRunArgs', () => {
  const login = { source: HOME + '/.codex/auth.json', target: CODEX_LOGIN_TARGET, readOnly: false }
  const mounts = [...runSpec().mounts, login]
  const scratch = GUIDED_NATIVE_ROOT
  const options = `rw,nosuid,nodev,exec,mode=0700,uid=${process.getuid!()},gid=${process.getgid!()}`
  const labels = { 'cscb-live': '1', 'cscb-live-owner': '4242', 'cscb.codex-login': 'true' }
  const guided = () => buildRunArgs(runSpec({ codex: true, mounts, labels: { ...runSpec().labels, 'cscb.codex-login': 'true' } }))

  test.each(['clean', 'wrapper refusal', 'timeout', 'stderr', 'transport', 'malformed', 'mount mismatch', 'postcheck'] as const)(
    'post-admission verification retains the first safe site after %s', async fault => {
      const id = 'a'.repeat(64), secret = fakeToken('', 'verification-error'), failures = new GuidedFailures()
      const calls: unknown[] = [], events: string[] = []
      const inspection = [{ Id: id, Config: { Labels: { ...labels, 'cscb-live-owner': String(process.pid) } }, State: { Running: true },
        Mounts: mounts.map(m => ({ Type: 'bind', Source: m.source, Destination: m.target, RW: !m.readOnly })),
        HostConfig: { Tmpfs: { [scratch]: options } } }]
      if (fault === 'mount mismatch') inspection[0]!.Mounts[2]!.Source = '/private/' + secret
      const login = {
        postcheck() {
          events.push('postcheck')
          if (fault === 'postcheck') { failures.login('host-identity-or-bytes'); throw new Error(secret) }
        },
        fail() { events.push('poison'); throw new Error(CODEX_LOGIN_RECOVERY) },
      }
      const context = { guided: { id, mounts, login }, guidedFailures: failures, repoRoot: '/fixture/repo',
        async host(...args: unknown[]) {
          calls.push(args)
          if (fault === 'transport') throw new Error(secret)
          return { code: fault === 'wrapper refusal' ? 1 : 0, timedOut: fault === 'timeout',
            stderr: fault === 'stderr' ? secret : '', stdout: fault === 'malformed' ? secret : JSON.stringify(inspection) }
        } }
      const operation = containerMethods('/fixture').verifyGuided.call(context)
      const result = fault === 'clean' ? await operation : await expectRejection(operation)
      const details = failures.takeDetails([])
      if (fault === 'clean') {
        expect(result).toBe(context.guided)
        expect(events).toEqual(['postcheck'])
        expect(details).toEqual([])
      } else {
        expect(String(result)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
        expect(events).toEqual(fault === 'postcheck' ? ['postcheck', 'poison'] : ['poison'])
        expect(details).toEqual([`first-failure: login=${fault === 'mount mismatch' ? 'mount' : fault === 'postcheck' ? 'host-identity-or-bytes' : 'container-verification'}`])
        expect(JSON.stringify({ details, error: String(result) }).includes(secret)).toBe(false)
      }
      expect(calls).toEqual([[['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', id], 30_000, context.repoRoot]])
      assertNoLeak({ details, calls, events, error: fault === 'clean' ? undefined : result })
    })

  test('Guided Setup adds only the leased login, private executable tmpfs, core limit and survivor label', () => {
    const args = guided(), ordinary = buildRunArgs(runSpec())
    expect(scratch).toBe('/home/testuser/cscb-live/guided')
    expect(CODEX_LOGIN_TARGET).toBe('/run/codex-login/auth.json')
    ordinary.splice(ordinary.indexOf('--memory'), 0, '--label', 'cscb.codex-login=true')
    ordinary.splice(ordinary.indexOf('--mount'), 0, '--ulimit', 'core=0', '--tmpfs', scratch + ':' + options)
    ordinary.splice(ordinary.indexOf('--env'), 0, '--mount', `type=bind,source=${login.source},target=${login.target}`)
    expect(args).toEqual(ordinary)
    assertSafeRunArgs(args, HOME, lexical)
    assertLiveCodexMounts(mounts, login.source)
    assertNoLeak(args)
  })

  test.each(['missing tmpfs', 'duplicate tmpfs', 'wrong root', 'writable by others', 'read-only storage', 'missing core',
    'missing login', 'read-only login', 'writable package', 'writable Slack', 'scratch bind', 'account bind', 'config bind'] as const)(
    'Guided Setup refuses %s before run', fault => {
      const args = guided(), tmp = args.indexOf('--tmpfs'), bind = args.lastIndexOf('--mount')
      if (fault === 'missing tmpfs') args.splice(tmp, 2)
      if (fault === 'duplicate tmpfs') args.splice(tmp, 0, ...args.slice(tmp, tmp + 2))
      if (fault === 'wrong root') args[tmp + 1] = '/tmp:' + options
      if (fault === 'writable by others') args[tmp + 1] = args[tmp + 1]!.replace('0700', '0777')
      if (fault === 'read-only storage') args[tmp + 1] = args[tmp + 1]!.replace(':rw', ':ro')
      if (fault === 'missing core') args.splice(args.indexOf('--ulimit'), 2)
      if (fault === 'missing login') args.splice(bind, 2)
      if (fault === 'read-only login') args[bind + 1] += ',readonly'
      if (fault === 'writable package' || fault === 'writable Slack') {
        const i = bind - (fault === 'writable package' ? 3 : 1)
        args[i] = args[i]!.replace(',readonly', '')
      }
      if (fault === 'scratch bind') args[bind + 1] = args[bind + 1]!.replace(login.target, scratch + '/bot-home/auth.json')
      if (fault === 'account bind' || fault === 'config bind') {
        const source = HOME + '/.codex' + (fault === 'config bind' ? '/config.toml' : '')
        args.splice(bind, 0, '--mount', `type=bind,source=${source},target=${scratch}/extra,readonly`)
        expectRefusal(() => assertLiveCodexMounts([...mounts.slice(0, 2), { ...login, source }], login.source),
          'Live Codex container must have exactly one read-write login file mount')
      }
      expectRefusal(() => assertSafeRunArgs(args, HOME, lexical), CODEX_LOGIN_RECOVERY)
      assertNoLeak(args)
    })

  test('restricted inspection verifies the running ID, both labels and exact storage, with or without a listed tmpfs', () => {
    const id = 'a'.repeat(64)
    const binds = mounts.map(m => ({ Type: 'bind', Source: m.source, Destination: m.target, RW: !m.readOnly }))
    const tmp = { Type: 'tmpfs', Destination: scratch, Source: '', RW: true }
    const record = (entries: unknown[], storage: unknown = { [scratch]: options }, owner: unknown = labels) =>
      JSON.stringify([{ Id: id, Config: { Labels: owner }, State: { Running: true }, Mounts: entries, HostConfig: { Tmpfs: storage } }])
    const verify = (raw: string) => assertGuidedContainer(raw, id, mounts, 4242)
    verify(record(binds))
    verify(record([...binds, tmp]))
    const alter = (index: number, patch: object) => record(binds.map((m, i) => i === index ? { ...m, ...patch } : m))
    const invalid = [
      record(binds).replace(id, 'b'.repeat(64)), record(binds).replace('"Running":true', '"Running":false'),
      record(binds, undefined, { ...labels, 'cscb-live-owner': '7' }), record(binds, undefined, { ...labels, 'cscb.codex-login': 'false' }),
      record(binds, {}), record(binds, { [scratch]: options, '/extra': options }), record(binds, { [scratch]: 'ro' }),
      record([...binds, { ...tmp, RW: false }]), record([...binds, { ...tmp, Source: HOME }]),
      record([...binds, { ...tmp, Destination: '/tmp' }]), record([...binds, tmp, tmp]),
      record([...binds, { ...binds[2], Destination: scratch + '/bot-home/auth.json' }]),
      record(binds.slice(0, 2)), record([...binds, binds[2]]), alter(0, { RW: true }), alter(1, { RW: true }),
      alter(2, { RW: false }), alter(2, { Type: 'volume' }), alter(2, { Source: HOME + '/.codex' }),
      alter(2, { Source: HOME + '/.codex/config.toml' }), alter(2, { Destination: scratch + '/wizard-home/auth.json' }),
      record(binds) + '\t' + fakeToken('', 'extra'),
    ]
    for (const raw of invalid) {
      let error: unknown
      try { verify(raw) } catch (e) { error = e }
      assertNoLeak(error)
      expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    }
  })

  test.each(['Id', 'Config', 'Labels', 'live label', 'owner label', 'login label', 'Env', 'State', 'Running', 'Mounts', 'HostConfig', 'Tmpfs',
    'non-array', 'empty', 'two rows', 'raw tabs', 'bad JSON'] as const)('F9 sanitized Guided inspection refuses mutated %s', fault => {
    const id = 'a'.repeat(64)
    const row: any = { Id: id, Config: { Labels: { ...labels } }, State: { Running: true },
      Mounts: mounts.map(m => ({ Type: 'bind', Source: m.source, Destination: m.target, RW: !m.readOnly })),
      HostConfig: { Tmpfs: { [scratch]: options } } }
    if (fault === 'Id') row.Id = 'b'.repeat(64)
    if (fault === 'Config') delete row.Config
    if (fault === 'Labels') row.Config.Labels = null
    if (fault === 'live label') delete row.Config.Labels['cscb-live']
    if (fault === 'owner label') row.Config.Labels['cscb-live-owner'] = '7'
    if (fault === 'login label') delete row.Config.Labels['cscb.codex-login']
    if (fault === 'Env') row.Config.Env = []
    if (fault === 'State') row.State = null
    if (fault === 'Running') row.State.Running = 'true'
    if (fault === 'Mounts') delete row.Mounts
    if (fault === 'HostConfig') row.HostConfig = null
    if (fault === 'Tmpfs') row.HostConfig.Tmpfs = {}
    const raw = fault === 'non-array' ? JSON.stringify(row) : fault === 'empty' ? '[]' : fault === 'two rows' ? JSON.stringify([row, row])
      : fault === 'raw tabs' ? [id, JSON.stringify(labels), 'true', JSON.stringify(row.Mounts), JSON.stringify(row.HostConfig.Tmpfs)].join('\t')
      : fault === 'bad JSON' ? 'not JSON' : JSON.stringify([row])
    let error: unknown
    try { assertGuidedContainer(raw, id, mounts, 4242) } catch (e) { error = e }
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    assertNoLeak(error)
  })

  test('the run argv: detached with init, named, labelled with its owner, capped at 8g of memory with no swap on top and 2048 processes, read-only bind mounts, secrets by name only, the image last; the guard accepts it', () => {
    const args = buildRunArgs(runSpec())
    expect(args).toEqual([
      'run', '-d', '--init', '--name', NAME, '--hostname', NAME, '--label', 'cscb-live=1', '--label', 'cscb-live-owner=4242',
      '--memory', '8g', '--memory-swap', '8g', '--pids-limit', '2048',
      '--mount', 'type=bind,source=/tmp/pack/package.tgz,target=/tmp/package.tgz,readonly',
      '--mount', `type=bind,source=${HOME}/.config/cscb-test/credentials,target=/home/testuser/.config/cscb-credentials,readonly`,
      '--env', 'ANTHROPIC_API_KEY', '--env', 'ANTHROPIC_BASE_URL', '--env', 'ANTHROPIC_MODEL',
      '--env', `CSCB_LIVE_TEST_HOST=${NAME}`,
      'cscb-ci-live:v2',
    ])
    expect(() => assertSafeRunArgs(args, HOME)).not.toThrow()
  })

  test('the Claude key travels in the child environment, never in the argv', () => {
    const claude = claudeChildEnv(hostEnv())
    const args = buildRunArgs(runSpec({ secretEnvNames: claude.names }))
    assertSafeRunArgs(args, HOME)
    expect(args.join(' ')).not.toContain(GATEWAY_KEY)
    expect(claude.childEnv.ANTHROPIC_API_KEY).toBe(GATEWAY_KEY)
    assertNoLeak(args)
  })

  // The caps every run must set: with them in `base`, each refusal below is for its own rule, not a missing cap.
  const CAPS = ['--memory', '8g', '--memory-swap', '8g', '--pids-limit', '2048']
  const base = ['run', '-d', '--name', NAME, ...CAPS]
  const NETWORK = 'docker run uses the default network only (no --network)'
  const PUBLISH = 'docker run must not publish a port'
  const NAMESPACE = 'docker run must not share a host namespace'
  const CLAUDE = "docker run must not mount the host's ~/.claude"
  const HOLDS_CLAUDE = "docker run must not mount a directory that holds the host's ~/.claude"
  const BIND_ONLY = 'docker run mounts only with --mount type=bind'
  const QUOTE = 'docker run --mount must not hold a quote or a line break'
  const UNNAMED_FIELD = 'docker run --mount field (unnamed) is not one the runner uses'
  // A mount source the guard would accept on its own: sentinel-bearing, so a refusal that echoes it fails assertNoLeak.
  const SRC = `/srv/pack-${LEAK_SENTINEL}`
  // Each row: the argv after `run -d --name <name>` (image included), and the rule that refuses it.
  test.each([
    ['--network=host', ['--network=host', 'img'], NETWORK],
    ['--network host', ['--network', 'host', 'img'], NETWORK],
    ['--net=host', ['--net=host', 'img'], NETWORK],
    ['--net host', ['--net', 'host', 'img'], NETWORK],
    ['any --network, host or not', ['--network', 'bridge', 'img'], NETWORK],
    ['-p 3100:3100', ['-p', '3100:3100', 'img'], PUBLISH],
    ['-p3100:3100 (attached)', ['-p3100:3100', 'img'], PUBLISH],
    ['-P', ['-P', 'img'], PUBLISH],
    ['--publish=', ['--publish=3100:3100', 'img'], PUBLISH],
    ['--publish-all', ['--publish-all', 'img'], PUBLISH],
    ['--expose', ['--expose', '3100', 'img'], PUBLISH],
    ['--privileged', ['--privileged', 'img'], 'docker run must not be privileged'],
    ['--pid=host', ['--pid=host', 'img'], NAMESPACE],
    ['--pid host', ['--pid', 'host', 'img'], NAMESPACE],
    ['--ipc=host', ['--ipc=host', 'img'], NAMESPACE],
    ['--uts=host', ['--uts=host', 'img'], NAMESPACE],
    ['--userns=host', ['--userns=host', 'img'], NAMESPACE],
    ['--volumes-from', ['--volumes-from', 'x', 'img'], 'docker run must not use --volumes-from'],
    ['--volumes-from=', ['--volumes-from=x', 'img'], 'docker run must not use --volumes-from'],
    ['-v', ['-v', `${HOME}/.claude:/x`, 'img'], BIND_ONLY],
    ['-v (attached)', [`-v${HOME}/.claude:/x`, 'img'], BIND_ONLY],
    ['--volume=', ['--volume=/tmp:/x', 'img'], BIND_ONLY],
    ['--env-file', ['--env-file', '/tmp/env', 'img'], 'docker run must not use an env file'],
    ['a mount of ~/.claude', ['--mount', `type=bind,source=${HOME}/.claude,target=/x`, 'img'], CLAUDE],
    ['a joined --mount= of ~/.claude', [`--mount=type=bind,source=${HOME}/.claude,target=/x`, 'img'], CLAUDE],
    ['a mount under ~/.claude', ['--mount', `type=bind,target=/x,src=${HOME}/.claude/channels/slack`, 'img'], CLAUDE],
    ['a mount of $HOME', ['--mount', `type=bind,source=${HOME},target=/x`, 'img'], HOLDS_CLAUDE],
    ['a mount of /home', ['--mount', 'type=bind,source=/home,target=/x', 'img'], HOLDS_CLAUDE],
    ['a mount of /', ['--mount', 'type=bind,source=/,target=/x', 'img'], HOLDS_CLAUDE],
    ['a mount of ~/.claude spelled with ..', ['--mount', `type=bind,source=${HOME}/x/../.claude,target=/x`, 'img'], CLAUDE],
    ['a volume mount', ['--mount', 'type=volume,source=v,target=/x', 'img'], BIND_ONLY],
    ['a mount with no source', ['--mount', 'type=tmpfs,target=/x', 'img'], 'docker run --mount needs a source'],
    // docker lets the last of two spellings win, so a second source could slip ~/.claude past a check of the first.
    ['a source named twice (source, then src)', ['--mount', `type=bind,source=${SRC},src=${HOME}/.claude,target=/x`, 'img'], 'docker run --mount names its source more than once'],
    ['a source named twice (src, then source)', ['--mount', `type=bind,src=${HOME}/.claude,source=${SRC},target=/x`, 'img'], 'docker run --mount names its source more than once'],
    ['a target named twice (target, then dst)', ['--mount', `type=bind,source=${SRC},target=/x,dst=/y`, 'img'], 'docker run --mount names its target more than once'],
    ['a type named twice', ['--mount', `type=bind,source=${SRC},target=/x,type=volume`, 'img'], 'docker run --mount names its type more than once'],
    ['readonly named twice (readonly, ro)', ['--mount', `type=bind,source=${SRC},target=/x,readonly,ro`, 'img'], 'docker run --mount names its readonly more than once'],
    ['readonly=false', ['--mount', `type=bind,source=${SRC},target=/x,readonly=false`, 'img'], 'docker run --mount readonly takes no value'],
    ['a mount field the runner does not write', ['--mount', `type=bind,source=${SRC},target=/x,bind-propagation=rshared`, 'img'], 'docker run --mount field bind-propagation is not one the runner uses'],
    ['an uppercase SOURCE= (docker lowercases field names)', ['--mount', `type=bind,source=${SRC},target=/x,SOURCE=${HOME}/.claude`, 'img'], UNNAMED_FIELD],
    ['a path where a mount field name goes', ['--mount', `type=bind,source=${SRC},target=/x,${HOME}/.claude`, 'img'], UNNAMED_FIELD],
    ['an empty mount field', ['--mount', `type=bind,,source=${SRC},target=/x`, 'img'], UNNAMED_FIELD],
    ['a bare source with no value', ['--mount', 'type=bind,source,target=/x', 'img'], 'docker run --mount source needs a value'],
    ['a quoted mount field (docker reads the spec as CSV)', ['--mount', `type=bind,"source=${SRC},src=${HOME}/.claude",target=/x`, 'img'], QUOTE],
    ['a line break inside a mount spec', ['--mount', `type=bind,source=${SRC}\nsrc=${HOME}/.claude,target=/x`, 'img'], QUOTE],
    ['SLACK_BOT_TOKEN by name', ['--env', 'SLACK_BOT_TOKEN', 'img'], 'docker run must not pass SLACK_BOT_TOKEN'],
    ['--env=SLACK_BOT_TOKEN=…', [`--env=SLACK_BOT_TOKEN=${fakeToken(BOT_TOKEN_PREFIX)}`, 'img'], 'docker run must not pass SLACK_BOT_TOKEN'],
    ['-e SLACK_APP_TOKEN=…', ['-e', `SLACK_APP_TOKEN=${fakeToken(APP_TOKEN_PREFIX)}`, 'img'], 'docker run must not pass SLACK_APP_TOKEN'],
    ['-eSLACK_STATE_DIR=/x', ['-eSLACK_STATE_DIR=/x', 'img'], 'docker run must not pass SLACK_STATE_DIR'],
    ['--env SLACK_STATE_DIR=/x', ['--env', 'SLACK_STATE_DIR=/x', 'img'], 'docker run must not pass SLACK_STATE_DIR'],
    ['--env=ANTHROPIC_API_KEY=…', [`--env=ANTHROPIC_API_KEY=${GATEWAY_KEY}`, 'img'], 'docker run must pass ANTHROPIC_API_KEY by name only'],
    ['-eANTHROPIC_API_KEY=…', [`-eANTHROPIC_API_KEY=${GATEWAY_KEY}`, 'img'], 'docker run must pass ANTHROPIC_API_KEY by name only'],
    ['-e ANTHROPIC_AUTH_TOKEN=…', ['-e', `ANTHROPIC_AUTH_TOKEN=${GATEWAY_KEY}`, 'img'], 'docker run must pass ANTHROPIC_AUTH_TOKEN by name only'],
    ['-e CLAUDE_CODE_OAUTH_TOKEN=…', ['-e', `CLAUDE_CODE_OAUTH_TOKEN=${GATEWAY_KEY}`, 'img'], 'docker run must pass CLAUDE_CODE_OAUTH_TOKEN by name only'],
    ['a secret-named variable with a value', ['--env', `DB_PASSWORD=${GATEWAY_KEY}`, 'img'], 'docker run must pass DB_PASSWORD by name only'],
    ['a token-shaped value under any name', ['--env', `NOTES=${fakeToken(BOT_TOKEN_PREFIX)}`, 'img'], 'docker run --env NOTES holds token-shaped text'],
    ['a token where a variable name goes', ['--env', fakeToken(BOT_TOKEN_PREFIX), 'img'], 'docker run --env needs a plain variable name'],
    ['combined short flags', ['-dP', 'img'], 'docker run short flags must not be combined'],
    ['a value on a boolean flag', ['--init=false', 'img'], 'docker run --init takes no value'],
    ['a flag the runner does not use', ['--cap-add', 'ALL', 'img'], 'docker run flag --cap-add is not one the runner uses'],
    ['an unknown flag that could be a value', [`--${fakeToken(BOT_TOKEN_PREFIX)}`, 'img'], 'docker run flag (unnamed) is not one the runner uses'],
    ['a flag with no value at the end', ['--label'], 'docker run --label needs a value'],
    ['no image', [], 'docker run names no image'],
    ['a command after the image', ['img', 'bash', '-c', 'id'], 'docker run must not pass a command after the image'],
  ])('the guard refuses %s, naming no value', (_what, rest, reason) => {
    let err: unknown
    try {
      assertSafeRunArgs([...base, ...rest], HOME, lexical)
    } catch (e) {
      err = e
    }
    assertNoLeak(err)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toStartWith(reason)
    expect((err as Error).message).not.toContain(HOME)
  })

  test.each([
    ['src, destination and a bare readonly', `type=bind,src=${SRC},destination=/x,readonly`],
    ['source, dst and ro', `type=bind,source=${SRC},dst=/x,ro`],
    ['a writable mount (no readonly)', `type=bind,source=${SRC},target=/x`],
  ])("the guard accepts the runner's mount fields in docker's other spellings: %s", (_what, spec) => {
    expect(() => assertSafeRunArgs([...base, '--mount', spec, 'img'], HOME, lexical)).not.toThrow()
  })

  test('the guard refuses anything but a run argv', () => {
    expect(() => assertSafeRunArgs(['exec', NAME, 'id'], HOME, lexical)).toThrow('not a docker run argv')
  })

  // The resource caps: each of the three once, each a positive bounded value, and no swap on top of the memory cap.
  const MISSING = 'docker run must cap the container with --memory, --memory-swap and --pids-limit (missing: '
  const MEMORY_SIZE = 'docker run --memory needs a positive size such as 8g (not -1 or 0, which mean no limit)'
  const SWAP_SIZE = 'docker run --memory-swap needs a positive size such as 8g (not -1 or 0, which mean no limit)'
  const PIDS = 'docker run --pids-limit needs a positive number of processes (not -1 or 0, which mean no limit)'
  const SWAP_EQUAL = 'docker run --memory-swap must equal --memory (no swap on top of the memory cap)'
  const swapPids = ['--memory-swap', '8g', '--pids-limit', '2048']
  const memPids = ['--memory', '8g', '--pids-limit', '2048']
  const memSwap = ['--memory', '8g', '--memory-swap', '8g']
  test.each([
    ['no cap at all', [], `${MISSING}--memory, --memory-swap, --pids-limit)`],
    ['no --memory', swapPids, `${MISSING}--memory)`],
    ['no --memory-swap', memPids, `${MISSING}--memory-swap)`],
    ['no --pids-limit', memSwap, `${MISSING}--pids-limit)`],
    // docker lets the last of two win, so a second one could lift the cap.
    ['--memory twice', ['--memory', '8g', '--memory=64g', ...swapPids], 'docker run sets --memory more than once'],
    ['--memory-swap twice', ['--memory-swap=8g', ...memSwap, '--pids-limit', '2048'], 'docker run sets --memory-swap more than once'],
    ['--pids-limit twice, the second unlimited', [...memSwap, '--pids-limit', '2048', '--pids-limit=-1'], 'docker run sets --pids-limit more than once'],
    // -m is docker's alias for --memory: a second, larger cap under another spelling; --oom-kill-disable lets the container hang at its cap.
    ["-m 64g alongside --memory (docker's alias for it)", [...CAPS, '-m', '64g'], 'docker run flag -m is not one the runner uses'],
    ['-m64g (attached) alongside --memory', ['-m64g', ...CAPS], 'docker run flag -m is not one the runner uses'],
    ['--oom-kill-disable', [...CAPS, '--oom-kill-disable'], 'docker run flag --oom-kill-disable is not one the runner uses'],
    ['--memory -1 (no limit)', ['--memory', '-1', ...swapPids], MEMORY_SIZE],
    ['--memory=0 (no limit)', ['--memory=0', ...swapPids], MEMORY_SIZE],
    ['--memory-swap -1 (unlimited swap)', [...memPids, '--memory-swap', '-1'], SWAP_SIZE],
    ['--memory-swap=0', [...memPids, '--memory-swap=0'], SWAP_SIZE],
    ['--pids-limit -1 (no limit)', [...memSwap, '--pids-limit', '-1'], PIDS],
    ['--pids-limit=0', [...memSwap, '--pids-limit=0'], PIDS],
    ['--pids-limit 2048.5', [...memSwap, '--pids-limit', '2048.5'], PIDS],
    ['--pids-limit past 7 digits', [...memSwap, '--pids-limit', '12345678'], PIDS],
    ['a memory size with a two-letter unit', ['--memory', '8gb', ...swapPids], MEMORY_SIZE],
    ['a fractional memory size', ['--memory', '1.5g', ...swapPids], MEMORY_SIZE],
    ['a memory size docker would read in terabytes', ['--memory', '1t', ...swapPids], MEMORY_SIZE],
    ['an empty --memory=', ['--memory=', ...swapPids], MEMORY_SIZE],
    ['a memory size past a safe integer of bytes', ['--memory', '9999999999999g', ...swapPids], MEMORY_SIZE],
    ['a memory size that is no number', ['--memory', 'lots', ...swapPids], MEMORY_SIZE],
    ['swap above the memory cap', ['--memory', '8g', '--memory-swap', '16g', '--pids-limit', '2048'], SWAP_EQUAL],
    ['swap below the memory cap', ['--memory', '8g', '--memory-swap', '4g', '--pids-limit', '2048'], SWAP_EQUAL],
  ])('the guard refuses %s', (_what, caps, reason) => {
    let err: unknown
    try {
      assertSafeRunArgs(['run', '-d', '--name', NAME, ...caps, 'img'], HOME, lexical)
    } catch (e) {
      err = e
    }
    assertNoLeak(err)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe(reason)
  })

  test.each([
    ['joined, with swap equal in bytes (8192m = 8g)', ['--memory=8192m', '--memory-swap=8g', '--pids-limit=2048']],
    ['bytes and an upper-case unit, and the smallest process cap', ['--memory', '8G', '--memory-swap', '8589934592', '--pids-limit', '1']],
  ])('the guard accepts the caps %s', (_what, caps) => {
    expect(() => assertSafeRunArgs(['run', '-d', '--name', NAME, ...caps, 'img'], HOME, lexical)).not.toThrow()
  })

  test.each([
    ['8g', 8 * 1024 ** 3],
    ['8192m', 8 * 1024 ** 3],
    ['8589934592', 8 * 1024 ** 3],
    ['512K', 512 * 1024],
    ['100b', 100],
    ['0', null],
    ['-1', null],
    ['08g', null],
    ['8gb', null],
    ['1.5g', null],
    ['9999999999999g', null],
  ])('parseMemorySize(%p) is %p', (value, bytes) => {
    expect(parseMemorySize(value)).toBe(bytes)
  })

  test('the guard checks mounts by their real path: a symlink to ~/.claude, and ~/.claude that is itself a symlink', () => {
    const links: Record<string, string> = { '/tmp/innocent': `${HOME}/.claude`, [`${HOME}/.claude`]: '/data/claude-real' }
    const realPath = (p: string) => links[resolve(p)] ?? resolve(p)
    const mount = (source: string) => [...base, '--mount', `type=bind,source=${source},target=/x`, 'img']
    expectRefusal(() => assertSafeRunArgs(mount('/tmp/innocent'), HOME, realPath), CLAUDE)
    expectRefusal(() => assertSafeRunArgs(mount('/data/claude-real/projects'), HOME, realPath), CLAUDE)
    expectRefusal(() => assertSafeRunArgs(mount('/data'), HOME, realPath), HOLDS_CLAUDE)
  })

  test("a mount whose path only starts like ~/.claude (a sibling) is not the host's ~/.claude", () => {
    expect(() => assertSafeRunArgs([...base, '--mount', `type=bind,source=${HOME}/.claude-other,target=/x`, 'img'], HOME, lexical)).not.toThrow()
    expect(() => assertSafeRunArgs([...base, `--mount=type=bind,source=${HOME}/.claude2,target=/x,readonly`, '--env=NOTES=plain', '-eX=1', 'img'], HOME, lexical)).not.toThrow()
  })

  test('buildImageArgs builds Dockerfile.live with the host uid and gid and the staged agent-director binary as a named build context', () => {
    expect(buildImageArgs({ repoRoot: '/repo', uid: 1000, gid: 1001, agentDirectorDir: '/tmp/ad-stage' })).toEqual([
      'build', '-f', '/repo/docker/Dockerfile.live', '--build-context', 'agent-director-bin=/tmp/ad-stage',
      '--build-arg', 'HOST_UID=1000', '--build-arg', 'HOST_GID=1001', '-t', 'cscb-ci-live:v2', '/repo',
    ])
    expect(() => buildImageArgs({ repoRoot: '/repo', uid: 1000, gid: 1001 })).toThrow('needs the staged agent-director binary dir')
  })
})

describe('parseContainerStats (docker stats, for the memory watchdog)', () => {
  test('the format reads memory use and limit, then the PID count, and nothing else', () => {
    expect(CONTAINER_STATS_FORMAT).toBe('{{.MemUsage}} {{.PIDs}}')
  })

  test.each([
    ['binary units, with the trailing newline', '1.5GiB / 8GiB 42\n', { memUsage: '1.5GiB / 8GiB', memBytes: 1.5 * 1024 ** 3, limitBytes: 8 * 1024 ** 3, pids: 42 }],
    ['a fractional MiB, rounded to bytes', '812.4MiB / 8GiB 7', { memUsage: '812.4MiB / 8GiB', memBytes: Math.round(812.4 * 1024 ** 2), limitBytes: 8 * 1024 ** 3, pids: 7 }],
    ["an older docker's decimal units", '512MB / 8GB 3', { memUsage: '512MB / 8GB', memBytes: 512e6, limitBytes: 8e9, pids: 3 }],
    ['a stopped container', '0B / 0B 0', { memUsage: '0B / 0B', memBytes: 0, limitBytes: 0, pids: 0 }],
    ['no reading (docker prints dashes)', '-- / -- --', null],
    ['an unknown unit', '1.5XiB / 8GiB 4', null],
    ['no PID count', '1.5GiB / 8GiB', null],
    ['two lines', '1.5GiB / 8GiB 4\n2GiB / 8GiB 5', null],
    ['nothing', '', null],
  ])('%s', (_what, stdout, expected) => {
    expect(parseContainerStats(stdout)).toEqual(expected)
  })
})

describe('the Claude credentials', () => {
  test.each([{}, { DISABLE_PROMPT_CACHING: '0' }])('bot Claudes always inherit disabled prompt caching through docker run (%#)', async host => {
    const claude = claudeChildEnv(host)
    expect(claude.childEnv.DISABLE_PROMPT_CACHING).toBe('1')
    expect(claude.names.filter(name => name === 'DISABLE_PROMPT_CACHING')).toEqual(['DISABLE_PROMPT_CACHING'])
    const args = buildRunArgs(runSpec({ secretEnvNames: claude.names }))
    expect(args.slice(args.indexOf('DISABLE_PROMPT_CACHING') - 1, args.indexOf('DISABLE_PROMPT_CACHING') + 1))
      .toEqual(['--env', 'DISABLE_PROMPT_CACHING'])
    assertSafeRunArgs(args, HOME)
    const { calls, spawn } = recordingSpawn()
    await new DockerCli(spawn, minimalChildEnv({})).run(args, { timeoutMs: 1000, extraEnv: claude.childEnv })
    expect(calls[0]!.options.env.DISABLE_PROMPT_CACHING).toBe('1')
  })

  test("claudeChildEnv maps CI_ANTHROPIC_* to ANTHROPIC_* and never reads the host's own ANTHROPIC_*", () => {
    const env = hostEnv()
    expect(claudeChildEnv(env)).toEqual({
      childEnv: { DISABLE_PROMPT_CACHING: '1', ANTHROPIC_API_KEY: GATEWAY_KEY, ANTHROPIC_BASE_URL: 'https://gateway.invalid', ANTHROPIC_MODEL: 'model-x' },
      names: ['DISABLE_PROMPT_CACHING', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
    })
    expect(claudeChildEnv({ ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, CI_ANTHROPIC_MODEL: '' })).toEqual({ childEnv: { DISABLE_PROMPT_CACHING: '1' }, names: ['DISABLE_PROMPT_CACHING'] })
  })

  test.each([
    [{}, 'env CI_ANTHROPIC_API_KEY is not set (the bot Claudes in the container need it)'],
    [{ ANTHROPIC_API_KEY: GATEWAY_KEY }, 'env CI_ANTHROPIC_API_KEY is not set (the bot Claudes in the container need it)'],
    [{ CI_ANTHROPIC_API_KEY: GATEWAY_KEY }, 'env CI_ANTHROPIC_API_KEY is a gateway key: also set CI_ANTHROPIC_BASE_URL and CI_ANTHROPIC_MODEL'],
    [{ CI_ANTHROPIC_API_KEY: GATEWAY_KEY, CI_ANTHROPIC_BASE_URL: 'https://g.invalid' }, 'env CI_ANTHROPIC_API_KEY is a gateway key: also set CI_ANTHROPIC_BASE_URL and CI_ANTHROPIC_MODEL'],
    [{ CI_ANTHROPIC_API_KEY: GATEWAY_KEY, CI_ANTHROPIC_BASE_URL: 'https://g.invalid', CI_ANTHROPIC_MODEL: 'm' }, null],
    [{ CI_ANTHROPIC_API_KEY: `sk-ant-${LEAK_SENTINEL}` }, null],
  ])('claudeEnvProblem(%#) names the variable to set, never its value', (env, expected) => {
    const problem = claudeEnvProblem(env)
    expect(problem).toBe(expected)
    assertNoLeak(problem)
  })
})

// ---------------------------------------------------------------------------
// Child environments
// ---------------------------------------------------------------------------

describe('minimalChildEnv', () => {
  test("keeps only the allowlisted, non-empty variables (TMUX_TMPDIR too, so the host probe's tmux finds the production socket)", () => {
    const env = minimalChildEnv(hostEnv())
    expect(env).toEqual({ PATH: '/usr/bin:/bin', HOME, USER: 'tester', DOCKER_HOST: 'unix:///run/docker.sock', TMUX_TMPDIR: '/run/user/1000' })
    expect(CHILD_ENV_ALLOWLIST.filter((n) => /^(SLACK|ANTHROPIC|CI_|CSCB)|TOKEN|KEY|PASS/.test(n))).toEqual([])
    assertNoLeak(env)
  })

  test("DockerCli gives docker its base environment plus the call's extra values, and nothing from the host", async () => {
    const { calls, spawn } = recordingSpawn()
    const docker = new DockerCli(spawn, minimalChildEnv(hostEnv()))
    await docker.run(['ps'], { timeoutMs: 1000 })
    await docker.run(['run', 'x'], { timeoutMs: 1000, extraEnv: claudeChildEnv(hostEnv()).childEnv })
    expect(calls.map((c) => c.argv)).toEqual([['docker', 'ps'], ['docker', 'run', 'x']])
    expect(Object.keys(calls[0]!.options.env).sort()).toEqual(['DOCKER_HOST', 'HOME', 'PATH', 'TMUX_TMPDIR', 'USER'])
    expect(Object.keys(calls[1]!.options.env).sort()).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'DISABLE_PROMPT_CACHING', 'DOCKER_HOST', 'HOME', 'PATH', 'TMUX_TMPDIR', 'USER'])
    expect(calls[1]!.options.env.ANTHROPIC_API_KEY).toBe(GATEWAY_KEY)
  })
})

// ---------------------------------------------------------------------------
// docker exec
// ---------------------------------------------------------------------------

describe('container names', () => {
  test.each([
    ['1700000000', 4242, NAME],
    ['abc123', 1, 'cscb-live-abc123-1'],
    ['x'.repeat(32), 9999999999, `cscb-live-${'x'.repeat(32)}-9999999999`],
  ])('containerName(%p, %p) is %p, a live container name', (runId, pid, name) => {
    expect(containerName(runId, pid)).toBe(name)
    expect(isLiveContainerName(name)).toBe(true)
  })

  test("the owner PID defaults to this process's, so two runners started in the same second get different names", () => {
    expect(containerName('1700000000')).toBe(`cscb-live-1700000000-${process.pid}`)
    expect(containerName('1700000000', 1111)).not.toBe(containerName('1700000000', 2222))
  })

  test.each(['', 'ABC', '../x', 'a b', 'a-b', 'x'.repeat(33)])('containerName refuses the run id %p', (runId) => {
    expect(() => containerName(runId, 4242)).toThrow('run id must be lowercase letters and digits')
  })

  test.each([0, -1, 1.5, 12345678901, Number.NaN])('containerName refuses the owner PID %p', (pid) => {
    expect(() => containerName('1700000000', pid)).toThrow('owner PID must be a positive integer')
  })

  test("an older runner's bare cscb-live-<run id> is still a live container name (so leftover removal can sweep it)", () => {
    expect(isLiveContainerName('cscb-live-1700000000')).toBe(true)
  })

  test.each([
    'cscb-live-',
    'cscb-live-ABC',
    'cscb-live-1;rm',
    'cscb-live-abc-',
    'cscb-live-abc-0',
    'cscb-live-abc-12345678901',
    'cscb-live-a-b-1',
    'slack_bot_persona_a',
    'cscb_persona_a',
    'cscb-ci',
    'x-cscb-live-1',
  ])('%p is not a live container name', (name) => {
    expect(isLiveContainerName(name)).toBe(false)
  })
})

describe('parseContainerOwnership (the owner docker inspect shows for a name)', () => {
  const ME = 4242
  const ID = '0123456789abcdef'.repeat(4)
  const OURS = '{"cscb-live":"1","cscb-live-owner":"4242"}'
  const inspected = (labels: string, id = ID) => ({ code: 0, stdout: `${id}\t${labels}\n`, stderr: '' })
  const failed = (stderr: string) => ({ code: 1, stdout: '', stderr })

  test("the format reads the container's ID and labels only, never its env (which holds the Claude key)", () => {
    expect(INSPECT_OWNER_FORMAT).toBe('{{.Id}}\t{{json .Config.Labels}}')
  })

  test.each([
    ['no container of that name', failed(`Error: No such container: ${NAME}\n`), { kind: 'absent' }],
    ['no object of that name', failed(`Error: No such object: ${NAME}\n`), { kind: 'absent' }],
    ['docker failing (no daemon)', failed('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n'), { kind: 'unknown' }],
    ["labelled cscb-live=1 and this runner's PID", inspected(OURS), { kind: 'ours', id: ID }],
    ["another runner's PID", inspected('{"cscb-live":"1","cscb-live-owner":"777"}'), { kind: 'foreign' }],
    ['no owner label', inspected('{"cscb-live":"1"}'), { kind: 'foreign' }],
    ["this runner's PID but no cscb-live=1", inspected('{"cscb-live-owner":"4242"}'), { kind: 'foreign' }],
    ['no labels (null)', inspected('null'), { kind: 'foreign' }],
    ['an empty label set', inspected('{}'), { kind: 'foreign' }],
    ['an ID that is not 64 lowercase hex digits', inspected(OURS, ID.toUpperCase()), { kind: 'unknown' }],
    ['a short ID', inspected(OURS, 'abc123'), { kind: 'unknown' }],
    ['labels that are not JSON', inspected('{cscb-live:1'), { kind: 'unknown' }],
    ['labels that are a JSON array', inspected('["cscb-live=1"]'), { kind: 'unknown' }],
    ['no tab', { code: 0, stdout: `${ID}\n`, stderr: '' }, { kind: 'unknown' }],
    ['two lines', { code: 0, stdout: `${ID}\t${OURS}\n${ID}\t${OURS}\n`, stderr: '' }, { kind: 'unknown' }],
  ] as const)('%s', (_what, result, expected) => {
    expect(parseContainerOwnership(result, ME)).toEqual(expected)
  })
})

describe("describeContainerEnd (the container's part of a stopped run's note)", () => {
  // What the cleanup actually did, with the fix for any container it left: never "removed" when it was not.
  test.each([
    [null, `the test container ${NAME} may still exist (the cleanup did not finish)`],
    ['none-started', 'no test container had been started'],
    ['removed', 'the test container was removed (or was already gone)'],
    ['not-removed', `the test container ${NAME} could not be removed (see run.log): remove it with docker rm -f ${NAME}`],
    ['kept-running', `the test container ${NAME} was kept running (--keep-container)`],
    ['kept-stopped', `the test container ${NAME} was stopped with docker stop (its memory freed) and kept for inspection (--keep-container)`],
    ['stop-failed', `the test container ${NAME} was kept (--keep-container) but could not be stopped (see run.log): it may still be running; stop it with docker stop ${NAME}`],
  ] as Array<[ContainerEnd | null, string]>)('%p', (end, note) => {
    expect(describeContainerEnd(end, NAME)).toBe(note)
  })
})

describe('TestContainer', () => {
  test.each(['cscb-live-', 'cscb-ci', 'slack_bot_persona_a', 'cscb-live-UPPER'])('refuses to exec in %p', (name) => {
    const { calls, spawn } = recordingSpawn()
    expect(() => new TestContainer(new DockerCli(spawn, {}), name)).toThrow('refusing to exec')
    expect(calls).toEqual([])
  })

  test('exec runs docker exec as the test user in its home, in the named container', async () => {
    const { calls, spawn } = recordingSpawn()
    const c = new TestContainer(new DockerCli(spawn, { PATH: '/bin' }), NAME)
    await c.exec(['tmux', 'kill-session', '-t', 'slack_bot_persona_a'])
    await c.exec(['id'], { user: 'root' })
    expect(calls.map((x) => x.argv)).toEqual([
      ['docker', 'exec', '-u', 'testuser', '-w', '/home/testuser', '-e', 'HOME=/home/testuser', NAME, 'tmux', 'kill-session', '-t', 'slack_bot_persona_a'],
      ['docker', 'exec', '-u', 'root', '-w', '/root', '-e', 'HOME=/root', NAME, 'id'],
    ])
    expect(calls[0]!.options.env).toEqual({ PATH: '/bin' })
  })

  test("sh runs the script in bash with the plan's helpers sourced first", async () => {
    const { calls, spawn } = recordingSpawn()
    await new TestContainer(new DockerCli(spawn, {}), NAME).sh('mark')
    expect(calls[0]!.argv.slice(-3)).toEqual(['bash', '-c', `source ${HELPERS_PATH} || exit 97\nmark`])
  })

  test('writeFile sends the content on stdin, never in the argv, and names the path and mode as arguments', async () => {
    const { calls, spawn } = recordingSpawn()
    const content = `{"note": "${LEAK_SENTINEL}"}`
    await new TestContainer(new DockerCli(spawn, {}), NAME).writeFile('/home/testuser/x.json', content, '600')
    const call = calls[0]!
    expect(call.argv.slice(0, 3)).toEqual(['docker', 'exec', '-i'])
    expect(call.argv.slice(-3)).toEqual(['write', '/home/testuser/x.json', '600'])
    expect(call.options.stdin).toBe(content)
    assertNoLeak(call.argv)
  })

  test('writeFile refuses a mode that is not three octal digits, and reports a failed write by path and exit code', async () => {
    const ok = recordingSpawn()
    await expectRejectionToThrow(new TestContainer(new DockerCli(ok.spawn, {}), NAME).writeFile('/x', 'y', '6000'), 'three octal digits')
    expect(ok.calls).toEqual([])
    const failing = recordingSpawn({ code: 1, stderr: LEAK_SENTINEL })
    let err: unknown
    await new TestContainer(new DockerCli(failing.spawn, {}), NAME).writeFile('/x', LEAK_SENTINEL).catch((e) => (err = e))
    expect((err as Error).message).toBe('writing /x in the container failed (exit 1)')
    assertNoLeak(err)
  })

  test('buildExecArgs adds -i only for stdin and honours a workdir', () => {
    expect(buildExecArgs(NAME, ['ls'], { interactive: true, workdir: '/tmp' })).toEqual(['exec', '-i', '-u', 'testuser', '-w', '/tmp', '-e', 'HOME=/home/testuser', NAME, 'ls'])
  })
})

// ---------------------------------------------------------------------------
// The run lock (one run per mode at a time; a live run's container is never removed)
// ---------------------------------------------------------------------------

describe('RunLock', () => {
  const LOCK = '/cfg/run.lock'
  const ME = 4242

  /** Lock files in memory; `live` is the set of PIDs that are live ci-live runners. */
  function lockDeps(files: Record<string, string> = {}, live: number[] = [], extra: Partial<LockDeps> = {}) {
    const state = new Map(Object.entries(files))
    const deps: LockDeps = {
      createExclusive: (path, data) => (state.has(path) ? false : (state.set(path, data), true)),
      read: (path) => state.get(path) ?? null,
      unlink: (path) => void state.delete(path),
      isLiveRunner: (pid) => live.includes(pid),
      pid: ME,
      ...extra,
    }
    return { deps, state }
  }

  test('a free lock is taken with this PID and released once; release leaves a lock another runner took since', () => {
    const { deps, state } = lockDeps()
    const lock = RunLock.acquire(LOCK, 'run', deps)
    expect(state.get(LOCK)).toBe(`${ME}\n`)
    lock.release()
    lock.release()
    expect(state.has(LOCK)).toBe(false)

    const again = RunLock.acquire(LOCK, 'run', deps)
    state.set(LOCK, '777\n')
    again.release()
    expect(state.get(LOCK)).toBe('777\n')
  })

  test('a lock a live runner holds is not runnable, naming its PID and the path, and is left alone with no warning', () => {
    const { deps, state } = lockDeps({ [LOCK]: '777\n' }, [777], { isAlive: () => true })
    const warnings: string[] = []
    const err = (() => {
      try {
        RunLock.acquire(LOCK, '/ci-live dry run', deps, (w) => warnings.push(w))
      } catch (e) {
        return e as Error
      }
      throw new Error('expected a refusal')
    })()
    expect(err).toBeInstanceOf(NotRunnableError)
    expect(err.message).toBe(`another /ci-live dry run (PID 777) is in progress and holds ${LOCK}: wait for it to finish`)
    expect([state.get(LOCK), warnings]).toEqual(['777\n', []])
  })

  test.each([
    ['a dead PID', '777\n', { isAlive: () => false }, 'its PID 777 is not running'],
    ['a PID reused by another program, as after a VM reboot', '888\n', { isAlive: () => true }, 'its PID 888 is running but is no /ci-live runner (the PID was reused, as after a VM reboot)'],
    ['a PID whose liveness the deps cannot tell', '999\n', {}, 'its PID 999 is no live /ci-live runner'],
    ["this process's own PID", `${ME}\n`, { isAlive: () => true }, `it holds this process's own PID ${ME}`],
    ['text that is no PID', 'garbage', {}, 'it holds no PID'],
    ['an empty file', '', {}, 'it holds no PID'],
  ] as Array<[string, string, Partial<LockDeps>, string]>)('a stale lock (%s) is removed with a WARNING naming the path and why, then replaced', (_what, content, extra, why) => {
    const { deps, state } = lockDeps({ [LOCK]: content }, [], extra)
    const warnings: string[] = []
    RunLock.acquire(LOCK, 'run', deps, (w) => warnings.push(w))
    expect(state.get(LOCK)).toBe(`${ME}\n`)
    expect(warnings).toEqual([`WARNING: removed the stale run lock ${LOCK}: ${why}`])
  })

  test('a lock that keeps reappearing is not runnable, telling the operator to remove it if no run is in progress; one gone before it was read gets no warning', () => {
    const { deps } = lockDeps({}, [], { createExclusive: () => false, read: () => null })
    const warnings: string[] = []
    expect(() => RunLock.acquire(LOCK, 'run', deps, (w) => warnings.push(w))).toThrow(`could not take the run lock ${LOCK}: remove it if no /ci-live run is in progress`)
    expect(warnings).toEqual([])
  })

  test('lockHolder names only another live runner', () => {
    expect(lockHolder(LOCK, lockDeps({ [LOCK]: '777\n' }, [777]).deps)).toBe(777)
    expect(lockHolder(LOCK, lockDeps({ [LOCK]: `${ME}\n` }, [ME]).deps)).toBeNull()
    expect(lockHolder(LOCK, lockDeps({ [LOCK]: '777\n' }, []).deps)).toBeNull()
    expect(lockHolder(LOCK, lockDeps().deps)).toBeNull()
  })

  test.each([
    ['123\n', 123],
    ['123', 123],
    ['12345678901', null],
    ['-1', null],
    ['1 2', null],
    [null, null],
  ])('lockPid(%p) is %p', (text, pid) => {
    expect(lockPid(text)).toBe(pid)
  })

  describe('isLiveRunnerPid', () => {
    test.each([
      ['bun ci-live/run.ts --dry-run ', '/anywhere', true],
      ['/usr/local/bin/bun /repo/ci-live/run.ts ', '/', true],
      ['bun run.ts login ', '/repo/ci-live', true],
      ['bun run.ts ', '/repo/other', false],
      ['bun ci-live/run.tsx ', '/repo', false],
      ['bun test tests/ci-live-docker.test.ts ', '/repo', false],
    ])('%p in %p → %p', (cmdline, cwd, live) => {
      expect(isLiveRunnerPid(1234, () => cmdline, () => cwd)).toBe(live)
    })

    test.each([0, -5, 1.5, Number.NaN])('an impossible PID (%p) is not a runner, and /proc is not read', (pid) => {
      let reads = 0
      expect(isLiveRunnerPid(pid, () => (reads++, 'bun ci-live/run.ts'), () => null)).toBe(false)
      expect(reads).toBe(0)
    })

    test('a PID that is gone (no cmdline) is not a runner', () => {
      expect(isLiveRunnerPid(1234, () => null, () => '/repo/ci-live')).toBe(false)
    })
  })

  describe('on the real file system', () => {
    let dir: string
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'ci-live-lock-'))
    })
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    test('the lock file is created exclusively with mode 600 and removed on release', () => {
      const path = join(dir, 'run.lock')
      const lock = RunLock.acquire(path, 'run', { ...nodeLockDeps, isLiveRunner: () => false })
      expect([readFileSync(path, 'utf-8'), statSync(path).mode & 0o777]).toEqual([`${process.pid}\n`, 0o600])
      expect(nodeLockDeps.createExclusive(path, 'x')).toBe(false)
      lock.release()
      expect([nodeLockDeps.read(path), readdirSync(dir)]).toEqual([null, []])
      expect(() => nodeLockDeps.unlink(path)).not.toThrow()
    })

    test("isAlive: this process and PID 1 (another user's when not root: EPERM still means alive) are alive; a PID past Linux's PID_MAX_LIMIT is not", () => {
      expect([nodeLockDeps.isAlive!(process.pid), nodeLockDeps.isAlive!(1), nodeLockDeps.isAlive!(4_194_305)]).toEqual([true, true, false])
    })
  })
})

// ---------------------------------------------------------------------------
// The agent-director binary the image is built with: the given one, else the host's (the image's build context)
// ---------------------------------------------------------------------------

describe('hostAgentDirectorBinary', () => {
  const HOME_BIN = `${HOME}/.config/agent-director/bin/agent-director`
  const onPath = (...dirs: string[]) => dirs.join(delimiter)

  /**
   * A fake file system for the probe: an executable file, a file that is not
   * executable, an executable directory, a symlink (`-> target`), or a path
   * whose realpath or stat fails; any other path is missing. Every probe
   * call is logged in order.
   */
  type Entry = 'exec' | 'noexec' | 'dir' | 'realpath-fails' | 'stat-fails' | `-> ${string}`
  function fakeProbe(entries: Record<string, Entry>) {
    const calls: string[] = []
    const follow = (p: string): string => {
      const e = entries[p]
      return e?.startsWith('-> ') ? follow(e.slice(3)) : p
    }
    const probe: BinaryProbe = {
      assertExecutable: (p) => {
        calls.push(`access ${p}`)
        const e = entries[follow(p)]
        if (e === undefined || e === 'noexec') throw new Error(e === undefined ? 'ENOENT' : 'EACCES')
      },
      realpath: (p) => {
        calls.push(`realpath ${p}`)
        if (entries[p] === 'realpath-fails') throw new Error('ELOOP')
        return follow(p)
      },
      isFile: (p) => {
        calls.push(`isFile ${p}`)
        if (entries[p] === 'stat-fails') throw new Error('EIO')
        return entries[p] === 'exec' || entries[p] === 'noexec'
      },
    }
    return { probe, calls }
  }
  const accessed = (calls: string[]) => calls.filter((c) => c.startsWith('access ')).map((c) => c.slice('access '.length))

  test('the home install comes first, before any PATH entry', () => {
    const p = fakeProbe({ [HOME_BIN]: 'exec', '/opt/a/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, onPath('/opt/a'), p.probe)).toBe(HOME_BIN)
    expect(p.calls).toEqual([`access ${HOME_BIN}`, `realpath ${HOME_BIN}`, `isFile ${HOME_BIN}`])
  })

  test('without a home install, the PATH entries in order: the first match wins', () => {
    const p = fakeProbe({ '/opt/a/agent-director': 'exec', '/opt/b/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, onPath('/opt/c', '/opt/b', '/opt/a'), p.probe)).toBe('/opt/b/agent-director')
    expect(accessed(p.calls)).toEqual([HOME_BIN, '/opt/c/agent-director', '/opt/b/agent-director'])
  })

  test.each([
    ['missing', undefined],
    ['not executable', 'noexec'],
    ['a directory', 'dir'],
    ['a realpath that fails (a symlink loop)', 'realpath-fails'],
    ['a stat that fails', 'stat-fails'],
    ['a dangling symlink', '-> /gone/agent-director'],
    ['a symlink to a directory', '-> /opt/dir'],
  ] as const)('a candidate that is %s is skipped for the next one', (_what, entry) => {
    const entries: Record<string, Entry> = { '/opt/dir': 'dir', '/opt/b/agent-director': 'exec' }
    if (entry !== undefined) {
      entries[HOME_BIN] = entry
      entries['/opt/a/agent-director'] = entry
    }
    const p = fakeProbe(entries)
    expect(hostAgentDirectorBinary(HOME, onPath('/opt/a', '/opt/b'), p.probe)).toBe('/opt/b/agent-director')
    expect(accessed(p.calls)).toEqual([HOME_BIN, '/opt/a/agent-director', '/opt/b/agent-director'])
  })

  test('empty PATH entries are skipped, never read as a relative agent-director in the working directory', () => {
    const p = fakeProbe({ 'agent-director': 'exec', '/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, onPath('', '/opt/a', '', ''), p.probe)).toBeNull()
    expect(accessed(p.calls)).toEqual([HOME_BIN, '/opt/a/agent-director'])
  })

  test('the real path is returned, and it is the real path that must be a file', () => {
    const p = fakeProbe({ '/usr/local/bin/agent-director': '-> /opt/ad/2.0/agent-director', '/opt/ad/2.0/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, onPath('/usr/local/bin'), p.probe)).toBe('/opt/ad/2.0/agent-director')
    expect(p.calls.slice(-2)).toEqual(['realpath /usr/local/bin/agent-director', 'isFile /opt/ad/2.0/agent-director'])
    const home = fakeProbe({ [HOME_BIN]: '-> /opt/ad/1.0/agent-director', '/opt/ad/1.0/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, undefined, home.probe)).toBe('/opt/ad/1.0/agent-director')
  })

  test('an undefined PATH searches the home install only; nothing that matches is null', () => {
    const p = fakeProbe({ '/usr/bin/agent-director': 'exec' })
    expect(hostAgentDirectorBinary(HOME, undefined, p.probe)).toBeNull()
    expect(p.calls).toEqual([`access ${HOME_BIN}`])
    const none = fakeProbe({})
    expect(hostAgentDirectorBinary(HOME, onPath('/usr/bin', '/bin'), none.probe)).toBeNull()
    expect(accessed(none.calls)).toEqual([HOME_BIN, '/usr/bin/agent-director', '/bin/agent-director'])
  })

  describe(`selectAgentDirectorBinary: the binary given with ${AGENT_DIRECTOR_BINARY_OPTION}, else the host search`, () => {
    const OPTION = AGENT_DIRECTOR_BINARY_OPTION
    const GIVEN = '/given/agent-director'
    /** A home install and a PATH binary, both executable: a fallback to the search would find them. */
    const SEARCHABLE: Record<string, Entry> = { [HOME_BIN]: 'exec', '/opt/a/agent-director': 'exec', '/opt/dir': 'dir' }
    /** Every path the probe read, once each. */
    const touched = (calls: string[]) => [...new Set(calls.map((c) => c.slice(c.indexOf(' ') + 1)))]

    test('a given binary is returned by its real path, and the given path and its real path are all the probe reads: no home install or PATH candidate', () => {
      const real = '/given/store/agent-director-linux-amd64'
      const p = fakeProbe({ ...SEARCHABLE, [GIVEN]: `-> ${real}`, [real]: 'exec' })
      expect(selectAgentDirectorBinary(GIVEN, HOME, onPath('/opt/a'), p.probe)).toEqual({ source: 'given', path: real })
      expect(p.calls).toEqual([`realpath ${GIVEN}`, `isFile ${real}`, `access ${real}`])
    })

    // The fake's realpath answers a missing path with itself, so the exact reason for a missing path and a dangling
    // symlink is pinned on the real file system below; here every kind shows the refusal and that nothing else is read.
    test.each<[string, Entry | undefined, string]>([
      ['missing', undefined, expect.stringContaining(` given with ${OPTION} `)],
      ['a dangling symlink', '-> /gone/agent-director', expect.stringContaining(` given with ${OPTION} `)],
      ['not executable', 'noexec', `the file given with ${OPTION} is not executable (no execute bit for this user)`],
      ['a directory', 'dir', `the path given with ${OPTION} is not a regular file`],
      ['a symlink to a directory', '-> /opt/dir', `the path given with ${OPTION} is not a regular file`],
      ['a symlink loop (its realpath fails)', 'realpath-fails', `the path given with ${OPTION} does not exist (a missing file or a dangling symlink)`],
      ['unreadable (its stat fails)', 'stat-fails', `the path given with ${OPTION} cannot be read (its stat failed)`],
    ])('a given path that is %s is refused with a reason naming the option, never replaced by the search', (_what, entry, reason) => {
      const entries: Record<string, Entry> = { ...SEARCHABLE }
      if (entry !== undefined) entries[GIVEN] = entry
      const p = fakeProbe(entries)
      expect(selectAgentDirectorBinary(GIVEN, HOME, onPath('/opt/a'), p.probe)).toEqual({ source: 'given', path: null, reason })
      const real = entry?.startsWith('-> ') ? entry.slice(3) : GIVEN
      expect(p.calls.length).toBeGreaterThan(0)
      expect(touched(p.calls).filter((path) => path !== GIVEN && path !== real)).toEqual([])
    })

    test.each<[string, Record<string, Entry>, string | undefined]>([
      ['the home install', { [HOME_BIN]: 'exec', '/opt/a/agent-director': 'exec' }, onPath('/opt/a')],
      ['the first PATH match', { '/opt/b/agent-director': 'exec', '/opt/c/agent-director': 'exec' }, onPath('/opt/a', '/opt/b', '/opt/c')],
      ['a PATH symlink, by real path', { '/usr/local/bin/agent-director': '-> /opt/ad/2.0/agent-director', '/opt/ad/2.0/agent-director': 'exec' }, onPath('/usr/local/bin')],
      ['nothing (null)', { '/opt/a/agent-director': 'noexec' }, onPath('/opt/a', '/bin')],
      ['an undefined PATH (the home install only)', { '/usr/bin/agent-director': 'exec' }, undefined],
    ])("with none given, the host search answers, reading what it reads: %s", (_what, entries, path) => {
      const host = fakeProbe(entries)
      const selected = fakeProbe(entries)
      expect(selectAgentDirectorBinary(undefined, HOME, path, selected.probe)).toEqual({ source: 'found', path: hostAgentDirectorBinary(HOME, path, host.probe) })
      expect(selected.calls).toEqual(host.calls)
      expect(accessed(selected.calls)[0]).toBe(HOME_BIN)
    })
  })

  describe('on the real file system (the default probe)', () => {
    let root: string
    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'ci-live-ad-bin-')))
    })
    afterEach(() => {
      rmSync(root, { recursive: true, force: true })
    })

    /** A file under the temp root with an explicit mode (umask-proof). */
    function file(rel: string, mode: number): string {
      const path = join(root, rel)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, '#!/bin/sh\n')
      chmodSync(path, mode)
      return path
    }

    test('skips a file with no execute bit and a directory, and returns the real path behind a symlink; the home install wins when present', () => {
      const home = join(root, 'home')
      mkdirSync(home)
      file('noexec/agent-director', 0o644)
      mkdirSync(join(root, 'dir', 'agent-director'), { recursive: true })
      const real = file('store/agent-director-1.0', 0o755)
      mkdirSync(join(root, 'linked'))
      symlinkSync(real, join(root, 'linked', 'agent-director'))
      const path = onPath(join(root, 'noexec'), join(root, 'dir'), join(root, 'linked'))
      expect(hostAgentDirectorBinary(home, path)).toBe(real)
      expect(hostAgentDirectorBinary(home, onPath(join(root, 'noexec'), join(root, 'dir')))).toBeNull()
      const homeBin = file('home/.config/agent-director/bin/agent-director', 0o700)
      expect(hostAgentDirectorBinary(home, path)).toBe(homeBin)
    })

    /** A temp home install and a temp PATH directory (passed as an argument, never on the process PATH), each holding an executable agent-director. */
    function searchable(): { home: string; path: string } {
      file('home/.config/agent-director/bin/agent-director', 0o755)
      file('path/agent-director', 0o755)
      return { home: join(root, 'home'), path: onPath(join(root, 'path')) }
    }

    test(`a file given with ${AGENT_DIRECTOR_BINARY_OPTION} behind a symlink is selected by its real path, over the home install and PATH binaries`, () => {
      const { home, path } = searchable()
      const real = file('store/agent-director-linux-amd64', 0o755)
      mkdirSync(join(root, 'given'))
      symlinkSync(real, join(root, 'given', 'agent-director'))
      expect(selectAgentDirectorBinary(join(root, 'given', 'agent-director'), home, path)).toEqual({ source: 'given', path: real })
    })

    test.each<[string, () => string, string]>([
      ['missing', () => join(root, 'absent'), `the path given with ${AGENT_DIRECTOR_BINARY_OPTION} does not exist (a missing file or a dangling symlink)`],
      [
        'a dangling symlink',
        () => {
          symlinkSync(join(root, 'gone'), join(root, 'dangling'))
          return join(root, 'dangling')
        },
        `the path given with ${AGENT_DIRECTOR_BINARY_OPTION} does not exist (a missing file or a dangling symlink)`,
      ],
      [
        'a directory',
        () => {
          mkdirSync(join(root, 'dir'))
          return join(root, 'dir')
        },
        `the path given with ${AGENT_DIRECTOR_BINARY_OPTION} is not a regular file`,
      ],
      ['a file with no execute bit', () => file('noexec/agent-director', 0o644), `the file given with ${AGENT_DIRECTOR_BINARY_OPTION} is not executable (no execute bit for this user)`],
    ])('a given path that is %s is refused with its reason; the home install and PATH binaries are not used', (_what, given, reason) => {
      const { home, path } = searchable()
      expect(selectAgentDirectorBinary(given(), home, path)).toEqual({ source: 'given', path: null, reason })
    })
  })
})

// ---------------------------------------------------------------------------
// The live entrypoint's boot record
// ---------------------------------------------------------------------------

describe('the boot record (container-boot)', () => {
  test.each([
    ['a finished boot', 0, '1 ok', { boot: 1, status: 'ok' }],
    ['with the trailing newline the entrypoint writes', 0, '2 first-boot-failed\n', { boot: 2, status: 'first-boot-failed' }],
    ['a two-digit boot', 0, '12 ok\n', { boot: 12, status: 'ok' }],
    ['no record yet (cat failed)', 1, '', null],
    ['a non-zero exit, whatever was printed', 1, '1 ok\n', null],
    ['empty output', 0, '', null],
    ['garbage', 0, 'half a rec', null],
    ['an uppercase status', 0, '1 OK\n', null],
    ['no status', 0, '1\n', null],
    ['no boot number', 0, 'ok\n', null],
    ['a negative boot number', 0, '-1 ok\n', null],
    ['an extra field', 0, '1 ok extra\n', null],
    ['two records', 0, '1 ok\n2 ok\n', null],
  ] as const)('parseBootDone: %s', (_what, code, stdout, expected) => {
    expect(parseBootDone(code, stdout)).toEqual(expected)
  })

  test("bootReached: null while there is no record or it is an earlier boot's; the record itself at or above boot n, failed or not", () => {
    const rec = (boot: number, status = 'ok'): BootRecord => ({ boot, status })
    const [one, two, three, failed] = [rec(1), rec(2), rec(3), rec(2, 'first-boot-failed')]
    expect([bootReached(null, 1), bootReached(one, 2)]).toEqual([null, null])
    expect(bootReached(two, 2)).toBe(two)
    expect(bootReached(three, 2)).toBe(three)
    expect(bootReached(failed, 2)).toBe(failed)
  })

  test.each([
    ['a different boot than the one waited for', { boot: 3, status: 'ok' }, 2, 'the container entrypoint reports boot 3, not boot 2'],
    ['a failed boot', { boot: 1, status: 'first-boot-failed' }, 1, "the container entrypoint's boot 1 failed (first-boot-failed)"],
    ['a different boot that also failed: the number first', { boot: 2, status: 'first-boot-failed' }, 1, 'the container entrypoint reports boot 2, not boot 1'],
    ['the good boot', { boot: 2, status: 'ok' }, 2, null],
  ])('bootProblem: %s', (_what, done, n, expected) => {
    expect(bootProblem(done, n)).toBe(expected)
  })

  test('BOOT_DONE_FILE is where docker/live/entrypoint.sh writes "<boot> <status>", and every status it writes parses', () => {
    const entry = readFileSync(join(import.meta.dir, '..', 'docker', 'live', 'entrypoint.sh'), 'utf-8')
    expect(entry).toContain(`BOOT_DIR=${dirname(BOOT_DONE_FILE)}\n`)
    expect(entry).toContain(`BOOT_DONE="\${BOOT_DIR}/${basename(BOOT_DONE_FILE)}"`)
    expect(entry).toContain(`printf '%s %s\\n' "\${boot}" "\${status}" > "\${BOOT_DONE}.tmp"`)
    const statuses = [...new Set([...entry.matchAll(/\bstatus=([^\s;}]+)/g)].map((m) => m[1]!))].sort()
    expect(statuses).toEqual(['first-boot-failed', 'ok'])
    for (const status of statuses) expect(parseBootDone(0, `7 ${status}\n`)).toEqual({ boot: 7, status })
  })
})

// ---------------------------------------------------------------------------
// Wiring in the modules no test imports (source audit)
// ---------------------------------------------------------------------------

const CI_LIVE = join(import.meta.dir, '..', 'ci-live')

function runnerSources(dir = CI_LIVE): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (entry === 'node_modules') return []
    if (statSync(path).isDirectory()) return runnerSources(path)
    return path.endsWith('.ts') ? [path] : []
  })
}

function code(rel: string): string {
  return stripComments(readFileSync(join(CI_LIVE, rel), 'utf-8'))
}

/** Every part is in `text`, in this order (by first occurrence). */
function expectInOrder(text: string, parts: string[]): void {
  const at = parts.map((s) => text.indexOf(s))
  expect(parts.filter((_, i) => at[i]! < 0)).toEqual([])
  expect([...at].sort((a, b) => a - b)).toEqual(at)
}

describe('shellScriptCommands (the runner-wiring audit\'s bash -c collector)', () => {
  test('F3 literal template spans after interpolation', () => {
    expect(shellScriptCommands('run(["sh", "-ce", `echo ${ready}; tmux ls`])').commands).toEqual(['tmux ls'])
    expect(shellScriptCommands('run(["sh", "-c", `echo ${ready} "x; tmux ls"`])').commands).toEqual([])
  })
  // Review regressions use source literals, never execute the planted shell text.
  test.each([
    ["R4 builtin nested exec", "run([\"sh\", \"-c\", \"builtin builtin exec tmux ls\"])", ["tmux ls"]],
    ["R4 builtin nested eval", "run([\"sh\", \"-c\", \"builtin builtin eval 'tmux ls'\"])", ["tmux ls"]],
    ["R4 builtin nested terminators eval", "run([\"sh\", \"-c\", \"builtin -- builtin -- eval 'tmux ls'\"])", ["tmux ls"]],
    ["R4 stdbuf i joined", "run([\"sh\", \"-c\", \"stdbuf --i=0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf i separate", "run([\"sh\", \"-c\", \"stdbuf --i 0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf in joined", "run([\"sh\", \"-c\", \"stdbuf --in=0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf in separate", "run([\"sh\", \"-c\", \"stdbuf --in 0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf inp joined", "run([\"sh\", \"-c\", \"stdbuf --inp=0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf inp separate", "run([\"sh\", \"-c\", \"stdbuf --inp 0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf inpu joined", "run([\"sh\", \"-c\", \"stdbuf --inpu=0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf inpu separate", "run([\"sh\", \"-c\", \"stdbuf --inpu 0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf input joined", "run([\"sh\", \"-c\", \"stdbuf --input=0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf input separate", "run([\"sh\", \"-c\", \"stdbuf --input 0 tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf o joined", "run([\"sh\", \"-c\", \"stdbuf --o=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf o separate", "run([\"sh\", \"-c\", \"stdbuf --o L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf ou joined", "run([\"sh\", \"-c\", \"stdbuf --ou=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf ou separate", "run([\"sh\", \"-c\", \"stdbuf --ou L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf out joined", "run([\"sh\", \"-c\", \"stdbuf --out=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf out separate", "run([\"sh\", \"-c\", \"stdbuf --out L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf outp joined", "run([\"sh\", \"-c\", \"stdbuf --outp=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf outp separate", "run([\"sh\", \"-c\", \"stdbuf --outp L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf outpu joined", "run([\"sh\", \"-c\", \"stdbuf --outpu=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf outpu separate", "run([\"sh\", \"-c\", \"stdbuf --outpu L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf output joined", "run([\"sh\", \"-c\", \"stdbuf --output=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf output separate", "run([\"sh\", \"-c\", \"stdbuf --output L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf e joined", "run([\"sh\", \"-c\", \"stdbuf --e=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf e separate", "run([\"sh\", \"-c\", \"stdbuf --e L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf er joined", "run([\"sh\", \"-c\", \"stdbuf --er=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf er separate", "run([\"sh\", \"-c\", \"stdbuf --er L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf err joined", "run([\"sh\", \"-c\", \"stdbuf --err=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf err separate", "run([\"sh\", \"-c\", \"stdbuf --err L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf erro joined", "run([\"sh\", \"-c\", \"stdbuf --erro=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf erro separate", "run([\"sh\", \"-c\", \"stdbuf --erro L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf error joined", "run([\"sh\", \"-c\", \"stdbuf --error=L tmux ls\"])", ["tmux ls"]],
    ["R4 stdbuf error separate", "run([\"sh\", \"-c\", \"stdbuf --error L tmux ls\"])", ["tmux ls"]],
    ["R4 builtin nested external is inert", "run([\"sh\", \"-c\", \"builtin builtin tmux ls\"])", []],
    ["R4 builtin nested terminated external is inert", "run([\"sh\", \"-c\", \"builtin -- builtin -- tmux ls\"])", []],
    ["R4 stdbuf joined abbreviated mode data", "run([\"sh\", \"-c\", \"stdbuf --out=0 echo tmux\"])", []],
    ["R4 stdbuf separate abbreviated mode data", "run([\"sh\", \"-c\", \"stdbuf --out tmux echo x\"])", []],
    ["R3 xargs eof omitted value", "run([\"sh\", \"-c\", \"xargs --eof tmux ls\"])", ["tmux ls"]],
    ["R3 xargs eof command with arguments", "run([\"sh\", \"-c\", \"xargs --eof tmux echo x\"])", ["tmux echo x"]],
    ["R3 xargs eof following word is executable", "run([\"sh\", \"-c\", \"xargs --eof END tmux ls\"])", []],
    ["R3 xargs replace omitted value", "run([\"sh\", \"-c\", \"xargs --replace tmux ls\"])", ["tmux ls"]],
    ["R3 xargs replace command with arguments", "run([\"sh\", \"-c\", \"xargs --replace tmux echo x\"])", ["tmux echo x"]],
    ["R3 xargs replace following word is executable", "run([\"sh\", \"-c\", \"xargs --replace {} tmux ls\"])", []],
    ["R3 xargs max-lines omitted value", "run([\"sh\", \"-c\", \"xargs --max-lines tmux ls\"])", ["tmux ls"]],
    ["R3 xargs max-lines command with arguments", "run([\"sh\", \"-c\", \"xargs --max-lines tmux echo x\"])", ["tmux echo x"]],
    ["R3 xargs max-lines following word is executable", "run([\"sh\", \"-c\", \"xargs --max-lines 1 tmux ls\"])", []],
    ["R3 builtin external is inert", "run([\"sh\", \"-c\", \"builtin tmux ls\"])", []],
    ["R3 doas config check is inert", "run([\"sh\", \"-c\", \"doas -C config tmux ls\"])", []],
    ["R3 stdbuf needs a mode", "run([\"sh\", \"-c\", \"stdbuf tmux ls\"])", []],
    ["R3 stdbuf valid input next", "run([\"sh\", \"-c\", \"stdbuf -i 0 tmux ls\"])", ["tmux ls"]],
    ["R3 stdbuf valid input attached", "run([\"sh\", \"-c\", \"stdbuf -i0 tmux ls\"])", ["tmux ls"]],
    ["R3 stdbuf valid input long", "run([\"sh\", \"-c\", \"stdbuf --input 0 tmux ls\"])", ["tmux ls"]],
    ["R3 stdbuf valid input joined", "run([\"sh\", \"-c\", \"stdbuf --input=0 tmux ls\"])", ["tmux ls"]],
    ["R3 xargs valid attached max lines", "run([\"sh\", \"-c\", \"xargs -l1 tmux ls\"])", ["tmux ls"]],
    ["R3 builtin terminator eval", "run([\"sh\", \"-c\", \"builtin -- eval 'tmux ls'\"])", ["tmux ls"]],
    ["R3 builtin terminator exec", "run([\"sh\", \"-c\", \"builtin -- exec tmux ls\"])", ["tmux ls"]],
    ["R3 builtin terminator command exec", "run([\"sh\", \"-c\", \"builtin -- command exec tmux ls\"])", ["tmux ls"]],
    ["R3 builtin terminator external is inert", "run([\"sh\", \"-c\", \"builtin -- tmux ls\"])", []],
    ["R3 builtin wrapper is not a builtin", "run([\"sh\", \"-c\", \"builtin nice -n 5 tmux ls\"])", []],
    ["R3 builtin terminator wrapper is inert", "run([\"sh\", \"-c\", \"builtin -- nice -n 5 tmux ls\"])", []],
    ["R3 builtin external env is inert", "run([\"sh\", \"-c\", \"builtin env tmux ls\"])", []],
    ["R3 doas attached config check is inert", "run([\"sh\", \"-c\", \"doas -Cconfig tmux ls\"])", []],
    ["R3 doas clustered config check is inert", "run([\"sh\", \"-c\", \"doas -nCconfig tmux ls\"])", []],
    ["R3 stdbuf unrelated option is not mode", "run([\"sh\", \"-c\", \"stdbuf -v tmux ls\"])", []],
    ["R3 stdbuf terminator cannot supply mode", "run([\"sh\", \"-c\", \"stdbuf -- tmux ls\"])", []],
    ["R2w time bare", "run([\"sh\", \"-c\", \"time tmux ls\"])", ["tmux ls"]],
    ["R2w nice bare", "run([\"sh\", \"-c\", \"nice tmux ls\"])", ["tmux ls"]],
    ["R2w setsid bare", "run([\"sh\", \"-c\", \"setsid tmux ls\"])", ["tmux ls"]],
    ["R2w xargs bare", "run([\"sh\", \"-c\", \"xargs tmux ls\"])", ["tmux ls"]],
    ["R2w doas bare", "run([\"sh\", \"-c\", \"doas tmux ls\"])", ["tmux ls"]],
    ["R2w time flags", "run([\"sh\", \"-c\", \"time -pav tmux ls\"])", ["tmux ls"]],
    ["R2w time format", "run([\"sh\", \"-c\", \"time -f '%e' tmux ls\"])", ["tmux ls"]],
    ["R2w time output", "run([\"sh\", \"-c\", \"time -o output tmux ls\"])", ["tmux ls"]],
    ["R2w time long format", "run([\"sh\", \"-c\", \"time --format '%e' tmux ls\"])", ["tmux ls"]],
    ["R2w time long output", "run([\"sh\", \"-c\", \"time --output output tmux ls\"])", ["tmux ls"]],
    ["R2w time joined format", "run([\"sh\", \"-c\", \"time --format='%e' tmux ls\"])", ["tmux ls"]],
    ["R2w time joined output", "run([\"sh\", \"-c\", \"time --output=output tmux ls\"])", ["tmux ls"]],
    ["R2w nice adjustment", "run([\"sh\", \"-c\", \"nice -n 5 tmux ls\"])", ["tmux ls"]],
    ["R2w nice numeric", "run([\"sh\", \"-c\", \"nice -5 tmux ls\"])", ["tmux ls"]],
    ["R2w nice long adjustment", "run([\"sh\", \"-c\", \"nice --adjustment 5 tmux ls\"])", ["tmux ls"]],
    ["R2w nice joined adjustment", "run([\"sh\", \"-c\", \"nice --adjustment=5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout duration", "run([\"sh\", \"-c\", \"timeout 5s tmux ls\"])", ["tmux ls"]],
    ["R2w timeout signal", "run([\"sh\", \"-c\", \"timeout -s KILL 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout kill after", "run([\"sh\", \"-c\", \"timeout -k 2 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout long signal", "run([\"sh\", \"-c\", \"timeout --signal KILL 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout long kill after", "run([\"sh\", \"-c\", \"timeout --kill-after 2 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout joined signal", "run([\"sh\", \"-c\", \"timeout --signal=KILL 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout joined kill after", "run([\"sh\", \"-c\", \"timeout --kill-after=2 5 tmux ls\"])", ["tmux ls"]],
    ["R2w timeout flags", "run([\"sh\", \"-c\", \"timeout --preserve-status --foreground -v 5 tmux ls\"])", ["tmux ls"]],
    ["R2w setsid flags", "run([\"sh\", \"-c\", \"setsid -cfw tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf output", "run([\"sh\", \"-c\", \"stdbuf -o L tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf attached output", "run([\"sh\", \"-c\", \"stdbuf -oL tmux ls\"])", ["tmux ls"]],
    ["R2w builtin eval", "run([\"sh\", \"-c\", \"builtin eval 'tmux ls'\"])", ["tmux ls"]],
    ["R2w builtin exec", "run([\"sh\", \"-c\", \"builtin exec tmux ls\"])", ["tmux ls"]],
    ["R2w doas user", "run([\"sh\", \"-c\", \"doas -u root tmux ls\"])", ["tmux ls"]],
    ["R2w chained wrappers", "run([\"sh\", \"-c\", \"nohup nice timeout 5 tmux ls\"])", ["tmux ls"]],
    ["R2w separator time", "run([\"sh\", \"-c\", \"echo ready; time tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf output long", "run([\"sh\", \"-c\", \"stdbuf --output L tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf output joined", "run([\"sh\", \"-c\", \"stdbuf --output=L tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf error next", "run([\"sh\", \"-c\", \"stdbuf -e L tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf error attached", "run([\"sh\", \"-c\", \"stdbuf -eL tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf error long", "run([\"sh\", \"-c\", \"stdbuf --error L tmux ls\"])", ["tmux ls"]],
    ["R2w stdbuf error joined", "run([\"sh\", \"-c\", \"stdbuf --error=L tmux ls\"])", ["tmux ls"]],
    ["R2w xargs arg-file next", "run([\"sh\", \"-c\", \"xargs -a input tmux ls\"])", ["tmux ls"]],
    ["R2w xargs arg-file attached", "run([\"sh\", \"-c\", \"xargs -ainput tmux ls\"])", ["tmux ls"]],
    ["R2w xargs arg-file long", "run([\"sh\", \"-c\", \"xargs --arg-file input tmux ls\"])", ["tmux ls"]],
    ["R2w xargs arg-file joined", "run([\"sh\", \"-c\", \"xargs --arg-file=input tmux ls\"])", ["tmux ls"]],
    ["R2w xargs delimiter next", "run([\"sh\", \"-c\", \"xargs -d , tmux ls\"])", ["tmux ls"]],
    ["R2w xargs delimiter attached", "run([\"sh\", \"-c\", \"xargs -d, tmux ls\"])", ["tmux ls"]],
    ["R2w xargs delimiter long", "run([\"sh\", \"-c\", \"xargs --delimiter , tmux ls\"])", ["tmux ls"]],
    ["R2w xargs delimiter joined", "run([\"sh\", \"-c\", \"xargs --delimiter=, tmux ls\"])", ["tmux ls"]],
    ["R2w xargs eof next", "run([\"sh\", \"-c\", \"xargs -E END tmux ls\"])", ["tmux ls"]],
    ["R2w xargs eof attached", "run([\"sh\", \"-c\", \"xargs -EEND tmux ls\"])", ["tmux ls"]],
    ["R2w xargs eof joined", "run([\"sh\", \"-c\", \"xargs --eof=END tmux ls\"])", ["tmux ls"]],
    ["R2w xargs replace next", "run([\"sh\", \"-c\", \"xargs -I {} tmux ls\"])", ["tmux ls"]],
    ["R2w xargs replace attached", "run([\"sh\", \"-c\", \"xargs -I{} tmux ls\"])", ["tmux ls"]],
    ["R2w xargs replace joined", "run([\"sh\", \"-c\", \"xargs --replace={} tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-lines next", "run([\"sh\", \"-c\", \"xargs -L 1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-lines attached", "run([\"sh\", \"-c\", \"xargs -L1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-lines joined", "run([\"sh\", \"-c\", \"xargs --max-lines=1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-args next", "run([\"sh\", \"-c\", \"xargs -n 1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-args attached", "run([\"sh\", \"-c\", \"xargs -n1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-args long", "run([\"sh\", \"-c\", \"xargs --max-args 1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-args joined", "run([\"sh\", \"-c\", \"xargs --max-args=1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-procs next", "run([\"sh\", \"-c\", \"xargs -P 1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-procs attached", "run([\"sh\", \"-c\", \"xargs -P1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-procs long", "run([\"sh\", \"-c\", \"xargs --max-procs 1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-procs joined", "run([\"sh\", \"-c\", \"xargs --max-procs=1 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-chars next", "run([\"sh\", \"-c\", \"xargs -s 128 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-chars attached", "run([\"sh\", \"-c\", \"xargs -s128 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-chars long", "run([\"sh\", \"-c\", \"xargs --max-chars 128 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs max-chars joined", "run([\"sh\", \"-c\", \"xargs --max-chars=128 tmux ls\"])", ["tmux ls"]],
    ["R2w xargs process slot", "run([\"sh\", \"-c\", \"xargs --process-slot-var SLOT tmux ls\"])", ["tmux ls"]],
    ["R2w xargs joined process slot", "run([\"sh\", \"-c\", \"xargs --process-slot-var=SLOT tmux ls\"])", ["tmux ls"]],
    ["R2w xargs optional e bare", "run([\"sh\", \"-c\", \"xargs -e tmux ls\"])", ["tmux ls"]],
    ["R2w xargs optional e attached", "run([\"sh\", \"-c\", \"xargs -eVALUE tmux ls\"])", ["tmux ls"]],
    ["R2w xargs optional i bare", "run([\"sh\", \"-c\", \"xargs -i tmux ls\"])", ["tmux ls"]],
    ["R2w xargs optional i attached", "run([\"sh\", \"-c\", \"xargs -iVALUE tmux ls\"])", ["tmux ls"]],
    ["R2w xargs optional l bare", "run([\"sh\", \"-c\", \"xargs -l tmux ls\"])", ["tmux ls"]],
    ["R2w xargs replace operand", "run([\"sh\", \"-c\", \"xargs -I tmux echo x\"])", []],
    ["R2w stdbuf output operand", "run([\"sh\", \"-c\", \"stdbuf -o tmux echo x\"])", []],
    ["R2w time output operand", "run([\"sh\", \"-c\", \"time -o tmux echo x\"])", []],
    ["R2w xargs data", "run([\"sh\", \"-c\", \"xargs echo tmux\"])", []],
    ["R2w timeout data", "run([\"sh\", \"-c\", \"timeout 5 echo tmux\"])", []],
    ["R2w timeout duration operand", "run([\"sh\", \"-c\", \"timeout tmux echo x\"])", []],
    ["R2w nice adjustment operand", "run([\"sh\", \"-c\", \"nice -n tmux echo x\"])", []],
    ["R2w doas user operand", "run([\"sh\", \"-c\", \"doas -u tmux echo x\"])", []],
    ["R2w doas config operand", "run([\"sh\", \"-c\", \"doas -C tmux echo x\"])", []],
    ["R2w time benign format", "run([\"sh\", \"-c\", \"time --format tmux echo x\"])", []],
    ["R2w time benign format joined", "run([\"sh\", \"-c\", \"time --format=tmux echo x\"])", []],
    ["R2w time benign output", "run([\"sh\", \"-c\", \"time --output tmux echo x\"])", []],
    ["R2w time benign output joined", "run([\"sh\", \"-c\", \"time --output=tmux echo x\"])", []],
    ["R2w nice benign adjustment", "run([\"sh\", \"-c\", \"nice --adjustment tmux echo x\"])", []],
    ["R2w nice benign adjustment joined", "run([\"sh\", \"-c\", \"nice --adjustment=tmux echo x\"])", []],
    ["R2w timeout benign signal", "run([\"sh\", \"-c\", \"timeout --signal tmux 5 echo x\"])", []],
    ["R2w timeout benign signal joined", "run([\"sh\", \"-c\", \"timeout --signal=tmux 5 echo x\"])", []],
    ["R2w timeout benign kill-after", "run([\"sh\", \"-c\", \"timeout --kill-after tmux 5 echo x\"])", []],
    ["R2w timeout benign kill-after joined", "run([\"sh\", \"-c\", \"timeout --kill-after=tmux 5 echo x\"])", []],
    ["R2w stdbuf benign input", "run([\"sh\", \"-c\", \"stdbuf --input tmux echo x\"])", []],
    ["R2w stdbuf benign input joined", "run([\"sh\", \"-c\", \"stdbuf --input=tmux echo x\"])", []],
    ["R2w stdbuf benign output", "run([\"sh\", \"-c\", \"stdbuf --output tmux echo x\"])", []],
    ["R2w stdbuf benign output joined", "run([\"sh\", \"-c\", \"stdbuf --output=tmux echo x\"])", []],
    ["R2w stdbuf benign error", "run([\"sh\", \"-c\", \"stdbuf --error tmux echo x\"])", []],
    ["R2w stdbuf benign error joined", "run([\"sh\", \"-c\", \"stdbuf --error=tmux echo x\"])", []],
    ["R2w xargs benign arg-file", "run([\"sh\", \"-c\", \"xargs --arg-file tmux echo x\"])", []],
    ["R2w xargs benign arg-file joined", "run([\"sh\", \"-c\", \"xargs --arg-file=tmux echo x\"])", []],
    ["R2w xargs benign delimiter", "run([\"sh\", \"-c\", \"xargs --delimiter tmux echo x\"])", []],
    ["R2w xargs benign delimiter joined", "run([\"sh\", \"-c\", \"xargs --delimiter=tmux echo x\"])", []],
    ["R2w xargs benign eof joined", "run([\"sh\", \"-c\", \"xargs --eof=tmux echo x\"])", []],
    ["R2w xargs benign replace joined", "run([\"sh\", \"-c\", \"xargs --replace=tmux echo x\"])", []],
    ["R2w xargs benign max-lines joined", "run([\"sh\", \"-c\", \"xargs --max-lines=tmux echo x\"])", []],
    ["R2w xargs benign max-args", "run([\"sh\", \"-c\", \"xargs --max-args tmux echo x\"])", []],
    ["R2w xargs benign max-args joined", "run([\"sh\", \"-c\", \"xargs --max-args=tmux echo x\"])", []],
    ["R2w xargs benign max-procs", "run([\"sh\", \"-c\", \"xargs --max-procs tmux echo x\"])", []],
    ["R2w xargs benign max-procs joined", "run([\"sh\", \"-c\", \"xargs --max-procs=tmux echo x\"])", []],
    ["R2w xargs benign max-chars", "run([\"sh\", \"-c\", \"xargs --max-chars tmux echo x\"])", []],
    ["R2w xargs benign max-chars joined", "run([\"sh\", \"-c\", \"xargs --max-chars=tmux echo x\"])", []],
    ["R2w xargs benign process-slot-var", "run([\"sh\", \"-c\", \"xargs --process-slot-var tmux echo x\"])", []],
    ["R2w xargs benign process-slot-var joined", "run([\"sh\", \"-c\", \"xargs --process-slot-var=tmux echo x\"])", []],
    ["R2w time help is inert", "run([\"sh\", \"-c\", \"time --help tmux ls\"])", []],
    ["R2w nice help is inert", "run([\"sh\", \"-c\", \"nice --help tmux ls\"])", []],
    ["R2w timeout help is inert", "run([\"sh\", \"-c\", \"timeout --help tmux ls\"])", []],
    ["R2w setsid help is inert", "run([\"sh\", \"-c\", \"setsid --help tmux ls\"])", []],
    ["R2w stdbuf help is inert", "run([\"sh\", \"-c\", \"stdbuf --help tmux ls\"])", []],
    ["R2w xargs help is inert", "run([\"sh\", \"-c\", \"xargs --help tmux ls\"])", []],
    ["R2w doas help is inert", "run([\"sh\", \"-c\", \"doas --help tmux ls\"])", []],
    ["R1 redirection fd output", "run([\"sh\", \"-c\", \"echo ready; 2>/dev/null tmux ls\"])", ["tmux ls"]],
    ["R1 redirection leading output", "run([\"sh\", \"-c\", \"echo ready; >/tmp/cscb-audit tmux ls\"])", ["tmux ls"]],
    ["R1 redirection attached output", "run([\"sh\", \"-c\", \"echo ready; tmux>/dev/null\"])", ["tmux >/dev/null"]],
    ["R1 redirection append", "run([\"sh\", \"-c\", \"2>>/dev/null tmux ls\"])", ["tmux ls"]],
    ["R1 redirection input", "run([\"sh\", \"-c\", \"</dev/null tmux ls\"])", ["tmux ls"]],
    ["R1 redirection duplicate output", "run([\"sh\", \"-c\", \"2>&1 tmux ls\"])", ["tmux ls"]],
    ["R1 redirection duplicate input", "run([\"sh\", \"-c\", \"3<&0 tmux ls\"])", ["tmux ls"]],
    ["R1 redirection combined output", "run([\"sh\", \"-c\", \"&>/dev/null tmux ls\"])", ["tmux ls"]],
    ["R1 redirection combined append", "run([\"sh\", \"-c\", \"&>>/dev/null tmux ls\"])", ["tmux ls"]],
    ["R1 redirection clobber", "run([\"sh\", \"-c\", \">|/tmp/cscb-audit tmux ls\"])", ["tmux ls"]],
    ["R1 redirection read write", "run([\"sh\", \"-c\", \"3<>/tmp/cscb-audit tmux ls\"])", ["tmux ls"]],
    ["R1 redirection here string", "run([\"sh\", \"-c\", \"<<<'data' tmux ls\"])", ["tmux ls"]],
    ["R1 redirection substitution operand", "run([\"sh\", \"-c\", \">$(tmux ls) echo x\"])", ["tmux ls"]],
    ["R1 redirection allocated fd", "run([\"sh\", \"-c\", \"{output}>/tmp/cscb-audit tmux ls\"])", ["tmux ls"]],
    ["R1 redirection quoted text", "run([\"sh\", \"-c\", \"echo \\\">\\\" tmux ls\"])", []],
    ["R1 redirection named operand", "run([\"sh\", \"-c\", \"echo x >tmux\"])", []],
    ["R1 redirection quoted operand", "run([\"sh\", \"-c\", \"echo x >\\\"tmux\\\"\"])", []],
    ["R1 redirection leading named operand", "run([\"sh\", \"-c\", \"2>tmux echo x\"])", []],
    ["R1 redirection benign", "run([\"sh\", \"-c\", \">/tmp/cscb-audit echo tmux\"])", []],
    ["R1 eval literal", "run([\"sh\", \"-c\", \"eval 'echo ready; tmux ls'\"])", ["tmux ls"]],
    ["R1 eval joined argv", "run([\"sh\", \"-c\", \"eval 'echo ready;' 'tmux ls'\"])", ["tmux ls"]],
    ["R1 eval terminator", "run([\"sh\", \"-c\", \"eval -- 'tmux ls'\"])", ["tmux ls"]],
    ["R1 eval command wrapper", "run([\"sh\", \"-c\", \"command eval 'tmux ls'\"])", ["tmux ls"]],
    ["R1 eval nested", "run([\"sh\", \"-c\", \"eval \\\"eval 'tmux ls'\\\"\"])", ["tmux ls"]],
    ["R1 eval benign", "run([\"sh\", \"-c\", \"eval 'echo tmux'\"])", []],
    ["R1 eval echo data", "run([\"sh\", \"-c\", \"echo 'echo ready; tmux ls'\"])", []],
    ["R1 eval printf data", "run([\"sh\", \"-c\", \"printf '%s' 'echo ready; tmux ls'\"])", []],
    ["R1 plus errexit", "run([\"sh\", \"-c\", \"sh +e -c 'tmux ls'\"])", ["tmux ls"]],
    ["R1 plus named option", "run([\"sh\", \"-c\", \"bash +o history -c 'tmux ls'\"])", ["tmux ls"]],
    ["R1 plus shopt option", "run([\"sh\", \"-c\", \"bash +O extglob -c 'tmux ls'\"])", ["tmux ls"]],
    ["R1 plus clustered flags", "run([\"sh\", \"-c\", \"sh +ex -ce 'tmux ls'\"])", ["tmux ls"]],
    ["R1 plus benign operand", "run([\"sh\", \"-c\", \"sh +o tmux -c 'echo ok'\"])", []],
    ["F1 quoted substitution parenthesis", "run([\"bash\", \"-c\", \"echo $(printf ')'; tmux ls)\"])", ["tmux ls"]],
    ["F1 single quoted backslash", "run([\"bash\", \"-c\", \"echo '\\\\'; tmux ls\"])", ["tmux ls"]],
    ["F1 comment apostrophe", "run([\"bash\", \"-c\", \"echo ok # here's why\\ntmux ls\"])", ["tmux ls"]],
    ["F1 substitution comment", "run([\"bash\", \"-c\", \"echo $(echo ok # ) ' ignored\\ntmux ls)\"])", ["tmux ls"]],
    ["F1 nested substitution", "run([\"bash\", \"-c\", \"echo \\\"$(printf \\\")\\\"; echo $(tmux ls))\\\"\"])", ["tmux ls"]],
    ["F2 nested quoted executable", "run([\"bash\", \"-c\", \"sh -c \\\"\\\\\\\"tmux\\\\\\\" ls\\\"\"])", ["tmux ls"]],
    ["F2 concatenated quoted executable", "run([\"bash\", \"-c\", \"t'mu'x ls\"])", ["tmux ls"]],
    ["F2 escaped executable", "run([\"bash\", \"-c\", \"t\\\\mux ls\"])", ["tmux ls"]],
    ["F4 sudo clustered operand", "run([\"bash\", \"-c\", \"sudo -nu root tmux ls\"])", ["tmux ls"]],
    ["F4 sudo attached operand", "run([\"bash\", \"-c\", \"sudo -nuroot tmux ls\"])", ["tmux ls"]],
    ["F4 env split string", "run([\"bash\", \"-c\", \"env -S \\\"tmux ls\\\"\"])", ["tmux ls"]],
    ["F4 env long split string", "run([\"bash\", \"-c\", \"env --split-string=\\\"tmux ls\\\"\"])", ["tmux ls"]],
    ["F4 shell clustered c flag", "run([\"bash\", \"-c\", \"sh -ce \\\"tmux ls\\\"\"])", ["tmux ls"]],
    ["F5 compound subshell", "run([\"bash\", \"-c\", \"true; (tmux ls)\"])", ["tmux ls"]],
    ["F5 nested grouping", "run([\"bash\", \"-c\", \"true; ( (echo ok);(tmux ls))\"])", ["tmux ls"]],
    ["F1 inert shell comment", "run([\"bash\", \"-c\", \"echo ok # ; tmux ls\"])", []],
    ["F1 comment quote and substitution", "run([\"bash\", \"-c\", \"echo ok # \\\" $(tmux ls) `tmux ls`\"])", []],
    ["F1 quoted separators", "run([\"bash\", \"-c\", \"echo '; tmux ls'\"])", []],
    ["F1 escaped separator", "run([\"bash\", \"-c\", \"echo x\\\\; tmux ls\"])", []],
    ["F1 escaped substitution", "run([\"bash\", \"-c\", \"echo \\\\$\\\\(tmux ls\\\\)\"])", []],
    ["F2 literal backslash n", "run([\"bash\", \"-c\", \"echo x\\\\ntmux ls\"])", []],
    ["F2 quoted literal backslash n", "run([\"bash\", \"-c\", \"echo \\\"x\\\\ntmux ls\\\"\"])", []],
    ["F2 nested quoted prose", "run([\"bash\", \"-c\", \"sh -c 'echo \\\"tmux ls\\\"'\"])", []],
    ["F4 sudo benign", "run([\"bash\", \"-c\", \"sudo -nu root echo tmux ls\"])", []],
    ["F4 env split benign", "run([\"bash\", \"-c\", \"env -S \\\"echo tmux ls\\\"\"])", []],
    ["F4 shell clustered benign", "run([\"bash\", \"-c\", \"sh -ce \\\"echo tmux ls\\\"\"])", []],
    ["F5 quoted subshell", "run([\"bash\", \"-c\", \"echo \\\"(tmux ls)\\\"\"])", []],
    ["F5 escaped parentheses", "run([\"bash\", \"-c\", \"echo \\\\(tmux ls\\\\)\"])", []],
    ["R2 env -S semicolon", "run([\"sh\", \"-c\", \"env -S 'echo x; tmux ls'\"])", []],
    ["R2 env -S pipe", "run([\"sh\", \"-c\", \"env -S 'echo x | tmux ls'\"])", []],
    ["R2 env -S and", "run([\"sh\", \"-c\", \"env -S 'echo x && tmux ls'\"])", []],
    ["R2 env -S direct", "run([\"sh\", \"-c\", \"env -S 'tmux ls'\"])", ["tmux ls"]],
    ["R2 env -S shell", "run([\"sh\", \"-c\", \"env -S 'sh -c \\\"echo x; tmux ls\\\"'\"])", ["tmux ls"]],
    ["R2 env --split-string= semicolon", "run([\"sh\", \"-c\", \"env --split-string='echo x; tmux ls'\"])", []],
    ["R2 env --split-string= pipe", "run([\"sh\", \"-c\", \"env --split-string='echo x | tmux ls'\"])", []],
    ["R2 env --split-string= and", "run([\"sh\", \"-c\", \"env --split-string='echo x && tmux ls'\"])", []],
    ["R2 env --split-string= direct", "run([\"sh\", \"-c\", \"env --split-string='tmux ls'\"])", ["tmux ls"]],
    ["R2 env --split-string= shell", "run([\"sh\", \"-c\", \"env --split-string='sh -c \\\"echo x; tmux ls\\\"'\"])", ["tmux ls"]],
    ["R2 env -iS semicolon", "run([\"sh\", \"-c\", \"env -iS'echo x; tmux ls'\"])", []],
    ["R2 env -iS pipe", "run([\"sh\", \"-c\", \"env -iS'echo x | tmux ls'\"])", []],
    ["R2 env -iS and", "run([\"sh\", \"-c\", \"env -iS'echo x && tmux ls'\"])", []],
    ["R2 env -iS direct", "run([\"sh\", \"-c\", \"env -iS'tmux ls'\"])", ["tmux ls"]],
    ["R2 env -iS shell", "run([\"sh\", \"-c\", \"env -iS'sh -c \\\"echo x; tmux ls\\\"'\"])", ["tmux ls"]],
    ["R2 env keyword argv", "run([\"sh\", \"-c\", \"env -S 'if tmux ls'\"])", []],
    ["R2 env negation argv", "run([\"sh\", \"-c\", \"env -S '! tmux ls'\"])", []],
    ["R2 env substitution argv", "run([\"sh\", \"-c\", \"env -S 'echo $(tmux ls)'\"])", []],
    ["R2 env quoted executable", "run([\"sh\", \"-c\", \"env -S '\\\"tmux\\\" ls'\"])", ["tmux ls"]],
    ["R2 env shell script in trailing argv", "run([\"sh\", \"-c\", \"env -S 'sh -c' 'echo x; tmux ls'\"])", ["tmux ls"]],
    ["R2 env data in trailing argv", "run([\"sh\", \"-c\", \"env -S echo 'x; tmux ls'\"])", []],
    ["R2 env nested wrapper", "run([\"sh\", \"-c\", \"env -S 'sudo -nu root tmux ls'\"])", ["tmux ls"]],
  ])('%s', (_name, source, expected) => {
    expect(shellScriptCommands(source)).toEqual({ commands: expected, unresolved: [] })
  })

  test('collects a tmux or agent-director command from an inline -c script in any quote style', () => {
    expect(shellScriptCommands(`run(['bash', '-c', 'tmux ls', 'sessions'])`).commands).toEqual(['tmux ls'])
    expect(shellScriptCommands(`run(["bash", "-c", "tmux kill-server"])`).commands).toEqual(['tmux kill-server'])
    expect(shellScriptCommands('run([`bash`, `-c`, `agent-director list --label ${label}`])').commands).toEqual(['agent-director list --label ${label}'])
  })

  test('resolves a script held in a const: a string, or an array of lines joined, its spreads resolved too', () => {
    expect(shellScriptCommands(`const S = 'tmux ls -F x'\nconst a = ['bash', '-c', S, 'list']`).commands).toEqual(['tmux ls -F x'])
    const joined = `const TAIL = ['tail -c "$n" "$f"', 'tmux has-session -t "$s"']\nexport const S: string = [\n  'set -e',\n  ...TAIL,\n].join('\\n')\nrun(['bash', '-c', S])`
    expect(shellScriptCommands(joined).commands).toEqual(['tmux has-session -t "$s"'])
    expect(shellScriptCommands(`run(['bash', '-c', ['set -e', 'agent-director stop x'].join('\\n'), 'seed'])`).commands).toEqual(['agent-director stop x'])
  })

  test('collects a command after a separator or a shell keyword, and one named by an absolute path', () => {
    const script = `run(['bash', '-c', 'for i in $(seq 1 5); do if /usr/bin/tmux capture-pane -p; then exit 0; fi; done && x | tmux ls || exit 1'])`
    expect(shellScriptCommands(script).commands).toEqual(['/usr/bin/tmux capture-pane -p', 'tmux ls'])
  })

  test('collects nothing from a script that runs neither, nor from log text outside a -c script', () => {
    expect(shellScriptCommands(`run(['bash', '-c', 'printf "%s" "$1"; echo tmux', 'prompt'])\nconst why = 'tmux ls exit 1'`)).toEqual({ commands: [], unresolved: [] })
  })

  test('reports a script it cannot read (a call, an import, an array not joined) as unresolved', () => {
    const text = `run(['bash', '-c', helperScript(script)])\nrun(['bash', '-c', IMPORTED, 'x'])\nrun(['bash', '-c', ['tmux ls'], 'x'])`
    expect(shellScriptCommands(text)).toEqual({ commands: [], unresolved: ['helperScript(script)', 'IMPORTED', "['tmux ls']"] })
  })
})

/** Native execution is container-only. Audit its actual syntax nodes, not
 * comments or matching text elsewhere, and exercise this audit with mutations
 * of in-memory source copies below. ci-live-guided-setup.test.ts exercises
 * the shared proof checks and projections with injected I/O. */
function guidedInspectionProblems(source: string) {
  const text = stripComments(source), start = text.indexOf('private async verifyGuided()')
  if (start < 0) return ['Guided inspection']
  const body = text.slice(...balancedAfter(text, start, '{', '}')).replace(/\s+/g, ' ').trim()
  const expected = `const g = this.guided
    if (!g) {
      this.guidedFailures.login('container-verification')
      throw new Error(CODEX_LOGIN_RECOVERY)
    }
    try {
      const r = await this.host(['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', g.id], 30_000, this.repoRoot)
      if (r.timedOut || r.code !== 0 || r.stderr) throw new Error()
      assertGuidedContainer(r.stdout, g.id, g.mounts)
      g.login.postcheck()
      return g
    } catch (error) {
      this.guidedFailures.login(error instanceof GuidedContainerError ? error.site : 'container-verification')
      return g.login.fail()
    }`.replace(/\s+/g, ' ').trim()
  return body === expected ? [] : ['Guided inspection']
}

// Follow the cleanup arrow through cleaning ??= to the immediately invoked
// function. A guard outside that function can skip its entire body.
function guidedCleanupBody(run: ts.Block): ts.Block | undefined {
  const cleanup = run.statements.filter(ts.isVariableStatement).flatMap(s => s.declarationList.declarations)
    .find(d => ts.isIdentifier(d.name) && d.name.text === 'cleanup')?.initializer
  if (!cleanup || !ts.isArrowFunction(cleanup)) return
  const assignment = ts.isParenthesizedExpression(cleanup.body) ? cleanup.body.expression : cleanup.body
  if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionEqualsToken
    || !ts.isIdentifier(assignment.left) || assignment.left.text !== 'cleaning') return
  const call = assignment.right
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length || !ts.isParenthesizedExpression(call.expression)) return
  const work = call.expression.expression
  if (ts.isArrowFunction(work) && work.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)
    && !work.parameters.length && ts.isBlock(work.body)) return work.body
}

function guidedCleanupProblems(main: string): string[] {
  const sf = ts.createSourceFile('main.ts', main, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const body = sf.statements.find((n): n is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(n) && n.name?.text === 'runFull')?.body
  if (!body) return ['missing runFull']
  const text = (node: ts.Node) => node.getText(sf).replace(/\s+/g, ' ')
  const run = text(body)
  const cleanup = guidedCleanupBody(body)
  const active = objectProperties(run.slice(run.indexOf('signals.setActive({')))
  const problems: string[] = []
  if (!cleanup) problems.push('conditional cleanup')
  else {
    // Pin the direct statements from entry through removal, including the
    // start of the try block, so an early return cannot bypass either call.
    const [stop, halt, attempt] = cleanup.statements
    const steps = attempt && ts.isTryStatement(attempt) ? attempt.tryBlock.statements.slice(0, 4).map(text) : []
    if (!stop || text(stop) !== 'const watchdogStopped = watchdog.stop()'
      || !halt || text(halt) !== 'state.promptGuard?.halt()'
      || steps[0] !== 'const chromeClosed = cause?.memory === true ? closeChrome() : Promise.resolve()'
      || steps[1] !== 'await collectLogs(cause?.memory === true)'
      || steps[2] !== 'ended.container = await container.stopAndRemove(env.options.keepContainer, cause?.memory === true)'
      || steps[3] !== 'await admission?.catch(() => undefined)') problems.push('conditional removal')
  }
  const end = run.slice(run.lastIndexOf('await watchdog.sample()'))
  if (!end.startsWith('await watchdog.sample() await watchdog.stop() if (withGuided) { try { await cleanup() } catch { '
    + "record(runnerRow('codex-cleanup', 'Codex retirement and closing scan', CODEX_LOGIN_RECOVERY, Date.now())) "
    + '} } if (pairBinding && pairService && state.results.every(r => r.status === \'PASS\')) { '
    + 'try { writePairFinal(pairBinding, pairService, state.results, env.resultsDir) } catch { '
    + "record(runnerRow('release-pair-final', 'R116 complete evidence', 'PAIR_FINAL_EVIDENCE', Date.now())) } } return finish(env, ws, state)")) problems.push('missing cleanup failure')
  if (active.get('finishInterrupted') !== '(cause) => { if (state.finished) return '
    + 'state.results.unshift(runnerRow(cause.rowId, cause.rowTitle, cause.reason, Date.now())) '
    + 'if (codex && !guidedScanComplete) state.runNotes.push(CODEX_LOGIN_RECOVERY) '
    + 'state.runNotes.push(stopNote(cause, ended, container.name)) finish(env, ws, state, true) }')
    problems.push('missing interrupted recovery')
  return problems
}

function guidedNativeDiagnosticProblems(source: string): string[] {
  const sf = ts.createSourceFile('guided-native.ts', stripComments(source), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const problems: string[] = []
  const compact = (s: string) => s.replace(/\s+/g, ' ').trim()
  const text = (node: ts.Node | undefined) => node ? compact(node.getText(sf)) : ''
  function descendants(root: ts.Node | undefined): ts.Node[] {
    const out: ts.Node[] = []
    const visit = (node: ts.Node) => { out.push(node); ts.forEachChild(node, visit) }
    if (root) visit(root)
    return out
  }
  const scenario = sf.statements.find((n): n is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(n) && n.name?.text === 'createScenario')?.body
  const body = (name: string, parent: ts.Block | ts.SourceFile | undefined = scenario) =>
    (['createGuidedNative', 'save', 'checkpoint', 'scan'].includes(name) ? sf : parent)?.statements.find(
      (n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === name)?.body
  const exact = (label: string, node: ts.Node | undefined, expected: string) => {
    if (text(node) !== compact(expected)) problems.push(label)
  }
  const event = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      if (text(node.expression) === 'checkpoint' && node.arguments[1] && ts.isStringLiteral(node.arguments[1])) return `checkpoint:${node.arguments[1].text}`
      if (text(node.expression) === 'command' && node.arguments[1] && ts.isArrayLiteralExpression(node.arguments[1])) {
        return 'command:' + node.arguments[1].elements.slice(0, 2).map(n => ts.isStringLiteral(n) ? n.text : text(n)).join(' ')
      }
      if (text(node.expression) === 'spawnGuidedWizard') return 'spawnGuidedWizard'
      if (text(node.expression) === 'submitWizard' && node.arguments[3] && ts.isStringLiteral(node.arguments[3])) return 'submitWizard:summary'
    }
    return text(node)
  }
  function sequence(label: string, root: ts.Node | undefined, wanted: string[]) {
    const nodes = descendants(root)
    let at = -1
    for (const expected of wanted) {
      const next = nodes.findIndex((node, i) => i > at && event(node) === compact(expected))
      if (next < 0) { problems.push(label); return }
      at = next
    }
  }
  const main = body('createGuidedNative')
  const operation = body('run', main)?.statements.find(ts.isTryStatement)
  exact('refreshed-secret export gate', body('exported', main), `{
    const secrets = await login.refresh()
    const text = JSON.stringify(value)
    if (rawViolations(text, secrets)) { uncertified = true; throw safeFailure() }
    return new Response(text, { status })
  }`)
  exact('native failure envelope', operation?.catchClause?.block, `{
    failed = true
    try {
      await scenario.cleanup()
      if (!uncertified && !scenario.unsafe && phase !== 'cleanup') {
        const evidence = guidedDiagnosticExport(scenario.state, await login.refresh())
        return await exported({ error_code: error instanceof Error && error.message === SKILL_UNAVAILABLE
          ? 'skill_unavailable' : 'operation_failed', ...evidence }, 422)
      }
    } catch { }
    uncertified = true
    return withhold()
  }`)
  exact('successful response', operation?.tryBlock, `{
    login.collectSecrets(input.secrets)
    if (phase === 'prepare') await login.refresh()
    const result = phase === 'diagnostics' ? {} : await scenario.run(phase as GuidedPhase, input)
    if (uncertified || scenario.unsafe) return withhold()
    if (phase === 'cleanup') return await exported(result, 200)
    const evidence = guidedDiagnosticExport(scenario.state, await login.refresh())
    return await exported({ ...result, ...evidence }, 200)
  }`)
  exact('seal after all consumers', body('seal', main), `{
    for (const scenario of scenarios.values()) {
      try { await scenario.cleanup() } catch { uncertified = true }
    }
    if (login.active || login.failed || uncertified) return withhold()
    await requestCodexLogin(GUIDED_NATIVE_ROOT, 'seal', GUIDED_NATIVE_ROOT)
    return new Response('{"sealed":true}')
  }`)
  const entry = sf.statements.find((n): n is ts.IfStatement => ts.isIfStatement(n) && text(n.expression) === 'import.meta.main')
  const entryTry = entry && ts.isBlock(entry.thenStatement) ? entry.thenStatement.statements.find(ts.isTryStatement) : undefined
  exact('executable failure response', entryTry?.catchClause?.block, '{ process.exitCode = 1 }')
  sequence('executable dispatch', entryTry?.tryBlock, [
    "const phase = process.argv[2] ?? ''", "phase === 'serve'", 'const driver = createGuidedNative()',
    'serveGuidedSession(driver.run, driver.stop)', "if (![...GUIDED_PHASES, 'diagnostics', 'seal'].includes(phase)) throw safeFailure()",
    'const result = await callGuidedSession(phase, await Bun.stdin.text())', 'console.log(result.text)', 'process.exitCode = guidedClientExitCode(result)',
  ])
  const control = body('control')?.statements.find(ts.isReturnStatement)?.expression
  const controlOptions = control && ts.isCallExpression(control) && text(control.expression) === 'guidedAgent' ? control.arguments[0] : undefined
  const observer = controlOptions && ts.isObjectLiteralExpression(controlOptions)
    ? controlOptions.properties.find((n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && text(n.name) === 'observe')?.initializer : undefined
  exact('AD observation persistence', observer, `row => {
    if (!state) return
    if (row.instance_id === s.name) state.wizard = row
    else if (row.instance_id === \`cscb_\${s.name}\`) state.bot = row
    else return
    save(state)
  }`)
  exact('checkpoint persistence', body('checkpoint'), '{ state.step = step save(state) }')
  exact('saved state image', body('save'), '{ state.updatedAt = new Date().toISOString() }')
  exact('observed waiting', body('waiting'), '{ return control(s, state).waiting(id, deadline) }')
  exact('observed retirement', body('stopWriter'), `{
    const bot = role === 'bot', c = bot ? botLogin : wizardLogin
    if (attempted !== role && (unsafe || login.active !== c)) return
    const row = bot ? botLaunch?.row : state.wizard
    if (attempted === role && (row?.instance_id !== c.instance || row.agent !== (bot ? 'codex' : spec.agent))) {
      attempted = undefined
      unsafe = true
      if (login.active === c) await login.finish(c, false)
      throw safeFailure()
    }
    const result = await retireGuidedWriter({
      started: attempted === role,
      stopServer: bot ? () => command(spec, ['claude-slack-channel-bots', 'stop', '--stop-bots'], undefined, 120_000) : undefined,
      retire: () => control(spec).retire(row!.instance_id),
      finish: login.active === c ? stopped => login.finish(c, stopped) : undefined,
    })
    attempted = undefined
    if (!result.ok) { unsafe = true; throw safeFailure() }
  }`)
  exact('private folder preparation', body('prepareFolder'), `{
    mkdirSync(home, { mode: 0o700 })
    mkdirSync(join(dirname(spec.home), \`guard-\${tag}\`), { mode: 0o700 })
    if (tag === 'bot') login.prepare(botLogin)
    else if (spec.agent === 'codex') login.prepare(wizardLogin)
    else {
      try { wizardLogin.guard.check('prepare') }
      catch (error) { login.recordFailure('scratch-guard'); throw error }
    }
  }`)
  exact('cleanup dispatch checkpoint', body('cleanup'), `{
    await stopWriter('bot')
    await stopWriter('wizard')
    return checkedScan(login.collectSecrets())
  }`)
  sequence('private scan coverage', body('checkedScan'), [
    'if (unsafe || login.failed || login.active || attempted || baseline() !== state.baseline) throw safeFailure()',
    "botLogin.guard.check('cleanup')", "wizardLogin.guard.check('cleanup')", 'const scans = scan(spec, secrets)',
    'for (const output of commands) { scans.sources++ scans.violations += rawViolations(output, secrets) }',
    'if (scans.violations) throw safeFailure()', 'return scans', 'unsafe = true', 'throw safeFailure()',
  ])
  exact('scan exclusions', body('scan'), `{
    const root = dirname(s.home)
    return scanGuidedFiles(root, new Set([
      join(s.home, '.bun'), join(s.home, '.agents/skills'), join(s.home, '.claude/skills'),
      join(s.home, '.claude.json'), s.credentials,
      join(root, 'tmux'),
    ]), secrets)
  }`)
  // The library tests inject these operations. The contained driver must
  // supply real image reads, the launch PATH and the checked command result.
  for (const [name, module] of [
    ['guidedCodexChecks', '../../ci-live/lib/guided-setup.ts'], ['validGuidedCodex', '../../ci-live/lib/guided-setup.ts'],
    ['privateText', '../../ci-live/lib/guided-files.ts'], ['validGuidedAuth', '../../ci-live/lib/guided-setup.ts'],
    ['createGuidedLogin', '../../ci-live/lib/guided-login.ts'], ['retireGuidedWriter', '../../ci-live/lib/guided-login.ts'], ['requestCodexLogin', '../../ci-live/lib/codex-login-bridge.ts'],
    ['guidedDiagnosticExport', '../../ci-live/lib/guided-diagnostics.ts'], ['serveGuidedSession', '../../ci-live/lib/guided-session.ts'],
    ['callGuidedSession', '../../ci-live/lib/guided-session.ts'],
  ]) {
    const bound = sf.statements.some(n => {
      if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier) || n.moduleSpecifier.text !== module) return false
      const bindings = n.importClause?.namedBindings
      return bindings && ts.isNamedImports(bindings) && bindings.elements.some(item => text(item) === name)
    })
    if (!bound) problems.push('Codex library binding')
  }
  const adapters = scenario?.statements.find(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d =>
    d.initializer && ts.isCallExpression(d.initializer) && text(d.initializer.expression) === 'guidedCodexChecks'))
  exact('Codex native adapters', adapters, `const { checkVerifier, checkSelector, verifyGuidedInstall, codexLaunches } = guidedCodexChecks({
    readVerifier: path => readFileSync(path),
    which: (s, name) => Bun.which(name, { PATH: nativeEnvironment(s).PATH, cwd: s.home }),
    realpath: realpathSync,
    privateText,
    mode: path => lstatSync(path).mode,
    command,
  })`)
  sequence('Codex command result', body('command')?.parent, [
    'allowedCodes = [0]',
    'const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])',
    'commands.push(out, err)', 'if (!allowedCodes.includes(code)) throw safeFailure()', 'return out',
  ])
  // Require consecutive statements in the actual block. A check nested in
  // an unused function or disabled branch must not qualify a launch.
  function direct(label: string, block: ts.Statement | undefined, wanted: string[]) {
    const statements = block && ts.isBlock(block) ? block.statements.map(text) : []
    if (!statements.some((_, start) => wanted.every((line, i) => statements[start + i] === line))) problems.push(label)
  }
  direct('wizard selector', body('wizard'), [
    "checkpoint(state, 'wizard-spawn')", 'checkSelector(s)',
    "if (s.agent === 'codex') { await login.activate(wizardLogin) await login.beforeSpawn(wizardLogin) }",
    'checkOpen()', "attempted = 'wizard'", 'state.wizard = await spawnGuidedWizard({ ad: args => ad(s, args) }, s)',
    'save(state)', "if (s.agent === 'codex') await login.launched(wizardLogin, state.wizard.instance_id)",
  ])
  direct('Bot selector', body('wizard'), [
    "if (s.agent === 'codex') await login.idle(wizardLogin)", "await stopWriter('wizard')", 'checkedScan(login.collectSecrets())',
    "if (inspect(s, state, login.collectSecrets()).violations) { unsafe = true; checkpoint(state, 'token-boundary'); throw safeFailure() }",
    "checkOpen()", "checkpoint(state, 'server-start')", 'checkSelector(s)', 'await login.activate(botLogin)',
    'await login.beforeSpawn(botLogin)', 'checkOpen()', "attempted = 'bot'",
    'botLaunch = { spec: s, requestedAt: Date.now() }',
    "await command(s, ['claude-slack-channel-bots', 'start'], undefined, 180_000)",
  ])
  direct('saved Codex launches', body('wizard'), [
    'await login.launched(botLogin, bot.instance_id)', 'await login.idle(botLogin)',
    'state.codex = codexLaunches(s, state, await login.refresh())',
    "if (!validGuidedAuth(s, state.auth, 'wizard')) throw safeFailure()", 'save(state)', 'return state',
  ])
  const finish = body('finish')
  direct('fresh Codex launches', finish, [
    "await stopWriter('bot')", 'const secrets = login.collectSecrets()', 'if (!validGuidedAuth(s, state.auth)) throw safeFailure()',
    'if (!validGuidedCodex(s, state.codex)) throw safeFailure()', 'const codex = codexLaunches(s, state, secrets)',
  ])
  const result = finish?.statements.find(ts.isReturnStatement)?.expression
  if (!result || !ts.isObjectLiteralExpression(result) || result.properties.some(ts.isSpreadAssignment)
    || !result.properties.some(p => text(p) === 'auth: state.auth')
    || !result.properties.some(p => ts.isShorthandPropertyAssignment(p) && p.name.text === 'codex')) problems.push('fresh Codex response')
  exact('observed submission deadline', body('submitWizard'), `{
    try { return await control(s, state).submit(id, text, deadline) }
    catch (error) {
      if (error instanceof GuidedWaitingDeadline) checkpoint(state, 'wizard-deadline')
      throw error
    }
  }`)
  sequence('prepare checkpoints', body('prepare'), [
    'checkpoint:prepare', "prepareFolder(wizardHome, 'wizard')", "prepareFolder(s.folder, 'bot')", 'checkpoint:prepare-install', 'command:bun install',
    'checkpoint:prepare-trust', 'command:bun pm', 'checkpoint:skill', 'installedSkill(s)', 'checkpoint:prepare',
  ])
  sequence('wizard checkpoints and facts', body('wizard'), [
    'checkpoint:wizard-spawn', 'spawnGuidedWizard', 'save(state)',
    'state.turn = turn + 1', 'checkpoint:wizard-turn', 'submitWizard(s, state, id, text, deadline)', 'state.wizard = after', 'save(state)',
    'inspect(s, state, await login.refresh())', "for (const key of ['skillUsed', 'credentialHandoff', 'loginHandoff', 'recommendedPolicy'] as const) state.readiness[key] = facts[key]",
    "if (facts.violations) { unsafe = true; checkpoint(state, 'token-boundary'); throw safeFailure() }",
    'state.readiness.generatedSetupReady = !!generated && generatedSetupReady(generated)', 'save(state)', 'checkpoint:not-ready',
    "if (!skillUsed) { checkpoint(state, 'skill'); throw new Error(SKILL_UNAVAILABLE) }",
    "if (!state.wizardReady) { checkpoint(state, 'turn-limit'); throw safeFailure() }",
    'checkpoint:credentials-terminal', 'command:python3 -c', 'checkpoint:credentials-file', 'lstatSync(s.credentials)',
    'checkpoint:wizard-summary', 'submitWizard:summary', 'save(state)', 'checkpoint:server-start', 'command:claude-slack-channel-bots start',
    'checkpoint:bot-waiting', 'waiting(s, `cscb_${s.name}`, Date.now() + 180_000, state)', 'checkpoint:bot-agent',
    "if (bot.agent !== 'codex') throw safeFailure()", 'state.bot = bot', 'save(state)',
  ])
  sequence('saved state recovery', body('run', main), [
    "if (phase === 'seal') return seal()",
    'const expected = guidedSpec(s.run, s.agent, s.nonce, s.model, s.channels, s.botUser, s.botId)',
    'if (JSON.stringify(expected) !== JSON.stringify(s) || !under(GUIDED_NATIVE_ROOT, dirname(s.home))) throw safeFailure()',
    'if (scenarios.has(s.home) || [...scenarios.values()].some(other => !other.finished || other.state.spec.agent === s.agent)) throw safeFailure()',
    'scenarios.set(s.home, createScenario(s, login, checkOpen))', 'const scenario = scenarios.get(s.home)',
    'if (!scenario || JSON.stringify(scenario.state.spec) !== JSON.stringify(s)) throw safeFailure()',
    "const result = phase === 'diagnostics' ? {} : await scenario.run(phase as GuidedPhase, input)",
  ])
  sequence('state initialization', scenario, ["phase: 'prepare'", "step: 'prepare'", 'turn: 0', 'turnLimit: GUIDED_TURN_LIMIT'])
  const dispatch = body('run', scenario)
  direct('cleanup dispatch checkpoint', dispatch, ["if (phase === 'cleanup') return cleanup()", 'checkOpen()', 'state.phase = phase'])
  const branch = (condition: string) => dispatch?.statements.find((n): n is ts.IfStatement =>
    ts.isIfStatement(n) && text(n.expression) === condition)?.thenStatement
  direct('prepare Codex verification', branch("phase === 'prepare' && !prepared"), [
    'await prepare(spec, state)', 'checkOpen()', 'await verifyGuidedInstall(spec, input.verifierSha256)', 'prepared = true',
    "if (!validGuidedAuth(spec, state.auth, 'prepare')) throw safeFailure()", 'return { prepared: true, auth: state.auth }',
  ])
  direct('wizard Codex verification', branch("phase === 'wizard' && prepared && !ready"), [
    "checkpoint(state, 'wizard-spawn')", 'checkVerifier(input.verifierSha256)',
    'const next = await wizard(spec, state, login.collectSecrets())', 'ready = true',
    "return { instance: next.bot!.instance_id, session: next.bot!.session_id ?? '', codex: next.codex, auth: next.auth }",
  ])
  direct('finish dispatch checkpoint', branch("phase === 'finish' && ready && !finished"), [
    "checkpoint(state, 'finish')", 'const result = await finish(spec, state, input.replies ?? [])', 'finished = true',
    'if (result.scans.violations) { unsafe = true; throw safeFailure() }', 'return result',
  ])
  return problems
}

describe('runner wiring (source audit of ci-live/)', () => {
  const nativeSource = () => readFileSync(join(CI_LIVE, '../docker/live/guided-native.ts'), 'utf8')
  test('F9 Guided inspection uses only the bounded wrapper and poisons the login on every failed check', () => {
    expect(guidedInspectionProblems(code(join('runtime', 'container-run.ts')))).toEqual([])
  })
  test.each([
    ['wrapper', "'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', g.id", "'other.ts', 'docker', 'container', 'inspect', g.id"],
    ['immutable ID', "'inspect', g.id", "'inspect', this.name"],
    ['timeout bound', 'g.id], 30_000, this.repoRoot', 'g.id], 0, this.repoRoot'],
    ['repository cwd', 'g.id], 30_000, this.repoRoot', 'g.id], 30_000'],
    ['timeout gate', 'r.timedOut || r.code !== 0 || r.stderr', 'r.code !== 0 || r.stderr'],
    ['exit gate', 'r.timedOut || r.code !== 0 || r.stderr', 'r.timedOut || r.stderr'],
    ['stderr gate', 'r.timedOut || r.code !== 0 || r.stderr', 'r.timedOut || r.code !== 0'],
    ['validator', 'assertGuidedContainer(r.stdout, g.id, g.mounts)', 'void r.stdout'],
    ['postcheck', 'g.login.postcheck()', 'void g.login'],
    ['poison latch', 'return g.login.fail()', 'return g'],
  ])('F9 inspection audit rejects missing %s', (_name, from, to) => {
    expect(guidedInspectionProblems(planted(code(join('runtime', 'container-run.ts')), from!, to!))).toEqual(['Guided inspection'])
  })
  test('F8 source admission, binary selection, package and staging checks precede Docker and input reads', () => {
    const main = code('main.ts'), runtime = code(join('runtime', 'container-run.ts'))
    expectInOrder(main.slice(main.indexOf('async function runFull(')), [
      "const loginHome = process.env.CODEX_HOME || join(homedir(), '.codex')",
      'assertLiveBuildInputs(loginHome, [REPO_ROOT])',
      'new ContainerRun(bunSpawn, env.log, env.runId, REPO_ROOT, env.options.agentDirectorBinary, loginHome)',
      'container.agentDirectorBinary()', 'await container.assertDocker()',
    ])
    expectInOrder(runtime.slice(runtime.indexOf('async pack()')), [
      'assertLiveBuildInputs(this.loginHome, [this.repoRoot])', 'const dir = mkdtempSync(', "this.host(['npm', 'pack'",
    ])
    expectInOrder(runtime.slice(runtime.indexOf('agentDirectorBinary():')), [
      'selectAgentDirectorBinary(', 'assertLiveBuildInputs(this.loginHome, [this.givenAgentDirectorBinary ?? selected.path, selected.path])',
      'return { path: selected.path, source: selected.source }',
    ])
  })
  test('native diagnostics and Codex proofs connect contained operations to the executable response', () => {
    expect(guidedNativeDiagnosticProblems(nativeSource())).toEqual([])
  })
  test.each([
    ['Codex library binding', 'guidedCodexChecks, guidedCodexSelector', 'stub as guidedCodexChecks, guidedCodexSelector', 'Codex library binding'],
    ['image verifier bytes', 'readVerifier: path => readFileSync(path)', "readVerifier: () => ''", 'Codex native adapters'],
    ['launch PATH', 'PATH: nativeEnvironment(s).PATH', 'PATH: process.env.PATH', 'Codex native adapters'],
    ['resolved executable', 'realpath: realpathSync', 'realpath: path => path', 'Codex native adapters'],
    ['private proof reads', 'privateText,\n    mode:', "privateText: () => '',\n    mode:", 'Codex native adapters'],
    ['selector permissions', 'mode: path => lstatSync(path).mode', 'mode: () => 0o700', 'Codex native adapters'],
    ['verifier command', '    command,\n  })', "    command: async () => '',\n  })", 'Codex native adapters'],
    ['command exit default', 'allowedCodes = [0]', 'allowedCodes = [0, 1]', 'Codex command result'],
    ['command exit check', 'if (!allowedCodes.includes(code)) throw safeFailure()', '', 'Codex command result'],
    ['awaited preparation', 'await verifyGuidedInstall(', 'void verifyGuidedInstall(', 'prepare Codex verification'],
    ['transmitted digest', 'verifyGuidedInstall(spec, input.verifierSha256)', 'verifyGuidedInstall(spec, undefined)', 'prepare Codex verification'],
    ['wizard verifier recheck', 'checkVerifier(input.verifierSha256)', '', 'wizard Codex verification'],
    ['wizard selection', 'checkSelector(s)\n    if (s.agent', 'if (s.agent', 'wizard selector'],
    ['Bot selection', 'checkSelector(s)\n    await login.activate(botLogin)', 'if (false) checkSelector(s)\n    await login.activate(botLogin)', 'Bot selector'],
    ['wizard proof producer', 'codexLaunches(s, state, await login.refresh())', 'state.codex', 'saved Codex launches'],
    ['wizard proof persistence', 'save(state)\n    return state', 'return state', 'saved Codex launches'],
    ['wizard proof response', 'codex: next.codex', 'codex: []', 'wizard Codex verification'],
    ['saved proof validation', 'if (!validGuidedCodex(s, state.codex)) throw safeFailure()', '', 'fresh Codex launches'],
    ['fresh proof reads', 'const codex = codexLaunches(s, state, secrets)', 'const codex = state.codex', 'fresh Codex launches'],
    ['fresh proof response', 'nonce: s.nonce, codex,', 'nonce: s.nonce, codex: state.codex,', 'fresh Codex response'],
    ['finish response', 'await finish(spec, state, input.replies ?? [])', 'state', 'finish dispatch checkpoint'],
    ['executable evidence forwarding', 'console.log(result.text)', '', 'executable dispatch'],
    ['executable error code forwarding', 'process.exitCode = guidedClientExitCode(result)', 'process.exitCode = 1', 'executable dispatch'],
    ['failure envelope evidence', "'operation_failed', ...evidence", "'operation_failed'", 'native failure envelope'],
    ['failure envelope skill code', "? 'skill_unavailable' : 'operation_failed'", "? 'operation_failed' : 'operation_failed'", 'native failure envelope'],
    ['failure before cleanup', 'await scenario.cleanup()\n        if (!uncertified', 'if (!uncertified', 'native failure envelope'],
    ['suppressed executable error', 'catch { process.exitCode = 1 }', 'catch { console.log(error) }', 'executable failure response'],
    ['Bot launch binding', 'botLaunch = { spec: s, requestedAt: Date.now() }', '', 'Bot selector'],
    ['stale diagnostic row', 'bot ? botLaunch?.row : state.wizard', 'state[role]', 'observed retirement'],
    ['writer stop authority', 'retire(row!.instance_id)', 'retire(c.instance)', 'observed retirement'],
    ['returned row guard', "row?.instance_id !== c.instance || row.agent !== (bot ? 'codex' : spec.agent)", 'false', 'observed retirement'],
    ['unconfirmed launch latch', 'attempted = undefined\n      unsafe = true', 'attempted = undefined', 'observed retirement'],
    ['negative finish', 'if (login.active === c) await login.finish(c, false)', '', 'observed retirement'],
    ['unknown exit', 'stopped => login.finish(c, stopped)', 'stopped => login.finish(c, true)', 'observed retirement'],
    ['wizard handoff', "await stopWriter('wizard')", '', 'Bot selector'],
    ['Bot activation', 'await login.activate(botLogin)', '', 'Bot selector'],
    ['inactive home', 'login.prepare(botLogin)', 'login.activate(botLogin)', 'private folder preparation'],
    ['Bot completion', "await stopWriter('bot')", '', 'fresh Codex launches'],
    ['fresh auth response', 'codex, auth: state.auth', 'codex, auth: []', 'fresh Codex response'],
    ['raw command streams', 'commands.push(out, err)', 'commands.push(out)', 'Codex command result'],
    ['raw checkpoint files', "join(root, 'tmux'),\n  ]", "join(root, 'tmux'), spec.folder,\n  ]", 'scan exclusions'],
    ['raw command scan', 'rawViolations(output, secrets)', '0', 'private scan coverage'],
    ['final credential observation', 'const secrets = await login.refresh()', 'const secrets = []', 'refreshed-secret export gate'],
    ['driver seal', "await requestCodexLogin(GUIDED_NATIVE_ROOT, 'seal', GUIDED_NATIVE_ROOT)", '', 'seal after all consumers'],
    ['checkpoint timestamp', 'state.step = step\n  save(state)', 'state.step = step', 'checkpoint persistence'],
    ['checkpoint recorded step', 'state.step = step\n  save(state)', 'save(state)', 'checkpoint persistence'],
    ['current state stays private', 'state.updatedAt = new Date().toISOString()', 'writeFileSync(path, JSON.stringify(state))', 'saved state image'],
    ['AD observer persistence', 'else return\n      save(state)', 'else return', 'AD observation persistence'],
    ['AD observer row assignment', 'state.wizard = row', 'state.wizard = undefined', 'AD observation persistence'],
    ['AD observer supplied to controller', 'return guidedAgent({', 'return unobservedAgent({', 'AD observation persistence'],
    ['submission observer connection', 'control(s, state).submit(id, text, deadline)', 'control(s).submit(id, text, deadline)', 'observed submission deadline'],
    ['refreshed-secret read', 'guidedDiagnosticExport(scenario.state, await login.refresh())', 'guidedDiagnosticExport(scenario.state, input.secrets)', 'successful response'],
    ['unreadable-secret refusal', 'if (uncertified || scenario.unsafe) return withhold()', '', 'successful response'],
    ['turn checkpoint order', "state.turn = turn + 1\n      checkpoint(state, 'wizard-turn')", "checkpoint(state, 'wizard-turn')\n      state.turn = turn + 1", 'wizard checkpoints and facts'],
    ['readiness persistence', 'state.readiness.generatedSetupReady = !!generated && generatedSetupReady(generated)\n      save(state)',
      'state.readiness.generatedSetupReady = !!generated && generatedSetupReady(generated)', 'wizard checkpoints and facts'],
    ['readiness fact population', "['skillUsed', 'credentialHandoff', 'loginHandoff', 'recommendedPolicy'] as const", "['skillUsed', 'credentialHandoff', 'recommendedPolicy'] as const", 'wizard checkpoints and facts'],
    ['saved state recovery', "phase === 'diagnostics' ? {}", "phase === 'diagnostics' ? state", 'saved state recovery'],
  ])('native diagnostics audit rejects removed or broken %s', (_name, from, to, finding) => {
    expect(guidedNativeDiagnosticProblems(planted(nativeSource(), from!, to!))).toContain(finding!)
  })
  test.each([
    ['prepare', 'prepare checkpoints'], ['prepare-install', 'prepare checkpoints'], ['prepare-trust', 'prepare checkpoints'], ['skill', 'prepare checkpoints'],
    ['wizard-spawn', 'wizard checkpoints and facts'], ['wizard-turn', 'wizard checkpoints and facts'], ['wizard-deadline', 'observed submission deadline'],
    ['token-boundary', 'wizard checkpoints and facts'], ['not-ready', 'wizard checkpoints and facts'], ['turn-limit', 'wizard checkpoints and facts'],
    ['credentials-terminal', 'wizard checkpoints and facts'], ['credentials-file', 'wizard checkpoints and facts'], ['wizard-summary', 'wizard checkpoints and facts'],
    ['server-start', 'wizard checkpoints and facts'], ['bot-waiting', 'wizard checkpoints and facts'], ['bot-agent', 'wizard checkpoints and facts'],
    ['finish', 'finish dispatch checkpoint'],
  ])('native diagnostics audit rejects a %s checkpoint replaced by comment or string text', (step, finding) => {
    const call = `checkpoint(state, '${step}')`
    for (const replacement of [`/* ${call} */`, JSON.stringify(call)]) {
      expect(guidedNativeDiagnosticProblems(planted(nativeSource(), call, replacement))).toContain(finding!)
    }
  })
  test('cleanup dispatch does not overwrite the failed phase and must stop both writers', () => {
    for (const from of ["if (phase === 'cleanup') return cleanup()", "await stopWriter('bot')\n    await stopWriter('wizard')"]) {
      expect(guidedNativeDiagnosticProblems(planted(nativeSource(), from, JSON.stringify(from)))).toContain('cleanup dispatch checkpoint')
    }
  })
  test.each([
    ['conditional cleanup', 'const cleanup = (cause?: StopCause): Promise<void> =>', '$& codex && !guidedScanComplete ? Promise.resolve() :'],
    ['conditional removal', 'ended.container = await container.stopAndRemove(', 'if (!codex || guidedScanComplete) $&'],
    ['missing cleanup failure', "record(runnerRow('codex-cleanup', 'Codex retirement and closing scan', CODEX_LOGIN_RECOVERY, Date.now()))", ''],
    ['missing interrupted recovery', 'if (codex && !guidedScanComplete) state.runNotes.push(CODEX_LOGIN_RECOVERY)', ''],
  ] as const)('Guided host cleanup audit rejects %s', (problem, from, to) => {
    const pattern = new RegExp(escapeRegExp(from).replaceAll(' ', '\\s+'))
    expect(guidedCleanupProblems(planted(code('main.ts'), pattern, to))).toEqual([problem])
  })
  test('Guided Setup stages only contained helpers; admission precedes launch and cleanup precedes lease release', () => {
    const main = code('main.ts'), driver = stripComments(readFileSync(join(CI_LIVE, '../docker/live/guided-native.ts'), 'utf8'))
    expectInOrder(main.slice(main.indexOf('async function runFull(')), [
      'needsGuidedSetup(dry, env.options.only)', 'if (withGuided && env.options.keepContainer)',
      'const guidedSource = withGuided ? readGuidedSources(REPO_ROOT, loginHome) : undefined',
      'if (withGuided) {', 'admission = acquireCodexLogin(', 'await admission\n', 'started = await container.start(',
    ])
    expect(main.slice(main.indexOf('guided = codex && !pairBinding ? createGuidedService('))).toContain('source: guidedSource!')
    expectInOrder(code('lib/docker.ts'), [
      'function driverPath(', "if (file === 'install-real-codex.sh') return join('docker', file)",
      "file === 'guided-native.ts' || file === 'release-pair-native.ts' ? 'docker/live' : 'ci-live/lib'", 'export function readGuidedSources(',
      'assertLiveSources(repo, loginHome)', 'privateBytes(repo, join(repo, driverPath(file)))',
    ])
    expect(guidedCleanupProblems(main)).toEqual([])
    expectInOrder(main.slice(main.indexOf('const cleanup = (cause?: StopCause)')), [
      'await collectLogs(cause?.memory === true)', 'ended.container = await container.stopAndRemove(',
      'await admission?.catch(', 'await codex.finish({', 'await container.assertCodexRetired()',
      'scan: async () => {', 'if (!guidedScanComplete) return false', 'const clean = () => scanOutputs([env.resultsDir],',
      "[{ source: 'docker logs', text: guidedDockerLog }], env.redactor.knownSecrets()).total === 0",
      'if (!clean()) return false', 'copies.publish()', 'state.containerLog = guidedDockerLog',
      'copies.withhold()', 'guidedScanComplete = false', "state.containerLog = ''", 'if (codexFailure) throw codexFailure',
    ])
    expect(main).toMatch(/if \(!clean\(\)\) return false\s+copies\.publish\(\)\s+if \(!clean\(\)\) return false/)
    expectInOrder(main.slice(main.indexOf('const retainSecrets = (values: readonly string[])')), ['const retainSecrets = (values: readonly string[])', 'env.redactor.addSecret(value)',
      'admission = acquireCodexLogin(', 'retainSecrets,', 'new LiveCodexLease(login, retainSecrets)',
      'connect: (cancelled, allowActivation) => container.connectGuided(cancelled, allowActivation)', 'refresh: () => codex!.refreshScanInputs(),\n            secretValues:',
      'if (guided && !(await guided.close())) throw new Error(CODEX_LOGIN_RECOVERY)', 'await container.restart()'])
    expect(driver).not.toMatch(/read-pane|capture-pane|allow_pending|busy_send|kill-session/)
    expect((driver.match(/\bBun\.spawn\(/g) ?? []).length).toBe(1)
    expect(driver).toContain('Bun.spawn(argv, { env: nativeEnvironment(s), cwd: s.home,')
    expect(driver).toContain("if (!existsSync('/etc/cscb-ci-image') || !process.env.CSCB_LIVE_TEST_HOST || !process.getuid?.())")
    expect(driver).toContain('state.wizard = await spawnGuidedWizard({ ad: args => ad(s, args) }, s)')
    expect(driver).not.toContain("['spawn'")
    expect(driver).toContain("control(s, state).submit(id, text, deadline)")
    expect(driver).toContain('const skill = installedSkill(s)')
    expect(driver).toContain('generated, instructionsReview, replies, scans, restored: baseline() === state.baseline')
    expect(driver).toContain("readFileSync(join(pkg, 'skills/EXAMPLE_CLAUDE.md'), 'utf8')")
    expect((driver.match(/s, installedTemplate\(s\)\)/g) ?? []).length).toBe(2)
    expect(driver).toContain('generated && generatedSetupReady(generated) && facts.skillUsed')
    expect(driver).not.toContain('Object.values(generated)')
    expectInOrder(driver.slice(driver.indexOf('async function finish(')), [
      'const scans = checkedScan(secrets)', 'scans.violations += rawViolations(text, secrets)',
      'const instructionsReview = safeInstructionsReview(instructionText, scans, secrets)',
      'generated, instructionsReview, replies, scans',
    ])
    expect(main).toContain("retainInstructions: (name, text) => writeFileSync(join(env.resultsDir, name), env.redactor.redact(text), { mode: 0o600, flag: 'wx' })")
    expect(main).toContain('retainState: guidedStateSink(env.resultsDir)')
    expect(driver).toContain('reply.receivedInput = guidedInputReceived(botText, reply)')
    expect(driver).toContain('scans.violations += facts.violations + botFacts.violations')
    expect(driver).not.toContain("writeFileSync(s.instructions")
    expect(driver).not.toContain("writeFileSync(join(s.state, 'config.json')")
  })
  test('the host environment reaches a child only through minimalChildEnv or claudeChildEnv', () => {
    const allowed = [
      /\bminimalChildEnv\(process\.env\)/g,
      /\bclaudeChildEnv\(process\.env\)/g,
      /\bclaudeEnvProblem\(process\.env\)/g,
      /\bresolveConfigDir\(process\.env, homedir\(\)\)/g,
      /\bprocess\.env\.CI_ANTHROPIC_API_KEY\b/g,
    ]
    const failures: string[] = []
    for (const path of runnerSources()) {
      let text = stripComments(readFileSync(path, 'utf-8'))
      const rel = relative(CI_LIVE, path)
      // The real run's secret store reads its CSCB_LIVE_* overrides from the environment; nothing spawns from it.
      for (const at of callsOf(text, 'SecretStore').reverse()) {
        const args = callArguments(text, at)
        if (/dryRun: false/.test(args)) text = text.replace(args, args.replace('env: process.env', 'env: <store-env>'))
      }
      if (rel === 'main.ts') {
        expect((text.match(/process\.env\.CODEX_HOME/g) ?? []).length).toBe(1)
        expect(text).toContain("const loginHome = process.env.CODEX_HOME || join(homedir(), '.codex')")
        text = text.replace("process.env.CODEX_HOME || join(homedir(), '.codex')", '<login-selector>')
      }
      if (rel === join('runtime', 'container-run.ts')) {
        expect(text).toContain("private readonly loginHome = process.env.CODEX_HOME || join(homedir(), '.codex')")
        text = text.replace("process.env.CODEX_HOME || join(homedir(), '.codex')", '<login-selector>')
      }
      if (rel === join('lib', 'codex-login.ts')) {
        expect(text).toContain("import { spawnSync } from 'node:child_process'")
        expect(onlyCallArguments(text, 'spawnSync').replace(/\s+/g, ' ').trim()).toBe("'/usr/bin/flock', ['--exclusive', '--nonblock', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd], env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 5_000, }")
        text = text.replace("import { spawnSync } from 'node:child_process'", '')
      }
      for (const re of allowed) text = text.replace(re, '<allowed>')
      const left = (text.match(/process\.env/g) ?? []).length
      if (left > 0) failures.push(`${rel}: ${left} other use(s) of process.env`)
      if (/\bBun\.env\b/.test(text)) failures.push(`${rel}: reads Bun.env`)
      if (/\bBun\.spawn(Sync)?\(/.test(text) && rel !== join('lib', 'proc.ts')) failures.push(`${rel}: calls Bun.spawn outside lib/proc.ts`)
      if (/child_process/.test(text)) failures.push(`${rel}: imports child_process`)
    }
    expect(failures).toEqual([])
  })

  test("bunSpawn (a host process) is used only at main.ts's three sites: the login code prompt, the host probes and ContainerRun", () => {
    const users = runnerSources().filter((p) => /\bbunSpawn\b/.test(stripComments(readFileSync(p, 'utf-8'))))
    expect(users.map((p) => relative(CI_LIVE, p)).sort()).toEqual([join('lib', 'proc.ts'), 'main.ts'])
    const text = code('main.ts')
    expect((text.match(/\bbunSpawn\b/g) ?? []).length).toBe(4)
    const calls = callsOf(text, 'bunSpawn').map((at) => callArguments(text, at).replace(/\s+/g, ' ').trim())
    expect(calls.length).toBe(2)
    // The prompt: bash reading the answer from the terminal, never echoing it; the host probes: snapshotHost's argv.
    expect(calls[0]).toStartWith(`['bash', '-c', 'printf "%s" "$1" > /dev/tty; IFS= read -rs v < /dev/tty;`)
    expect(calls[0]).toContain('{ env: minimalChildEnv(process.env),')
    expect(calls[1]).toBe('argv, { env, timeoutMs: 30_000 }')
    expect(text).toContain('const env = minimalChildEnv(process.env)\n  return {\n    run: (argv: readonly string[]) => bunSpawn(argv, { env, timeoutMs: 30_000 }),')
    expect(text).toContain('new ContainerRun(bunSpawn, env.log, env.runId, REPO_ROOT, env.options.agentDirectorBinary, loginHome)')
  })

  test('ContainerRun host commands are npm pack, git and the Guided inspection wrapper; Docker commands stay pinned', () => {
    const text = code(join('runtime', 'container-run.ts'))
    const hostArgv = [...text.matchAll(/\bthis\.host\(\s*(\[[^\]]*\])/g)].map((m) => m[1])
    expect(hostArgv).toEqual([
      "['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'image', 'inspect', BASE_IMAGE, '--format', '{{.Id}}']",
      "['npm', 'pack', '--ignore-scripts', '--pack-destination', dir]",
      "['git', 'rev-parse', '--short', 'HEAD']",
      "['git', 'status', '--porcelain']",
      "['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', g.id]",
      "['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', this.name]",
    ])
    expect((text.match(/\bthis\.host\(/g) ?? []).length).toBe(6)
    expect((text.match(/\bthis\.spawn\(/g) ?? []).length).toBe(1)
    const dockerFirst = [...text.matchAll(/\bthis\.docker\.run\(/g)].map((m) => {
      const first = callArguments(text, m.index!).trim()
      return first.startsWith('[') ? /^\[\s*'([a-z]+)'/.exec(first)?.[1] : /^[A-Za-z]+/.exec(first)?.[0]
    })
    expect([...new Set(dockerFirst)].sort()).toEqual(['args', 'buildImageArgs', 'buildPairImageArgs', 'codexLoginContainerListArgs', 'info', 'logs', 'ps', 'restart', 'rm', 'run', 'stats', 'stop', 'top'])
    expect([...text.matchAll(/\[\s*'(?:top|logs)'[^\]]*\]/g)].map(m => m[0])).toEqual([
      "['top', id, '-eo', 'pid,uid,comm']", "['logs', this.guided?.id ?? this.name]",
    ])
    expectInOrder(text.slice(text.indexOf('private async verifyGuided(')), [
      "['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', g.id], 30_000, this.repoRoot)",
      'if (r.timedOut || r.code !== 0 || r.stderr) throw new Error()', 'assertGuidedContainer(r.stdout, g.id, g.mounts)', 'g.login.postcheck()',
      "this.guidedFailures.login(error instanceof GuidedContainerError ? error.site : 'container-verification')",
      'return g.login.fail()', 'async connectGuided(', 'const { login, id } = await this.verifyGuided()',
      'return serveCodexLogin(login, GUIDED_NATIVE_ROOT, {', "['top', id, '-eo', 'pid,uid,comm']",
      'if (r.timedOut || r.code !== 0) throw new Error(CODEX_LOGIN_RECOVERY)', 'return codexLoginPids(r.stdout)',
      "['logs', this.guided?.id ?? this.name]", 'if (this.guided && (r.code !== 0 || r.timedOut)) throw new Error(CODEX_LOGIN_RECOVERY)',
      'return `${r.stdout}${r.stderr}`',
    ])
    const uid = callArguments(text, text.indexOf('this.docker.run(', text.indexOf('const uid = await this.docker.run('))).replace(/\s+/g, ' ')
    expect(uid).toBe("['run', '--rm', ...(options.releasePair ? ['--name', this.name + '-uid', '--label', CONTAINER_LABEL, '--label', `${CONTAINER_OWNER_LABEL_KEY}=${process.pid}`] : []), '--memory', CONTAINER_MEMORY, '--memory-swap', CONTAINER_MEMORY, '--pids-limit', String(CONTAINER_PIDS_LIMIT), '--entrypoint', 'id', LIVE_IMAGE, '-u', 'testuser'], { timeoutMs: 30_000 }")
    // The watchdog's one reading: this run's container only, one sample (never a stream), in the fixed format.
    expect([...text.matchAll(/\[\s*'stats'[^\]]*\]/g)].map((m) => m[0])).toEqual(["['stats', '--no-stream', '--format', CONTAINER_STATS_FORMAT, this.name]"])
    // The one docker stop (a kept container on a memory watchdog stop): by the inspected ID, with a 10 s grace before docker kills it.
    expect([...text.matchAll(/\[\s*'stop'[^\]]*\]/g)].map((m) => m[0])).toEqual(["['stop', '-t', String(KEPT_STOP_GRACE_S), owner.id]"])
    expect(text).toContain('const KEPT_STOP_GRACE_S = 10\n')
  })

  test('leftover removal lists only cscb-live=1 containers and removes one only when its name is a live-run name and its runner (or the other mode\'s lock holder) is gone', () => {
    const text = code(join('runtime', 'container-run.ts'))
    const body = text.slice(...balancedAfter(text, text.indexOf('async removeLeftovers('), '{', '}'))
    const at = (s: string) => {
      const i = body.indexOf(s)
      if (i < 0) throw new Error(`removeLeftovers no longer holds: ${s}`)
      return i
    }
    const rm = at("this.docker.run(['rm', '-f', name]")
    expect(at('`label!=${CODEX_LOGIN_CONTAINER_LABEL}`')).toBeLessThan(rm)
    expect((body.match(/'rm'/g) ?? []).length).toBe(1)
    expect(at("'--filter', `label=${CONTAINER_LABEL}`")).toBeLessThan(rm)
    expect(at('if (!isLiveContainerName(name) || name === this.name) continue')).toBeLessThan(rm)
    expect(at('if (pid !== null && pid !== process.pid && isLiveRunner(pid)) {')).toBeLessThan(rm)
    expect(at('if (pid === null && !ownerlessRemovable) {')).toBeLessThan(rm)
    const main = code('main.ts')
    expect(main).toContain('const otherLockFile = dry ? realRunLockFile(resolveConfigDir(process.env, homedir())) : dryRunLockFile(tmpdir(), process.getuid?.() ?? 0)')
    expect(main).toContain('await container.removeLeftovers((pid) => isLiveRunnerPid(pid), lockHolder(otherLockFile) === null)')
  })

  test("the run's own container is removed (or, kept on a memory watchdog stop, stopped) only when docker inspect shows this runner's PID as its owner, by the inspected ID; stopAndRemove goes through remove or the kept container's stop", () => {
    const text = code(join('runtime', 'container-run.ts'))
    const bodyOf = (decl: string) => {
      const at = text.indexOf(decl)
      if (at < 0) throw new Error(`container-run.ts no longer holds: ${decl}`)
      return text.slice(...balancedAfter(text, at, '{', '}'))
    }
    const inOrder = (body: string, parts: string[]) => {
      const at = parts.map((s) => body.indexOf(s))
      expect(parts.filter((_, i) => at[i]! < 0)).toEqual([])
      expect([...at].sort((a, b) => a - b)).toEqual(at)
    }
    // One PID throughout: the name, the owner label the container starts with, and the owner an inspect must show.
    expect(bodyOf('constructor(')).toContain('this.name = containerName(runId, process.pid)')
    expect(callArguments(text, text.indexOf('buildRunArgs('))).toContain("labels: { [CONTAINER_OWNER_LABEL_KEY]: String(process.pid), ...(options.codex ? { 'cscb.codex-login': 'true' } : {}) }")
    inOrder(bodyOf('private async ownership('), [
      "const listed = await this.docker.run(['ps', '-a', '--no-trunc', '--filter', `name=^/${this.name}$`, '--format', '{{.ID}}']",
      "if (listed.stdout.trim() === '') return { kind: 'absent' }",
      "const r = await this.host(['bun', 'scripts/safe-docker-inspect.ts', 'docker', 'container', 'inspect', this.name]",
      "if (r.timedOut || r.code !== 0 || r.stderr) return { kind: 'unknown' }",
      "if (row.Id !== listed.stdout.trim()) return { kind: 'unknown' }",
      'return parseContainerOwnership({ code: 0, stdout: `${row.Id}\\t${JSON.stringify(row.Config?.Labels)}`, stderr: \'\' }, process.pid)',
    ])
    // Nothing but ours is removed, and by the ID inspected, never by name (a same-named container started since is not touched).
    inOrder(bodyOf('private async removeOwn('), [
      'const owner = await this.ownership()',
      "if (owner.kind !== 'ours') return owner.kind",
      "if (this.guided && owner.id !== this.guided.id) return 'foreign'",
      "this.docker.run(['rm', '-f', owner.id]",
      "if (r.code !== 0 || r.timedOut) return 'failed'",
      "const gone = await this.docker.run(['ps', '-a', '--no-trunc', '--filter', `id=${owner.id}`, '--format', '{{.ID}}']",
      "return gone.code === 0 && !gone.timedOut && !gone.stderr && gone.stdout.trim() === '' ? 'removed' : 'failed'",
    ])
    expect([...text.matchAll(/\[\s*'rm'[^\]]*\]/g)].map((m) => m[0])).toEqual(["['rm', '-f', name]", "['rm', '-f', owner.id]"])
    // No container left of ours (removed, or none there) is success; a foreign or unknown owner is not.
    inOrder(bodyOf('async remove('), ['const outcome = await this.removeOwn()', "if (outcome === 'removed' || outcome === 'absent') return true", 'this.guided?.login.fail()', 'return false'])
    const stop = bodyOf('async stopAndRemove(')
    inOrder(stop, ["if (!(await this.starting.stop())) return 'none-started'", 'if (keep) {', 'if (stopKept) return this.stopKeptContainer()', 'await this.remove()'])
    expect(text).toContain('private readonly starting = new ContainerStart()')
    expect(text).toContain('const preflight = options.codex ? [() => this.assertCodexRetired(), async () => {')
    expect(text).toContain('const r = await this.starting.start(preflight, () => this.docker.run(args, { timeoutMs: 120_000, extraEnv: claude.childEnv }))')
    expect((text.match(/this\.docker\.run\(args/g) ?? []).length).toBe(1)
    expect(stop).not.toContain('this.docker')
    // A kept container is stopped (a memory watchdog stop) only when it is ours, by the inspected ID, as a removal is.
    inOrder(bodyOf('private async stopOwn('), ['const owner = await this.ownership()', "if (owner.kind !== 'ours') return owner.kind", "this.docker.run(['stop', '-t', String(KEPT_STOP_GRACE_S), owner.id]"])
    inOrder(bodyOf('private async stopKeptContainer('), ['const outcome = await this.stopOwn()', "return 'kept-stopped'", "if (outcome === 'absent') return 'removed'", "return 'stop-failed'"])
    // Raw inspection is absent; all inspection goes through the checked wrapper.
    const inspects = runnerSources().flatMap((p) => [...stripComments(readFileSync(p, 'utf-8')).matchAll(/\[\s*'inspect'[^\]]*\]/g)].map((m) => `${relative(CI_LIVE, p)}: ${m[0]}`))
    expect(inspects).toEqual([])
  })

  test("no host command starts, stops or kills CSCB, tmux or agent-director: those appear only in the checks, which reach the container only; the HOST check's two read-only probes are the only host-side agent-director and tmux argv (one exception)", () => {
    const failures: string[] = []
    const argvLiterals: string[] = []
    const shellCommands: string[] = []
    const unresolvedScripts: string[] = []
    let checkFiles = 0
    let dryRunSeed = ''
    let pinnedTakenOut = false
    /** The one exception: the dry run's fixture session, one `tmux new-session -d` in the test container, in main.ts's seedDryRunSessions. */
    const DRY_RUN_NEW_SESSION = "'tmux new-session -d -s \"$5\" -x \"$6\" -y 24 bash -c \\'cat -- \"$1\"; exec sleep infinity\\' pane-fixture \"$7\"'"
    for (const path of runnerSources()) {
      let text = stripComments(readFileSync(path, 'utf-8'))
      const rel = relative(CI_LIVE, path)
      if (rel.startsWith(`checks${join('/')}`)) {
        checkFiles += /kill-session/.test(text) ? 1 : 0
        if (/\bspawn\b|\bSpawnFn\b|\bDockerCli\b|\bBun\.|lib\/proc\.ts|\.docker\b/.test(text)) failures.push(`${rel}: a check reaches a process other than through ctx.container`)
        continue
      }
      // Only that one string is taken out, and only from inside seedDryRunSessions: every scan below still covers the rest of the
      // function, so a second tmux command there (or that string anywhere else) fails the audit.
      if (rel === 'main.ts') {
        const [from, to] = balancedAfter(text, text.indexOf('async function seedDryRunSessions('), '{', '}')
        dryRunSeed = text.slice(from, to)
        const at = dryRunSeed.indexOf(DRY_RUN_NEW_SESSION)
        if (at >= 0) {
          text = text.slice(0, from + at) + text.slice(from + at + DRY_RUN_NEW_SESSION.length)
          pinnedTakenOut = true
        }
      }
      if (rel === join('lib', 'guided-agent.ts')) {
        expect((text.match(/\['send-keys'/g) ?? []).length).toBe(1)
        // Only these two references to AD session metadata are exempt from the command ban.
        const declaration = 'tmux_session_name?: string'
        const comparison = 'row.tmux_session_name !== undefined && row.tmux_session_name !== `slack_bot_${spec.name}`'
        expect(text).toContain(declaration)
        expect(text).toContain(comparison)
        const withoutMetadata = (source: string) => source.replace(declaration, '').replace(comparison, '')
        const forbidden = /Bun\.|child_process|tmux|read-pane|allow_pending/
        expect(withoutMetadata(text)).not.toMatch(forbidden)
        expect(withoutMetadata(planted(text, comparison, `${comparison} || exec('tmux ls')`))).toMatch(forbidden)
        expect((text.match(/\bspawn\b/g) ?? []).length).toBe(1)
        expect(text).toContain("io.ad(['spawn', '--agent', s.agent, '--instance-id', id, '--cwd', s.home,")
        expect(text).toContain("...(s.agent === 'claude' ? ['--delivery', 'typed'] : []), '--', ...args]")
        expect(text).toContain("io.ad(['send-keys', '--instance-id', id, '--text', text])")
        text = text.replace("['send-keys', '--instance-id', id, '--text', text]", '<contained-typed-input>')
      }
      if (/kill-session|send-keys|new-session|kill-server/.test(text)) failures.push(`${rel}: builds a tmux command that changes sessions`)
      if (/claude-slack-channel-bots['",\s]+(start|stop|restart)\b/.test(text)) failures.push(`${rel}: builds a CSCB start or stop`)
      for (const m of text.matchAll(/\[\s*'(agent-director|tmux)'[^\]]*\]/g)) argvLiterals.push(`${rel}: ${m[0]}`)
      const shell = shellScriptCommands(text)
      shellCommands.push(...shell.commands.map((c) => `${rel}: ${c}`))
      unresolvedScripts.push(...shell.unresolved.map((s) => `${rel}: ${s}`))
      if (/\.sh\(/.test(text)) failures.push(`${rel}: runs a script through the container's sh outside the checks`)
    }
    expect(failures).toEqual([])
    // The bash -c scripts' tmux commands, which the argv literal scan above does not see: each read-only and run in the test
    // container, never on the host. container-logs.ts's three copy a persona's pane (listSessionsArgv, capturePaneArgv) and
    // reach a process only through its one o.container.exec (docker exec, lib/container.ts); main.ts's waits for the dry
    // run's fixture pane in seedDryRunSessions' tc.exec (pinned below). Exact equality, so a new one fails until reviewed.
    expect(shellCommands.sort()).toEqual([
      `${join('lib', 'container-logs.ts')}: tmux capture-pane -p -J -S "-$h" -t "$s" > "$f" 2>/dev/null`,
      `${join('lib', 'container-logs.ts')}: tmux has-session -t "$s" 2>/dev/null`,
      `${join('lib', 'container-logs.ts')}: tmux ls -F "#{session_name}"`,
      'main.ts: tmux capture-pane -p -t "$5"',
    ])
    const containerLogs = code(join('lib', 'container-logs.ts'))
    expect(indicesOf(/\bo\.container\.exec\(/g, containerLogs).length).toBe(1)
    expect(containerLogs).not.toMatch(/\bbunSpawn\b|\bSpawnFn\b|\bBun\.|\bspawn\b|\.docker\b|\bDockerCli\b/)
    // The closed list of bash -c scripts the collector cannot read: TestContainer.sh's, the checks' own scripts (scanned with
    // the checks above, in the container only); no runner file outside the checks calls sh (failures above).
    expect(unresolvedScripts).toEqual([`${join('lib', 'container.ts')}: helperScript(script)`])
    // The checks do kill tmux sessions (Checks 7, 12, 24), in the container; on the host only the HOST check's two read-only probes run.
    // these two argv are the one exception to "no host-side agent-director or tmux"; exact equality, so a third fails.
    expect(checkFiles).toBeGreaterThan(0)
    expect(argvLiterals).toEqual([
      `${join('lib', 'host-state.ts')}: ['agent-director', '--store-path', hostStorePath(home), 'list', '--label', 'service=cscb']`,
      `${join('lib', 'host-state.ts')}: ['tmux', 'ls', '-F', '#{session_name}']`,
    ])
    // The dry run's fixture session: one `tmux new-session -d`, in the one exec script of the container it plants in (tc.exec, never the host), and
    // nothing that kills a session or sends keys. It runs only in a dry run: seedDryRunContainerLogs, its one caller, is called only `dry ? …` (pinned below).
    expect(pinnedTakenOut).toBe(true)
    expect(indicesOf(/new-session/g, code('main.ts')).length).toBe(1)
    expect(dryRunSeed).not.toMatch(/kill-session|send-keys|kill-server|\bspawn\b|\bBun\.|\.docker\b|container\.|bunSpawn/)
    const sessionExec = indicesOf(/\btc\.exec\(\[/g, dryRunSeed)
    expect(sessionExec.length).toBe(2)
    expect(callArguments(dryRunSeed, sessionExec[1] ?? -1)).toContain(DRY_RUN_NEW_SESSION)
    const main = code('main.ts')
    expect(callsOf(main, 'seedDryRunSessions').length).toBe(2)
    expect(main).toContain('return { secret, unterminated, wrapped, transcript: await seedDryRunSessions(tc, secret, tokenShaped, wrapped) }')
    // The symlinked decoy transcript proves something only when its target is newer than the transcript to copy (bash's -nt follows
    // a symlink): the seed touches its own fixture target (never a credentials file, mounted read-only) and checks it.
    const seedScript = callArguments(dryRunSeed, sessionExec[1] ?? -1)
    expect(seedScript).toContain("'touch -d \"10 minutes ago\" -- \"$1\"; touch -d \"1 hour ago\" -- \"$2\"; touch -- \"$3\"'")
    expect(seedScript).toContain("'[ \"$4\" -nt \"$1\" ] || exit 3'")
    expect(seedScript).not.toContain('CONTAINER_CREDENTIALS_DIR')
    expect(dryRunSeed).toContain('const linkTarget = `${CONTAINER_CSCB_LIVE_DIR}/dry-run-symlinked-transcript.jsonl`')
    expect(callsOf(main, 'seedDryRunContainerLogs').map((at) => main.slice(main.lastIndexOf('\n', at) + 1, main.indexOf('\n', at)).trim())).toEqual([
      'async function seedDryRunContainerLogs(tc: ContainerExec, redactor: Redactor): Promise<ContainerLogsSeed> {',
      "const logsSeed = dry ? await seedDryRunContainerLogs(tc, env.redactor).catch((err: unknown) => `planting the container's logs failed: ${describeError(err)}`) : null",
    ])
  })

  test('r5 F4 HOST and interrupt verdict reads keep checked adapters and never overwrite an unsafe verdict', () => {
    const main = code('main.ts')
    // The function name can change; the HOST reader binding itself is fixed.
    expect(main).toContain('readFile: readHostFile,')
    const verdict = main.slice(...balancedAfter(main, main.indexOf('function hasVerdict('), '{', '}'))
    expect(verdict).toContain("return !!lstatSync(path, { throwIfNoEntry: false }) && nodeScanFs.readFile(path).trim() !== ''")
    expect(verdict).not.toContain('catch')
    const stop = main.slice(...balancedAfter(main, main.indexOf('const stopRun = (cause: StopCause): void =>'), '{', '}'))
    expectInOrder(stop, [
      'try {\n        if (!hasVerdict(env)) writeVerdict(env, `FAIL: ${cause.rowId}: ${cause.reason}`)',
      '} catch { env.log.error(UNSAFE_ENTRY_REASON) }', 'lock?.release()',
    ])
    const scan = main.slice(main.indexOf('const clean = () => scanOutputs('))
    expect(scan).toContain('if (!clean()) return false\n            copies.publish()\n            if (!clean()) return false')
  })

  test("signals: Playwright's own handlers are off; SIGINT, SIGTERM and SIGHUP, and the memory watchdog's abort, all go through the one stopRun(cause), which cleans up, writes the results with the cause's FAIL row, releases the lock and exits 1, once", () => {
    const driver = code(join('browser', 'driver.ts'))
    expect(indicesOf(/\bchromium\.launch\(/g, driver).length).toBe(1)
    const launch = callArguments(driver, driver.indexOf('chromium.launch('))
    for (const flag of ['handleSIGINT: false', 'handleSIGTERM: false', 'handleSIGHUP: false']) expect(launch).toContain(flag)
    // Only the run (main.ts) and the maintenance commands handle signals.
    expect(runnerSources().filter((p) => /\bprocess\.(on|once)\(/.test(stripComments(readFileSync(p, 'utf-8')))).map((p) => relative(CI_LIVE, p)).sort()).toEqual(['main.ts', 'maintenance.ts'])
    const main = code('main.ts')
    expect(main).toContain("const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const")
    expect(main).toContain('for (const signal of STOP_SIGNALS) process.on(signal, handler)')
    expect(main).toContain('const handler = (signal: NodeJS.Signals): void => stopRun(signalStop(signal))')
    expect(main).toContain('abort: stopRun,')
    expect(main).toContain('onAbort: (reason) => signals.abort(watchdogStop(reason)),')
    const stopRun = main.slice(...balancedAfter(main, main.indexOf('const stopRun = (cause: StopCause): void =>'), '{', '}'))
    expectInOrder(stopRun, [
      'if (stopping) {',
      'stopping = true',
      'current?.interrupted?.(cause)',
      // The cause reaches the cleanup: a memory watchdog stop closes Chrome at once and stops a kept container.
      'if (current) await withDeadline(current.cleanup(cause), SIGNAL_CLEANUP_MS)',
      'current?.finishInterrupted?.(cause)',
      'if (!hasVerdict(env)) writeVerdict(env, `FAIL: ${cause.rowId}: ${cause.reason}`)',
      'lock?.release()',
      'process.exit(EXIT_FAIL)',
    ])
    // The verdicts: `FAIL: runner: interrupted by <signal>`, and `FAIL: memory watchdog: <what crossed, its value and the limit>`; only the watchdog's is a memory stop.
    const cause = (fn: string) => objectProperties(main.slice(main.indexOf('return', main.indexOf(`function ${fn}(`))))
    expect(['signalStop', 'watchdogStop'].map((fn) => [cause(fn).get('rowId'), cause(fn).get('reason'), cause(fn).get('memory')])).toEqual([
      ["'runner'", '`interrupted by ${signal}`', 'false'],
      ["'memory watchdog'", 'reason', 'true'],
    ])
    // The maintenance commands: a signal closes the browser, releases the lock and exits 1, but waits for a rotated pair being saved.
    const maintenance = code('maintenance.ts')
    expect(maintenance).toContain("const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const")
    expectInOrder(maintenance, ['for (const signal of STOP_SIGNALS) process.on(signal, handler)', 'for (const signal of STOP_SIGNALS) process.off(signal, handler)'])
    expectInOrder(maintenance.slice(...balancedAfter(maintenance, maintenance.indexOf('const stop = async (signal: string): Promise<void> =>'), '{', '}')), [
      'await ws?.close()',
      'lock?.release()',
      'process.exit(EXIT_FAIL)',
    ])
    expectInOrder(maintenance.slice(...balancedAfter(maintenance, maintenance.indexOf('const handler = (signal: NodeJS.Signals): void =>'), '{', '}')), [
      'if (stopping) return',
      'stopping = true',
      'if (saving) err(',
      'else void stop(signal)',
    ])
    expectInOrder(maintenance.slice(maintenance.indexOf("if (options.command === 'config-token') {")), ['saving = true', 'await ws.configTokens.rotateNow()', 'finally {', 'saving = false'])
  })

  test("the memory watchdog reads the host cgroup, the run's container, the runner's Chrome tree and its own RSS; it runs through a run and --provision-only, stops first in their cleanup, and its peaks go into the results", () => {
    const main = code('main.ts')
    const sources = objectProperties(main.slice(main.indexOf('sources: {', main.indexOf('new MemoryWatchdog('))))
    expect([...sources]).toEqual([
      ['host', '() => readHostCgroup()'],
      ['container', 'sources.container'],
      ['chrome', '() => ({ ...chromeTreePss(process.pid), browser: sources.browserStats() })'],
      ['runnerRssBytes', '() => process.memoryUsage().rss'],
    ])
    const starts = callsOf(main, 'startWatchdog').map((at) => callArguments(main, at).replace(/\s+/g, ' ').trim())
    expect(starts.slice(1)).toEqual([
      'env, signals, { container: async () => null, browserStats: () => ws.browserStats() }',
      'env, signals, { container: () => container.stats(), browserStats: () => ws.browserStats() }',
    ])
    // --provision-only: a stop closes the browser (Chrome first, in ws.close) alongside the watchdog's stop; its end stops the watchdog before its peaks.
    const provisionOnly = main.slice(...balancedAfter(main, main.indexOf('async function runProvisionOnly('), '{', '}'))
    const active = objectProperties(provisionOnly.slice(provisionOnly.indexOf('{', provisionOnly.indexOf('signals.setActive('))))
    expect([...active.keys()]).toEqual(['cleanup'])
    expect(active.get('cleanup')!.replace(/\s+/g, ' ')).toBe('async () => { await Promise.all([watchdog.stop(), ws.close()]) }')
    expectInOrder(provisionOnly.slice(provisionOnly.indexOf('finally {')), ['signals.setActive(null)', 'await watchdog.stop()', 'stopWatchdog(env, watchdog)', 'await ws.close()'])
    // A run's one cleanup: the watchdog stopped first and awaited last (no line after the results); on a memory stop Chrome closes alongside the container, never after it.
    // The container's own logs are copied before its removal or stop (a memory stop waits for them only briefly, Chrome already closing).
    expect(main).toContain('const closeChrome = async (): Promise<void> => {\n    await ws.closeBrowser()\n    ended.browserClosed = true\n  }')
    const cleanup = main.slice(...balancedAfter(main, main.indexOf('const cleanup = (cause?: StopCause): Promise<void> =>'), '{', '}'))
    expectInOrder(cleanup, [
      'const watchdogStopped = watchdog.stop()',
      'const chromeClosed = cause?.memory === true ? closeChrome() : Promise.resolve()',
      'await collectLogs(cause?.memory === true)',
      'ended.container = await container.stopAndRemove(env.options.keepContainer, cause?.memory === true)',
      'await chromeClosed',
      'await ws.close()',
      'finally {',
      'await watchdogStopped',
    ])
    // Its end: a last sample, the watchdog stopped (its line in), then the results with the peaks.
    const runFull = main.slice(...balancedAfter(main, main.indexOf('async function runFull('), '{', '}'))
    expectInOrder(runFull.slice(runFull.lastIndexOf('await watchdog.sample()')), ['await watchdog.sample()', 'await watchdog.stop()', 'if (withGuided) {', 'try { await cleanup() }', 'return finish(env, ws, state)'])
    expectInOrder(main.slice(main.indexOf('function finish(')), ['const memory = state.watchdog ? stopWatchdog(env, state.watchdog) : undefined', 'memory,', 'writeResults(summary'])
    // The workspace's close closes Chrome first, then waits for the drivers (a sign-in in progress then fails at once).
    const workspace = code(join('runtime', 'workspace.ts'))
    expectInOrder(workspace.slice(...balancedAfter(workspace, workspace.indexOf('async close()'), '{', '}')), ['await closeBrowser()', 'for (const p of [human, second])', 'await d?.close()'])
    expectInOrder(workspace.slice(workspace.indexOf('const closeBrowser = async (): Promise<void> =>')), ['const h = host ? await host.catch(() => null) : null', 'launched = null', 'await h?.close()'])
  })

  test("the container's own logs are copied, once, before every removal or stop of the container (Teardown, --keep-container, a failed start, a run's end, a signal, a memory watchdog stop), and sealed before the closing scan, which covers them", () => {
    const main = code('main.ts')
    const runFull = main.slice(...balancedAfter(main, main.indexOf('async function runFull('), '{', '}'))
    // The one copy per run: its sink in the results dir, the stub's tokens registered first, and its waits (a memory watchdog stop's short one).
    expectInOrder(runFull, ['const sink = containerLogsSink(env.resultsDir)',
      'const copies = guidedLogCopies(sink, () => env.redactor.knownSecrets())', 'const containerLogs = new ContainerLogCollector('])
    const collector = objectProperties(runFull.slice(runFull.indexOf('{', runFull.indexOf('const containerLogs = new ContainerLogCollector('))))
    expect([...collector]).toEqual([
      ['redactor', 'env.redactor'],
      ['sink', 'withGuided ? copies.sink : sink'],
      ['log', 'env.log'],
      // The real cap; only a dry run, whose self-test plants a log over its cap, uses the smaller one.
      ['maxBytes', 'dry ? DRY_RUN_CONTAINER_LOG_MAX_BYTES : CONTAINER_LOG_MAX_BYTES'],
    ])
    expect(runFull).toContain('state.containerLogs = containerLogs')
    expectInOrder(runFull.slice(...balancedAfter(runFull, runFull.indexOf('const collectLogs = async (urgent = false): Promise<void> =>'), '{', '}')), [
      'const waitMs = urgent ? CONTAINER_LOGS_URGENT_WAIT_MS : CONTAINER_LOGS_WAIT_MS',
      'await guidedLogs.collect(waitMs)',
      'guidedScanComplete = guidedLogs.complete()',
      'registerStubTokens(env, ws)',
      'return containerLogs.collect(container.container, waitMs)',
    ])
    expect(objectProperties(runFull.slice(runFull.indexOf('{', runFull.indexOf('const guidedLogs = new GuidedClose('))))).toEqual(new Map([
      ['close', 'signal => pairService ? pairService.close() : guided ? guided.close(signal) : Promise.resolve(true)'],
      ['refresh', '() => codex!.refreshScanInputs()'],
      ['collect', 'async (certified, waitMs) => { registerStubTokens(env, ws) const source = container.container '
        + 'if (!certified || !source) throw new Error(CODEX_LOGIN_RECOVERY) '
        + 'const [logs] = await Promise.all([container.logs(), containerLogs.collect(copies.source(source), waitMs)]) '
        + 'copies.check(logs) if (!containerLogs.outcomes) throw new Error(CODEX_LOGIN_RECOVERY) guidedDockerLog = logs }'],
      ['withhold', "() => { containerLogs.seal(); copies.withhold(); guidedDockerLog = '' }"],
    ]))
    // The two waits are container-logs.ts's, imported and never redeclared here: 60 s, and 15 s on a memory watchdog stop.
    expect([CONTAINER_LOGS_WAIT_MS, CONTAINER_LOGS_URGENT_WAIT_MS]).toEqual([60_000, 15_000])
    const logsImport = (/^import \{([^}]*)\} from '\.\/lib\/container-logs\.ts'$/m.exec(main)?.[1] ?? '').split(',').map((s) => s.trim())
    expect(logsImport).toEqual(expect.arrayContaining(['CONTAINER_LOGS_URGENT_WAIT_MS', 'CONTAINER_LOGS_WAIT_MS']))
    expect(main).not.toMatch(/\b(const|let|var)\s+CONTAINER_LOGS_(URGENT_)?WAIT_MS\b/)
    // A signal's deadline leaves the removal its 200 s on top of the copy's wait.
    expect(main).toContain('const SIGNAL_CLEANUP_MS = 200_000 + CONTAINER_LOGS_WAIT_MS\n')
    expect(main).toContain('if (current) await withDeadline(current.cleanup(cause), SIGNAL_CLEANUP_MS)')
    // Only main.ts holds a ContainerRun, and every removal or stop of its container awaits the copy first, in the same block.
    expect(runnerSources().filter((p) => /\bnew ContainerRun\(/.test(stripComments(readFileSync(p, 'utf-8')))).map((p) => relative(CI_LIVE, p))).toEqual(['main.ts'])
    const blockStart = (at: number): number => {
      let depth = 0
      for (let i = at - 1; i >= 0; i--) {
        if (main[i] === '}') depth++
        else if (main[i] === '{' && depth-- === 0) return i + 1
      }
      throw new Error('no enclosing block')
    }
    const removals = indicesOf(/\bcontainer\.(stopAndRemove|remove)\(/g, main)
    expect(removals.length).toBe(3)
    for (const at of removals) {
      const site = main.slice(at, main.indexOf('\n', at)).trim()
      expect([site, main.slice(blockStart(at), at).includes('await collectLogs(')]).toEqual([site, true])
    }
    // The failed start: the docker logs, the copy, then the removal.
    expectInOrder(runFull, [
      "record(runnerRow('container', 'The live image and the test container',",
      "if (!withGuided) state.containerLog = await container.logs().catch(() => '')",
      'await collectLogs()',
      'await container.stopAndRemove(env.options.keepContainer).catch(() => undefined)',
    ])
    // Teardown: copied whether the container is kept (--keep-container) or removed.
    const removeContainer = runFull.slice(...balancedAfter(runFull, runFull.indexOf('removeContainer: async () =>'), '{', '}'))
    expectInOrder(removeContainer, ["if (!withGuided) state.containerLog = await container.logs().catch(() => '')", 'await collectLogs()', 'if (env.options.keepContainer) {', 'return true', 'return container.remove()'])
    // The run's end: anything not copied yet is copied before the results (a no-op after Teardown's copy).
    expectInOrder(runFull.slice(runFull.lastIndexOf('await collectLogs()')), ['await collectLogs()', 'await watchdog.sample()', 'await watchdog.stop()', 'return finish(env, ws, state)'])
    // The dry run plants its fixture logs after the plan's checks (S2 and 29a read the state dir), checks Teardown's copy after it.
    expectInOrder(runFull, [
      'await runChecks(pairBinding ? releasePairChecks(pairBinding, pairService!, retainPair) : PLAN_CHECKS, ctx,',
      'const logsSeed = dry ? await seedDryRunContainerLogs(tc, env.redactor)',
      'await runChecks(FINAL_CHECKS, ctx,',
      'if (logsSeed !== null) record(dryRunContainerLogsCheck(env, logsSeed, containerLogs, t0Logs))',
    ])
    // The results: sealed first (no copy lands after the scan), the stub's tokens registered, then the scan over the whole results dir.
    const finish = main.slice(...balancedAfter(main, main.indexOf('function finish('), '{', '}'))
    expectInOrder(finish, [
      'state.finished = true',
      'state.containerLogs?.seal()',
      'registerStubTokens(env, ws)',
      'writeResults(summary, writer, env.redactor)',
      "const scan = scanOutputs([env.resultsDir], [{ source: 'docker logs', text: state.containerLog }], env.redactor.knownSecrets())",
      'container logs scanned: ${scan.counts.filter((c) => isInside(c.source, logsDir)).length} file(s) in ${CONTAINER_LOGS_DIR}/',
    ])
    expect(finish).toContain('const logsDir = join(env.resultsDir, CONTAINER_LOGS_DIR)')
  })

  test("the prompt guard runs from the first plan check to the last: its hooks around each, stopped before Teardown, halted by a stop's cleanup, its report in the results; a real run's clicks go through the test human's own browser and session", () => {
    const main = code('main.ts')
    const runFull = main.slice(...balancedAfter(main, main.indexOf('async function runFull('), '{', '}'))
    expectInOrder(runFull, [
      'const promptGuard = new PromptGuard(',
      'containerPromptGuardDeps(guardTarget, { redact: (text) => env.redactor.redact(text), log: (line) => env.log.info(line), note: (line) => state.runNotes.push(line) })',
      'state.promptGuard = promptGuard',
      'promptGuard,',
      'const guardHooks = { beforeCheck: (c: CheckRef) => promptGuard.beforeCheck(c.id), afterCheck: (c: CheckRef) => promptGuard.afterCheck(c.id) }',
      'promptGuard.start()',
      'await runChecks(pairBinding ? releasePairChecks(pairBinding, pairService!, retainPair) : PLAN_CHECKS, ctx,',
      'if (dry) record(await dryRunPromptGuardSelfTest(env, ws, tc, ids, promptGuard, state.runNotes))',
      'await promptGuard.stop()',
      'const logsSeed = dry ? await seedDryRunContainerLogs(tc, env.redactor)',
      'await runChecks(FINAL_CHECKS, ctx, { ...options, only: [] })',
    ])
    expect(indicesOf(/\bpromptGuard\.start\(\)/g, main).length).toBe(1)
    expect(indicesOf(/\bnew PromptGuard\(/g, main).length).toBe(1)
    // Only a dry run's target is the stub's browser; a real run's is the test human's.
    expect(runFull).toContain(
      'const guardTarget: PromptGuardTarget = dry\n        ? await dryRunGuardTarget(env, ws, tc, ids)\n        : { container: tc, clock: realClock, ids, browser: sessions?.browser ?? null, human: sessions?.human ?? null }',
    )
    // A stop's cleanup halts it without waiting (the container and the browser are going), after the watchdog's stop.
    const cleanup = main.slice(...balancedAfter(main, main.indexOf('const cleanup = (cause?: StopCause): Promise<void> =>'), '{', '}'))
    expectInOrder(cleanup, ['const watchdogStopped = watchdog.stop()', 'state.promptGuard?.halt()', 'await collectLogs(cause?.memory === true)'])
    expectInOrder(main.slice(main.indexOf('function finish(')), ['promptGuard: state.promptGuard?.report(),', 'memory,', 'writeResults(summary'])
    // Its one agent-director command is the fallback deny, behind the plan's guard, through the checks' helpers (ctx.container).
    const guard = code(join('checks', 'prompt-guard.ts'))
    expect(indicesOf(/agent-director decide --/g, guard).length).toBe(1)
    expect(guard).toContain('return `agent-director decide --instance-id ${q(p.instanceId)} --decision deny --request-token ${q(p.token)} --reason ${q(PROMPT_GUARD_DENY_REASON)}`')
    expect(guard).toContain('const r = await guarded(target, denyScript(p))')
    expect(guard).not.toMatch(/\bspawn\b|\bBun\.|\.docker\b|tmux|\.container\.(sh|exec|writeFile)\(/)
  })

  test('the stopped run\'s note words the container\'s end through describeContainerEnd', () => {
    const main = code('main.ts')
    expect(main).toContain('return `${cause.noteHead}; ${describeContainerEnd(ended.container, containerName)}; ${browser}; the results so far written`')
    expect(main).toContain('state.runNotes.push(stopNote(cause, ended, container.name))')
  })

  test("the browser is bounded: one Chrome with its flags capping memory and renderers, at most two contexts and two pages, a site's own pages closed, every flow's page back on about:blank, a crashed page replaced", () => {
    const driver = code(join('browser', 'driver.ts'))
    expect(driver).toContain('export const MAX_CONTEXTS = 2')
    expect(driver).toContain('export const MAX_PAGES = 2')
    const args = driver.slice(...balancedAfter(driver, driver.indexOf('= [', driver.indexOf('export const CHROME_ARGS')), '[', ']'))
    for (const flag of ["'--disable-dev-shm-usage'", "'--js-flags=--max-old-space-size=1024'", "'--renderer-process-limit=2'"]) expect(args).toContain(flag)
    expect(callArguments(driver, driver.indexOf('chromium.launch('))).toContain('args: [...CHROME_ARGS]')
    // A context (and its page) only below both limits.
    const open = driver.slice(...balancedAfter(driver, driver.indexOf('async openDriver('), '{', '}'))
    expectInOrder(open, ['if (open.contexts >= MAX_CONTEXTS || open.pages >= MAX_PAGES) {', 'throw new Error(', 'this.browser.newContext('])
    // newPage: the driver's one page, and a crashed one's replacement after it is closed.
    expect(indicesOf(/\.newPage\(/g, driver).length).toBe(2)
    expectInOrder(driver.slice(driver.indexOf('private async usablePage(')), ['if (!this.crashed) return this.page', 'await this.page.close()', 'this.page = await this.context.newPage()'])
    expectInOrder(driver, ["context.on('page', (opened) => {", 'if (opened === this.page || this.opening) return', 'void opened.close()'])
    expectInOrder(driver.slice(driver.indexOf('private async flow<T>(')), ['return await work(await this.usablePage())', 'finally {', 'await this.idle()'])
    // Flows run one at a time, in call order: each waits for the one before, and lets the next go only after its page is idle, even on a throw.
    const flow = driver.slice(...balancedAfter(driver, driver.indexOf('private async flow<T>('), '{', '}'))
    expectInOrder(flow, ['const previous = this.flowing', 'this.flowing = new Promise<void>(', 'await previous', 'return await work(await this.usablePage())', 'await this.idle()', 'done()'])
    expect(flow).toMatch(/await this\.idle\(\)\s*\}\s*finally\s*\{\s*done\(\)/)
    expect(driver).toContain('private flowing: Promise<void> = Promise.resolve()')
    // The sign-in idles its page too, signed in or failed; only a code prompt stays open, for the code.
    expectInOrder(driver.slice(...balancedAfter(driver, driver.indexOf('async ensureSignedIn('), '{', '}')), [
      "let outcome: SignInOutcome = 'signed-in'",
      'try {',
      'outcome = await signInWithPassword(',
      'finally {',
      "if (outcome !== 'needs-code') await this.idle()",
    ])
    for (const method of ['installApp(', 'generateAppToken(', 'revokeAppToken(', 'clickMessageButton(', 'listApps(']) {
      const body = driver.slice(...balancedAfter(driver, driver.indexOf(`\n  ${method}`), '{', '}'))
      expect([method, body.trim().startsWith('return this.flow(')]).toEqual([method, true])
    }
    // The workspace launches that one Chrome once, and each account's driver is a context in it.
    const workspace = code(join('runtime', 'workspace.ts'))
    expect(workspace).toContain("(host ??= import('../browser/driver.ts')")
    expect(workspace).toContain('const driver = await (await chrome()).openDriver({ urls, domain, identity, storage, redactor: o.redactor,')
    expect(indicesOf(/\blaunchDriver\b/g, workspace).length).toBe(0)
  })

  test("every RunLock.acquire (main.ts's and maintenance.ts's only) passes a warning sink, so a stale lock's removal is never silent; the maintenance commands take the real lock in the resolved config dir", () => {
    const acquires = runnerSources().flatMap((p) => {
      const text = stripComments(readFileSync(p, 'utf-8'))
      return indicesOf(/\bRunLock\.acquire\(/g, text).map((at) => `${relative(CI_LIVE, p)}: ${splitTopLevel(callArguments(text, at)).join(', ')}`)
    })
    expect(acquires.sort()).toEqual([
      "main.ts: dryRunLockFile(tmpdir(), uid), '/ci-live dry run', nodeLockDeps, warn",
      'main.ts: realRunLockFile(configDir), REAL_LOCK_WHAT, nodeLockDeps, warn',
      'maintenance.ts: realRunLockFile(configDir), REAL_LOCK_WHAT, nodeLockDeps, err',
    ])
    const main = code('main.ts')
    expect(main).toContain('const warn = (warning: string): void => env.log.info(warning)')
    const maintenance = code('maintenance.ts')
    expect(maintenance).toContain('const err = (line: string): void => {\n    process.stderr.write(`${redactor.redact(line)}\\n`)\n  }')
    expectInOrder(maintenance, ['const configDir = resolveConfigDir(process.env, homedir())', 'lock = RunLock.acquire(realRunLockFile(configDir),', "ws = openWorkspace({ repoRoot, runId: String(Math.floor(Date.now() / 1000)), redactor, log }, 'real')"])
    // apps --list|--delete-strays: apps.json is checked before Chrome is launched, and read again after the list, before any delete.
    expectInOrder(maintenance.slice(...balancedAfter(maintenance, maintenance.indexOf('async function appsCommand('), '{', '}')), [
      "const readState = (): AppsState => (action === 'delete-strays' ? appsStateForStrayDeletion(ws.appsFile) : ws.appsFile.load())",
      'readState()',
      'const browser = await ws.browser()',
      'const listed = await browser.listApps()',
      'const state = readState()',
      'await deleteStrayApps({ callManifest: ws.callManifest, appsFile: ws.appsFile, log }, classified)',
    ])
  })

  test('the container is started only after assertSafeRunArgs has passed its argv, with the host home', () => {
    const text = code(join('runtime', 'container-run.ts'))
    const build = text.indexOf('buildRunArgs(')
    const guard = text.indexOf('assertSafeRunArgs(args, homedir())')
    const run = text.indexOf('this.docker.run(args,')
    expect(build).toBeGreaterThan(-1)
    expect([guard > build, run > guard]).toEqual([true, true])
    // Two read-only mounts plus the conditional single validated login file.
    const spec = callArguments(text, build)
    const mounts = text.slice(text.indexOf('const mounts ='), text.indexOf('if (options.codex)'))
    expect(mounts).toContain('{ source: options.tarball, target: CONTAINER_TARBALL, readOnly: true }')
    expect(mounts).toContain('{ source: options.credentialsDir, target: CONTAINER_CREDENTIALS_DIR, readOnly: true }')
    expect(mounts).toContain('...(options.codex ? [{ source: options.codex.source, target: CODEX_LOGIN_TARGET, readOnly: false }] : [])')
    expectInOrder(text.slice(text.indexOf('const mounts =')), [
      'assertSeparateLiveInputs(this.loginHome, mounts.filter(m => m.target !== CODEX_LOGIN_TARGET).map(m => m.source))',
      'if (options.codex) assertLiveCodexMounts(mounts, options.codex.source)', '() => this.assertCodexRetired()',
      'uid.stdout.trim() !== String(process.getuid?.())', 'this.checkTarball(tarball)', 'assertLiveCredentials(credentialsDir, restart)',
      'preflight.push(async () => checkBinds(false))', 'this.checkRestart = () => checkBinds(true)',
      'buildRunArgs({', 'assertSafeRunArgs(args, homedir())', 'this.starting.start(preflight,',
    ])
    expect(spec).toContain('codex: options.codex !== undefined')
    expectInOrder(text.slice(run), ['if (options.codex) {', 'const id = r.stdout.trim()',
      'if (r.timedOut || !/^[0-9a-f]{64}$/.test(id)) {', "this.guidedFailures.login('container-verification')",
      'options.codex.fail()', 'this.guided = { id, mounts, login: options.codex }', 'await this.verifyGuided()'])
    expect([spec.includes('mounts,'), spec.includes('/test-results')]).toEqual([true, false])
    expect(text.includes('new DockerCli(spawn, minimalChildEnv(process.env))')).toBe(true)
    expect(runnerSources().filter((p) => /\bbuildRunArgs\(/.test(stripComments(readFileSync(p, 'utf-8')))).map((p) => relative(CI_LIVE, p)).sort()).toEqual([
      join('lib', 'docker.ts'),
      join('runtime', 'container-run.ts'),
    ])
  })

  test('ContainerRun reads the boot record and finds the agent-director binary only through the tested lib functions', () => {
    const text = code(join('runtime', 'container-run.ts'))
    expect(text).toContain('return parseBootDone(r.code, r.stdout)')
    expect(text).toContain('bootReached(await this.lastBoot(), n)')
    expect(text).toContain('const problem = bootProblem(done, n)')
    // The binary: only through selectAgentDirectorBinary, given the option's path, the host home and the child PATH, once in the runner.
    const selections = runnerSources().flatMap((p) => {
      const t = stripComments(readFileSync(p, 'utf-8'))
      return ['selectAgentDirectorBinary', 'checkGivenAgentDirectorBinary', 'hostAgentDirectorBinary'].flatMap((fn) => callsOf(t, fn).map((at) => `${relative(CI_LIVE, p)}: ${fn}(${callArguments(t, at)})`))
    })
    expect(selections.filter((s) => !s.startsWith(`${join('lib', 'agent-director-binary.ts')}: `))).toEqual([
      `${join('runtime', 'container-run.ts')}: selectAgentDirectorBinary(this.givenAgentDirectorBinary, homedir(), minimalChildEnv(process.env).PATH)`,
    ])
    // No second copy of the parsing or the search: no boot-record regex, no direct file-system probe.
    expect([/\(\\d\+\) \(\[a-z-\]\+\)/.test(text), /\b(accessSync|realpathSync|statSync)\b/.test(text)]).toEqual([false, false])
  })

  test("the selected binary's path is only read and copied into a fresh temp dir under tmpdir(), the build's named context, removed through removeStage in a finally; it reaches no spawn, host argv or docker argv", () => {
    const text = code(join('runtime', 'container-run.ts'))
    // The option's path is set by parseArgs and reaches only ContainerRun's constructor, which keeps it for the selection.
    /** Every line of the runner's sources holding a match of `re`, as `<file>: <line>`. */
    const linesIn = (re: RegExp) =>
      runnerSources()
        .flatMap((p) => {
          const t = stripComments(readFileSync(p, 'utf-8'))
          return indicesOf(re, t).map((at) => `${relative(CI_LIVE, p)}: ${t.slice(t.lastIndexOf('\n', at) + 1, t.indexOf('\n', at)).trim()}`)
        })
        .sort()
    expect(linesIn(/\boptions\.agentDirectorBinary\b/g)).toEqual([
      `${join('lib', 'args.ts')}: options.agentDirectorBinary = value`,
      `${join('lib', 'args.ts')}: || options.only.length || options.keepContainer || options.clean || options.agentDirectorBinary)) throw new UsageError('--release-pair requires the complete real retained-evidence profile')`,
      'main.ts: const container = new ContainerRun(bunSpawn, env.log, env.runId, REPO_ROOT, env.options.agentDirectorBinary, loginHome)',
    ])
    expect([...text.matchAll(/\bgivenAgentDirectorBinary\b[^\n]*/g)].map((m) => m[0])).toEqual([
      'givenAgentDirectorBinary?: string,',
      'givenAgentDirectorBinary, homedir(), minimalChildEnv(process.env).PATH)',
      'givenAgentDirectorBinary ?? selected.path, selected.path])',
    ])
    // The selection runs twice: main.ts's precondition (its answer dropped) and buildImage's, which stages it.
    expect(linesIn(/\.agentDirectorBinary\(\)/g)).toEqual(['main.ts: if (!pairBinding) container.agentDirectorBinary()', `${join('runtime', 'container-run.ts')}: const binary = this.agentDirectorBinary()`])
    // buildImage: select, a fresh temp dir under the OS temp dir (kept for removeStage), the copy and its mode, the build, and the dir's removal in the finally.
    const build = text.slice(...balancedAfter(text, text.indexOf('async buildImage('), '{', '}'))
    expectInOrder(build, [
      'const binary = this.agentDirectorBinary()',
      'const staged = mkdtempSync(join(tmpdir(), `cscb-ci-live-ad-${this.runId}-`))',
      'this.stageDir = staged',
      'try {',
      'assertLiveBuildInputs(this.loginHome, [this.repoRoot, binary.path, staged])',
      'const context = stageLiveBuildContext(this.repoRoot, staged, this.loginHome)',
      "const agentDirectorDir = join(staged, 'agent-director-bin')",
      'mkdirSync(agentDirectorDir, { mode: 0o700 })',
      "copyFileSync(binary.path, join(agentDirectorDir, 'agent-director'))",
      "chmodSync(join(agentDirectorDir, 'agent-director'), 0o755)",
      'buildImageArgs({ repoRoot: context, uid, gid, agentDirectorDir, loginHome: this.loginHome })',
      'finally {',
    ])
    expect(build.slice(...balancedAfter(build, build.indexOf('finally {'), '{', '}')).trim()).toBe('this.removeStage()')
    // Every line naming the binary or the staged dir: the path is read by the copy and logged, nothing else.
    const linesWith = (re: RegExp) => build.split('\n').filter((l) => re.test(l)).map((l) => l.trim())
    expect(linesWith(/\bbinary\b/)).toEqual([
      'const binary = this.agentDirectorBinary()',
      'assertLiveBuildInputs(this.loginHome, [this.repoRoot, binary.path, staged])',
      "copyFileSync(binary.path, join(agentDirectorDir, 'agent-director'))",
      "const how = binary.source === 'given' ? `given with ${AGENT_DIRECTOR_BINARY_OPTION}` : `found on this host (none was given with ${AGENT_DIRECTOR_BINARY_OPTION})`",
      'this.log.info(`container: building the live image with the agent-director binary ${binary.path}, ${how}`)',
    ])
    expect(linesWith(/\bstaged\b/)).toEqual([
      'const staged = mkdtempSync(join(tmpdir(), `cscb-ci-live-ad-${this.runId}-`))',
      'this.stageDir = staged',
      'assertLiveBuildInputs(this.loginHome, [this.repoRoot, binary.path, staged])',
      'const context = stageLiveBuildContext(this.repoRoot, staged, this.loginHome)',
      "const agentDirectorDir = join(staged, 'agent-director-bin')",
    ])
    // The file system: these four calls only, and the two temp dirs (the pack's, the binary's) are fresh ones under tmpdir().
    expect(text).toMatch(/^import \{ chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync \} from 'node:fs'$/m)
    expect(indicesOf(/from 'node:fs|from 'fs/g, text).length).toBe(1)
    expect(callsOf(text, 'mkdtempSync').map((at) => callArguments(text, at))).toEqual(['join(tmpdir(), `cscb-ci-live-pack-${this.runId}-`)', 'join(tmpdir(), `cscb-ci-live-ad-${this.runId}-`)', 'join(tmpdir(), `cscb-ci-live-pair-${this.runId}-`)', 'join(tmpdir(), `cscb-ci-live-probe-${this.runId}-`)'])
    expect([callsOf(text, 'copyFileSync').length, callsOf(text, 'chmodSync').length]).toEqual([1, 1])
    // No spawn, host argv or docker argv names the binary; the staged dir only as buildImageArgs' named context.
    const spawned = indicesOf(/\bthis\.(host|spawn|docker\.run)\(/g, text).map((at) => callArguments(text, at).replace(/\s+/g, ' ').trim())
    expect(spawned.filter((args) => /\bbinary\b|AgentDirectorBinary|\bselected\b/.test(args))).toEqual([])
    expect(spawned.filter((args) => /\bagentDirectorDir\b/.test(args))).toEqual(['buildImageArgs({ repoRoot: context, uid, gid, agentDirectorDir, loginHome: this.loginHome }), { timeoutMs: 600_000, cwd: this.repoRoot }'])
  })

  test("the staged binary's temp dir is removed only by removeStage, once: buildImage's finally and the run's one cleanup (a signal's or the memory watchdog's stop mid-build) call it", () => {
    const text = code(join('runtime', 'container-run.ts'))
    // The field: null until buildImage's mkdtempSync, set on the very next line (before the try), and cleared only by removeStage.
    const build = text.slice(...balancedAfter(text, text.indexOf('async buildImage('), '{', '}'))
    expect(build).toMatch(/^\s*const staged = mkdtempSync\(join\(tmpdir\(\), `cscb-ci-live-ad-\$\{this\.runId\}-`\)\)\n\s*this\.stageDir = staged\n\s*try \{$/m)
    expect([...text.matchAll(/^.*\bstageDir\b.*$/gm)].map((m) => m[0].trim())).toEqual([
      'private stageDir: string | null = null',
      'this.stageDir = staged',
      'this.stageDir = staged',
      'if (this.stageDir === null) return',
      'rmSync(this.stageDir, { recursive: true, force: true })',
      'this.stageDir = null',
    ])
    // removeStage: nothing once the dir is gone (or was never made); else the dir removed, then forgotten, so a second call does nothing.
    const remove = text.slice(...balancedAfter(text, text.indexOf('removeStage(): void {'), '{', '}'))
    expect(remove.split('\n').map((l) => l.trim()).filter(Boolean)).toEqual([
      'if (this.stageDir === null) return',
      'rmSync(this.stageDir, { recursive: true, force: true })',
      'this.stageDir = null',
    ])
    // Both the failure path and run cleanup use the captured directory identity.
    const pack = text.slice(...balancedAfter(text, text.indexOf('async pack()'), '{', '}'))
    expectInOrder(pack, ['const parent = packDirectory(dir)', 'const remove = () => {', 'packDirectory(dir, parent)',
      'rmSync(dir, { recursive: true, force: true })', 'return { tarball, remove, version, commit }', 'try { remove() }'])
    expect(callsOf(text, 'rmSync').map((at) => callArguments(text, at))).toEqual(['dir, { recursive: true, force: true }', 'this.probeDir, { recursive: true, force: true }', 'this.stageDir, { recursive: true, force: true }'])
    // Its callers: buildImage's finally and runFull's cleanup, once each.
    const callers = runnerSources()
      .flatMap((p) => {
        const t = stripComments(readFileSync(p, 'utf-8'))
        return indicesOf(/\bremoveStage\(/g, t).map((at) => `${relative(CI_LIVE, p)}: ${t.slice(t.lastIndexOf('\n', at) + 1, t.indexOf('\n', at)).trim()}`)
      })
      .sort()
    expect(callers).toEqual(['main.ts: container.removeStage()', `${join('runtime', 'container-run.ts')}: removeStage(): void {`, `${join('runtime', 'container-run.ts')}: this.removeStage()`, `${join('runtime', 'container-run.ts')}: } finally { this.removeStage() }`].sort())
    // runFull's cleanup: in its try, on the line after the packed dir's removal.
    const main = code('main.ts')
    const runFull = main.slice(...balancedAfter(main, main.indexOf('async function runFull('), '{', '}'))
    const cleanup = runFull.slice(...balancedAfter(runFull, runFull.indexOf('const cleanup = (cause?: StopCause): Promise<void> =>'), '{', '}'))
    const cleanupTry = cleanup.slice(...balancedAfter(cleanup, cleanup.indexOf('try {'), '{', '}'))
    expect(indicesOf(/\bstate\.packed\?\.remove\(/g, runFull)).toHaveLength(1)
    expect(cleanupTry).toMatch(/\n\s*state\.packed\?\.remove\(\)\n\s*container\.removeStage\(\)\n/)

    // That cleanup is the run's only one, the one setActive hands the stop path (a signal's stopRun and the memory watchdog's abort run it).
    expect(indicesOf(/\bconst cleanup = /g, runFull).length).toBe(1)
    expect(objectProperties(runFull.slice(runFull.indexOf('{', runFull.indexOf('signals.setActive(')))).get('cleanup')).toBe('cleanup')
  })

  test('Check 25 validates staged D before moving its credentials into the live mount', () => {
    const main = code('main.ts')
    const moveD = main.slice(...balancedAfter(main, main.indexOf('moveDIntoMount()'), '{', '}'))
    expectInOrder(moveD, ["const staged = hostCredentialsFile(paths, 'd')", 'assertPersonaFile(staged)', "store.move(staged, mountedCredentialsFile(paths, 'd'))"])
  })

  test("a dry run's secret store gets no environment, the dry-run flag and the real config dir to refuse", () => {
    const text = code(join('runtime', 'workspace.ts'))
    expectInOrder(text, ['paths: livePathsIn(realConfigDir), env: process.env', 'store.assertLayoutPrivate()', 'store.ensureConfigDir()', 'store.readLiveConfig()'])
    const main = code('main.ts')
    expectInOrder(main.slice(main.indexOf('async function runFull(')), [
      'if (dry) assertSeparateLiveInputs(loginHome, [ws.store.paths.configDir])', 'ws.store.hasPassword()', 'await provision(env, ws)',
    ])
    const stores = callsOf(text, 'SecretStore').map((at) => callArguments(text, at))
    const dry = stores.filter((args) => /dryRun: true/.test(args))
    expect(dry.length).toBe(1)
    expect(dry[0]).toMatch(/\benv: \{\}/)
    expect(dry[0]).toMatch(/\brealConfigDir\b/)
  })

  test('FlowError is one class: lib/browser-types.ts declares it, browser/common.ts re-exports that class, and every flow throws it from there', () => {
    // sign-in-code.ts catches `instanceof FlowError` from lib/browser-types.ts: a second class of that name would slip past it.
    const declaring = runnerSources().filter((p) => /\bclass\s+FlowError\b|\bFlowError\s*=/.test(stripComments(readFileSync(p, 'utf-8'))))
    expect(declaring.map((p) => relative(CI_LIVE, p))).toEqual([join('lib', 'browser-types.ts')])
    expect(code(join('lib', 'browser-types.ts'))).toMatch(/^export class FlowError extends Error \{$/m)
    const common = code(join('browser', 'common.ts'))
    expect([common.match(/^import \{ FlowError \} from '\.\.\/lib\/browser-types\.ts'$/gm)?.length, common.match(/^export \{ FlowError \}$/gm)?.length]).toEqual([1, 1])
    // No flow imports a FlowError from anywhere else, or renames one on import.
    const imports = runnerSources().flatMap((p) =>
      [...stripComments(readFileSync(p, 'utf-8')).matchAll(/^import (?:type )?\{([^}]*)\} from '([^']+)'$/gm)]
        .filter((m) => /\bFlowError\b/.test(m[1] as string))
        .map((m) => `${relative(CI_LIVE, p)} <- ${m[2]}${/\bFlowError\s+as\b/.test(m[1] as string) ? ' (renamed)' : ''}`),
    )
    expect(imports.sort()).toEqual([
      `${join('browser', 'app-token.flow.ts')} <- ./common.ts`,
      `${join('browser', 'apps-list.flow.ts')} <- ./common.ts`,
      `${join('browser', 'common.ts')} <- ../lib/browser-types.ts`,
      `${join('browser', 'install.flow.ts')} <- ./common.ts`,
      `${join('browser', 'login.flow.ts')} <- ./common.ts`,
      `${join('browser', 'message.flow.ts')} <- ./common.ts`,
      `${join('lib', 'sign-in-code.ts')} <- ./browser-types.ts`,
    ])
  })

  test("each account's sign-in answers an emailed code from the mailbox with its own email: the test human's live.json test email, the second user's second_user email", () => {
    const text = code(join('runtime', 'workspace.ts'))
    const answer = objectProperties(onlyCallArguments(text, 'answerSignInCodeFromMailbox'))
    expect([answer.get('openMailbox'), answer.get('testEmail'), answer.get('submitCode')]).toEqual(['mailbox.open', 'mailbox.testEmail', '(code) => driver.submitSignInCode(code)'])
    const humanMailbox = objectProperties(text.slice(text.indexOf('const humanMailbox =')))
    expect([humanMailbox.get('open'), humanMailbox.get('testEmail')]).toEqual(['openMailbox', 'live.testEmail'])
    const secondMailbox = objectProperties(text.slice(text.indexOf('const secondMailbox =')))
    expect([secondMailbox.get('open'), secondMailbox.get('testEmail')]).toEqual(['openMailbox', 'cfg.email'])
    expectInOrder(text, ["o.redactor.addSecret(password, 'slack-password')", 'store.seedDryRun({'])
    // The two calls of launch (not its declaration): who signs in, and the mailbox the code is read from.
    const launches = callsOf(text, 'launch')
      .map((at) => splitTopLevel(callArguments(text, at)))
      .filter((args) => args[0] === 'o')
    expect(launches.map((args) => [args[1], args[5], args.at(-1)])).toEqual([
      ["'human'", '() => ({ email: live.testEmail, password: store.readPassword() })', 'humanMailbox'],
      ["'second'", '() => ({ email: cfg.email, password: store.readSecondPassword(cfg) })', 'secondMailbox'],
    ])
  })

  test("login answers an emailed code from the mailbox with the signing-in account's email first, and asks on the terminal only after", () => {
    const text = code('main.ts')
    const login = text.slice(...balancedAfter(text, text.indexOf('async function runLogin('), '{', '}'))
    expect(login.replace(/\s+/g, ' ')).toContain("const identity = who === 'second' && second " +
      '? () => ({ email, password: store.readSecondPassword(second) }) : () => ({ email, password: store.readPassword() })')
    expect(objectProperties(onlyCallArguments(login, 'launchDriver')).get('identity')).toBe('identity')
    expect(login).toContain("const email = who === 'second' && second ? second.email : ws.live.testEmail")
    const answer = objectProperties(onlyCallArguments(login, 'answerSignInCodeFromMailbox'))
    expect([answer.get('openMailbox'), answer.get('testEmail'), answer.get('submitCode')]).toEqual(['ws.openMailbox', 'email', '(code) => signIn.submitSignInCode(code)'])
    expectInOrder(login, ['const attemptStartedAt = realClock.now()', 'await signIn.ensureSignedIn()', 'answerSignInCodeFromMailbox(', 'promptHidden('])
  })

  test('an account with no password asks for an emailed code on the email sign-in page; one with a password signs in with it', () => {
    const driver = code(join('browser', 'driver.ts'))
    const signIn = driver.slice(...balancedAfter(driver, driver.indexOf('async ensureSignedIn('), '{', '}'))
    expect(indicesOf(/\bthis\.o\.identity\(/g, signIn)).toHaveLength(1)
    expectInOrder(signIn, ["if (await this.adoptSessionToken()) return 'signed-in'", 'const { email, password } = this.o.identity()',
      "this.o.redactor.addSecret(password, 'slack-password')",
      'if (password === null) outcome = await signInWithEmailedCode(await this.usablePage(), this.o.urls, this.o.domain, email)',
      'else outcome = await signInWithPassword(await this.usablePage(), this.o.urls, this.o.domain, email, password)'])
    const flow = code(join('browser', 'login.flow.ts'))
    const emailed = flow.slice(...balancedAfter(flow, flow.indexOf('export async function signInWithEmailedCode('), '{', '}'))
    expectInOrder(emailed, ['gotoWithRetry(page, urls.codeSignIn(domain))', 'emailField.fill(email)', 'submit.click()', 'captcha:', "if (state === 'captcha') {", 'throw new NotRunnableError(', 'return outcomeAfterSubmit(page)'])
    // A captcha is never answered: no flow clicks or types into the reCAPTCHA frame.
    expect(flow).not.toMatch(/recaptcha[^\n]*\.(click|fill|check|type)\(/i)
    expect(code(join('lib', 'slack-urls.ts'))).toContain('codeSignIn: (domain) => `https://${domain}.slack.com/`')
  })

  test("the workspace registers the second account's address with the redactor in every addressForms form, and the test email as it is, before any sign-in", () => {
    const text = code(join('runtime', 'workspace.ts'))
    expect(text).toMatch(/^import \{[^}]*\baddressForms\b[^}]*\} from '\.\.\/lib\/mailbox\.ts'$/m)
    const open = text.slice(...balancedAfter(text, text.indexOf('export function openWorkspace('), '{', '}'))
    const registered = open.split('\n').map((l) => l.trim()).filter((l) => /\baddSecret\(/.test(l) && /\blive\./.test(l))
    expect(registered).toEqual([
      'o.redactor.addSecret(live.testEmail)',
      'if (live.secondUser) for (const form of addressForms(live.secondUser.email)) o.redactor.addSecret(form)',
    ])
    // In openWorkspace's own body, before the workspace it returns can launch either account.
    expectInOrder(open, ['const live = store.readLiveConfig()', ...registered, 'return {', "launch(o, 'human'", "launch(o, 'second'"])
  })

  test("mailbox registers both accounts' addresses in every addressForms form (the second's when live.json names one) before it reads the mailbox; a live.json it cannot read registers none and the run goes on", () => {
    const text = code('main.ts')
    expect(text).toMatch(/^import \{[^}]*\baddressForms\b[^}]*\} from '\.\/lib\/mailbox\.ts'$/m)
    const mailbox = text.slice(...balancedAfter(text, text.indexOf('async function runMailbox('), '{', '}')).replace(/\s+/g, ' ')
    expect(mailbox).toContain(
      'try { const live = store.readLiveConfig() for (const form of addressForms(live.testEmail)) redactor.addSecret(form) if (live.secondUser) for (const form of addressForms(live.secondUser.email)) redactor.addSecret(form) } catch { } const config = store.readMailbox()',
    )
    expect((mailbox.match(/\baddressForms\(/g) ?? []).length).toBe(2)
    expectInOrder(mailbox, ['addressForms(live.secondUser.email)', 'const config = store.readMailbox()', 'await client.listMessages()'])
  })

  test('a second account whose emailed code the mailbox did not give skips Checks 14, 16 and 20 with one fixed reason naming mailbox.json and login --second (a plain literal: no address), and the reason reaches their rows', () => {
    const text = code('main.ts')
    const start = text.indexOf('async function openSessions(')
    const sessions = text.slice(...balancedAfter(text, text.indexOf('}> {', start) + 2, '{', '}'))
    const assigned = [...sessions.matchAll(/\bsecondSkip = /g)].map((m) => /^'(?:[^'\\\n]|\\.)*'/.exec(sessions.slice(m.index! + m[0].length))?.[0] ?? null)
    expect(assigned).toEqual(["'second account needs a sign-in code the test mailbox (mailbox.json) did not give: check its mail is forwarded there, or run login --second'"])
    expectInOrder(sessions, [
      'const sb = await ws.secondBrowser()',
      "if (!(err instanceof SignInCodeNeededError && err.who === 'second')) throw err",
      'secondSkip = ',
      'log.info(`session: ${secondSkip}; Checks 14, 16 and 20 are skipped`)',
    ])
    expect(text).toContain("const needReasons = sessions?.secondSkip ? { 'second-user': sessions.secondSkip } : undefined")
  })
})

// ---------------------------------------------------------------------------
// What the runner loads from outside ci-live/ (source audit)
// ---------------------------------------------------------------------------

const SRC = join(import.meta.dir, '..', 'src')

/**
 * The only external modules a runner file may import: the import-free text
 * modules the checks build their expected texts from (the reload preview's
 * retired clauses and the start summary's ending). Any other `src/` module
 * would load the Slack SDKs, the agent-director client or `bun:sqlite` into
 * the host runner, and `ci-live/tsconfig.json` would typecheck it. The shared
 * non-reclaimable memory calculation is also allowed and must stay import-free.
 */
const CI_LIVE_EXTERNAL_MODULES: readonly string[] = [
  'src/reload-preview-clauses.ts',
  'src/startup-summary-ending.ts',
  'scripts/non-reclaimable-memory.ts',
]

/** The packages a runner file may import: node builtins and ci-live's own dependency, playwright-core. */
const CI_LIVE_PACKAGES = /^(?:node:.+|playwright-core)$/

/**
 * Every module load in `source` (a TypeScript file, parsed, so a string or
 * comment naming a module is not a load), as its specifier: a static import
 * (type-only and side-effect only included: the runner's typecheck follows
 * them too), an `export … from`, `import x = require`, an `import('…')` type,
 * a dynamic `import()` or a `require()`, and a `/// <reference path="…">` or
 * `types="…"` directive (the typecheck follows those too), directives first.
 * A load not given one string literal is `null`: the audit cannot tell what
 * it loads.
 */
function moduleLoads(source: string): (string | null)[] {
  const file = ts.createSourceFile('audit.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const loads: (string | null)[] = [...file.referencedFiles, ...file.typeReferenceDirectives].map((d) => d.fileName)
  const text = (node: ts.Node | undefined): string | null => (node !== undefined && ts.isStringLiteralLike(node) ? node.text : null)
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)) loads.push(text(node.moduleSpecifier))
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) loads.push(text(node.moduleReference.expression))
    else if (ts.isImportTypeNode(node)) loads.push(ts.isLiteralTypeNode(node.argument) ? text(node.argument.literal) : null)
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      loads.push(node.arguments.length === 1 ? text(node.arguments[0]) : null)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return loads
}

/**
 * What is wrong with the runner's loads, `files` being each runner file's
 * source by its path under `ci-live/`: a load the audit cannot follow; a
 * package other than `CI_LIVE_PACKAGES`; a relative or absolute path that
 * leaves `ci-live/` and is not exactly one of `CI_LIVE_EXTERNAL_MODULES` (another
 * external module, the same one named without its `.ts`, or a route through
 * `tests/` or elsewhere); and, so the rule is not vacuous, a module of
 * `CI_LIVE_EXTERNAL_MODULES` no runner file imports. Empty when the loads are as
 * the rule says.
 */
function ciLiveLoadProblems(files: ReadonlyMap<string, string>): string[] {
  const problems: string[] = []
  const imported = new Set<string>()
  for (const [rel, source] of files) {
    for (const specifier of moduleLoads(source)) {
      if (specifier === null) {
        problems.push(`${rel}: a module load the audit cannot follow`)
        continue
      }
      if (!specifier.startsWith('.') && !isAbsolute(specifier)) {
        if (!CI_LIVE_PACKAGES.test(specifier)) problems.push(`${rel}: imports the package ${specifier}`)
        continue
      }
      const target = resolve(CI_LIVE, dirname(rel), specifier)
      const inside = relative(CI_LIVE, target)
      if (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) continue
      const module = CI_LIVE_EXTERNAL_MODULES.find((m) => target === resolve(CI_LIVE, '..', m))
      if (module === undefined) problems.push(`${rel}: imports ${specifier}, outside ci-live/ and none of the allowed import-free modules`)
      else imported.add(module)
    }
  }
  for (const m of CI_LIVE_EXTERNAL_MODULES) if (!imported.has(m)) problems.push(`no runner file imports ${m}`)
  return problems
}

/** Every runner file's source (`runnerSources`) by its path under `ci-live/`. */
function runnerFiles(): Map<string, string> {
  return new Map(runnerSources().map((p) => [relative(CI_LIVE, p), readFileSync(p, 'utf-8')]))
}

/** The runner's files with `line` added at the end of the one at `rel` (which must exist), or at its start with `first`. */
function withLine(rel: string, line: string, first = false): Map<string, string> {
  const files = runnerFiles()
  expect(files.has(rel)).toBe(true)
  files.set(rel, first ? `${line}\n${files.get(rel)}` : `${files.get(rel)}\n${line}\n`)
  return files
}

const HELPERS_TS = join('checks', 'helpers.ts')

describe("the runner's loads from outside ci-live/ (source audit)", () => {
  test('moduleLoads finds every form of load, and none in a string or comment', () => {
    const source = [
      '/// <reference path="./m.ts" />',
      '/// <reference types="n" />',
      '/// <reference lib="dom" />',
      "import { a } from './a.ts'",
      "import type { B } from './b.ts'",
      "import './c.ts'",
      "export { d } from './d.ts'",
      "export * from './e.ts'",
      "import f = require('./f.ts')",
      "type G = import('./g.ts').G",
      "const h = await import('./h.ts')",
      "const i = require('./i.ts')",
      'const j = await import(path)',
      "// import { k } from './k.ts'",
      "const l = \"await import('./l.ts')\"",
      'export { a }',
      // After a statement a reference is a plain comment: the typecheck does not follow it.
      '/// <reference path="./o.ts" />',
    ].join('\n')
    expect(moduleLoads(source)).toEqual(['./m.ts', 'n', './a.ts', './b.ts', './c.ts', './d.ts', './e.ts', './f.ts', './g.ts', './h.ts', './i.ts', null])
  })

  test("the runner imports from outside ci-live/ only the two src/ text modules and the shared memory calculation (each import-free and imported by a runner file), and packages only node builtins and playwright-core", () => {
    expect(ciLiveLoadProblems(runnerFiles())).toEqual([])
  })

  /** The problem for a load of `specifier` that leaves ci-live/ and is none of the import-free modules. */
  const outside = (specifier: string): string => `imports ${specifier}, outside ci-live/ and none of the allowed import-free modules`

  const flagged: [label: string, rel: string, line: string, problem: string][] = [
    ['a named import of another src/ module', HELPERS_TS, "import { startupSummaryLine } from '../../src/session-manager.ts'", outside('../../src/session-manager.ts')],
    ['a type-only import of another src/ module', join('checks', 'list.ts'), "import type { ReloadPlan } from '../../src/reload-plan.ts'", outside('../../src/reload-plan.ts')],
    ['a re-export from another src/ module', join('checks', 'lifecycle-checks.ts'), "export { removedLine } from '../../src/reload-plan.ts'", outside('../../src/reload-plan.ts')],
    ['a side-effect import of another src/ module', join('lib', 'host-state.ts'), "import '../../src/config.ts'", outside('../../src/config.ts')],
    ['a dynamic import of another src/ module, from ci-live/ itself', 'main.ts', "const sm = await import('../src/session-manager.ts')", outside('../src/session-manager.ts')],
    ['a require of another src/ module', join('lib', 'proc.ts'), "const rp = require('../../src/reload-plan.ts')", outside('../../src/reload-plan.ts')],
    ['an import(…) type of another src/ module', HELPERS_TS, "type Counts = import('../../src/session-manager.ts').StartupSummaryCounts", outside('../../src/session-manager.ts')],
    ['an allowed module named without its .ts', HELPERS_TS, "import { DESTRUCTIVE_PREFIX as P } from '../../src/reload-preview-clauses'", outside('../../src/reload-preview-clauses')],
    ['another scripts/ module', HELPERS_TS, "import { nonReclaimableMemoryBytes } from '../../scripts/ci-run.ts'", outside('../../scripts/ci-run.ts')],
    ['the shared memory module named without its .ts', HELPERS_TS, "import { nonReclaimableMemoryBytes } from '../../scripts/non-reclaimable-memory'", outside('../../scripts/non-reclaimable-memory')],
    ['a route to src/ through tests/', HELPERS_TS, "import { stripComments } from '../../tests/test-helpers/source-audit.ts'", outside('../../tests/test-helpers/source-audit.ts')],
    ['an absolute path into src/', HELPERS_TS, `import { x } from '${join(SRC, 'reload-plan.ts')}'`, outside(join(SRC, 'reload-plan.ts'))],
    ['a dynamic import the audit cannot follow', 'main.ts', 'const m = await import(modulePath)', 'a module load the audit cannot follow'],
    ['the agent-director client package', HELPERS_TS, "import { Client } from 'agent-director'", 'imports the package agent-director'],
    ['a Slack SDK package', HELPERS_TS, "import { WebClient } from '@slack/web-api'", 'imports the package @slack/web-api'],
    ['bun:sqlite', join('lib', 'host-state.ts'), "import { Database } from 'bun:sqlite'", 'imports the package bun:sqlite'],
  ]

  test.each(flagged)('refuses %s', (_label, rel, line, problem) => {
    expect(ciLiveLoadProblems(withLine(rel, line))).toEqual([`${rel}: ${problem}`])
  })

  // A reference directive is one only before the file's first statement, so it is planted at the start.
  test.each<[label: string, line: string, problem: string]>([
    ['a /// <reference path> to another src/ module', '/// <reference path="../../src/session-manager.ts" />', outside('../../src/session-manager.ts')],
    ['a /// <reference types> naming a package', '/// <reference types="bun-types" />', 'imports the package bun-types'],
  ])('refuses %s', (_label, line, problem) => {
    expect(ciLiveLoadProblems(withLine(HELPERS_TS, line, true))).toEqual([`${HELPERS_TS}: ${problem}`])
  })

  test.each(CI_LIVE_EXTERNAL_MODULES.map((m) => [m]))('refuses a runner that no longer imports %s (the positive control)', (m) => {
    const files = runnerFiles()
    const importers = [...files].filter(([, source]) => moduleLoads(source).some((s) => s !== null && s.endsWith(`/${m}`)))
    expect(importers.length).toBeGreaterThan(0)
    for (const [rel, source] of importers) files.set(rel, planted(source, new RegExp(`^import [^\\n]*/${escapeRegExp(m)}'\\n`, 'gm'), ''))
    expect(ciLiveLoadProblems(files)).toEqual([`no runner file imports ${m}`])
  })

  test('allows a second runner file importing an import-free module, and text naming another src/ module in a string or comment', () => {
    const lifecycle = join('checks', 'lifecycle-checks.ts')
    expect(ciLiveLoadProblems(withLine(lifecycle, "import { REMOVED_RETIRED_CLAUSE as R } from '../../src/reload-preview-clauses.ts'"))).toEqual([])
    expect(ciLiveLoadProblems(withLine(lifecycle, "import { nonReclaimableMemoryBytes as memory } from '../../scripts/non-reclaimable-memory.ts'"))).toEqual([])
    expect(ciLiveLoadProblems(withLine(lifecycle, "// import { removedLine } from '../../src/reload-plan.ts'\nconst why = \"await import('../../src/session-manager.ts')\""))).toEqual([])
  })

  test.each(CI_LIVE_EXTERNAL_MODULES.map((m) => [m]))('%s imports nothing', (m) => {
    expect(moduleLoads(readFileSync(resolve(CI_LIVE, '..', m), 'utf-8'))).toEqual([])
  })

  test.each([
    ['a named import', "import { join } from 'node:path'", ['node:path']],
    ['a type-only import', "import type { ReloadPlan } from './reload-plan.ts'", ['./reload-plan.ts']],
    ['a re-export', "export * from './session-manager.ts'", ['./session-manager.ts']],
    ['a dynamic import', "const c = await import('./config.ts')", ['./config.ts']],
    ['a require', "const c = require('../src/config.ts')", ['../src/config.ts']],
    ['an import type', "type C = import('../src/config.ts').Config", ['../src/config.ts']],
  ] as const)('refuses %s added to an import-free module', (_label, line, loads) => {
    for (const m of CI_LIVE_EXTERNAL_MODULES) expect(moduleLoads(`${readFileSync(resolve(CI_LIVE, '..', m), 'utf-8')}\n${line}\n`)).toEqual([...loads])
  })
})

// ---------------------------------------------------------------------------
// The /ci images (source audit of docker/ and the /ci and /ci-live skills)
// ---------------------------------------------------------------------------

const REPO = join(import.meta.dir, '..')
const BASE_DOCKERFILE = join('docker', 'Dockerfile.test.base')
const CI_SKILL = join('.claude', 'skills', 'ci', 'SKILL.md')
/** The /ci base-build step: the skill's base-build commands, moved. */
const CI_BASE_BUILD_STEP = join('scripts', 'ci-base-build.sh')
const CI_LIVE_SKILL = join('.claude', 'skills', 'ci-live', 'SKILL.md')

/** The base's one named build context: the directory holding the release's install.sh. */
const INSTALL_CONTEXT = 'agent-director-install'

/** Where `bun add -g` puts the base's global agent-director client (bun's global layout under root's HOME). */
const GLOBAL_CLIENT_DIR = '/root/.bun/install/global/node_modules/agent-director'

/** The base's one package install: the global agent-director client from npm at exactly the release's version. */
const GLOBAL_CLIENT_INSTALL = 'bun add -g --ignore-scripts "agent-director@${AD_CLIENT_VERSION}"'
const KIT_CLIENT_INSTALL = 'bun add -g --ignore-scripts "${CLIENT_TGZ}"'

/** The release pins the base checks downloads against. */
const RELEASE_SHA256_ARGS = ['AD_SHA256', 'AD_ADMIN_SHA256', 'AD_INSTALL_SH_SHA256', 'AD_CLIENT_TGZ_SHA256'] as const

/** A 40-hex commit standing alone (not part of a longer hex string such as a SHA-256). */
const COMMIT_RE = /(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g

/** A statement that copies, moves, unpacks, links or removes files: what swapping a client is made of. */
const FILE_WRITE = /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:cp|mv|rm|tar|ln|rsync|install|unzip)\s/

/** A statement that runs a package manager's install (an error text naming one does not). */
const PACKAGE_MANAGER_RUN = /^(?:if\s+!?\s*)?\(?\s*(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:npm|npx|pnpm|yarn|bun\s+(?:add|install|link|remove|pm))\s/

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function repoFile(rel: string): string {
  return readFileSync(join(REPO, rel), 'utf-8')
}

/** The agent-director version package.json pins. */
function packageAdPin(): string {
  return JSON.parse(repoFile('package.json')).dependencies['agent-director']
}

/** A Dockerfile's instructions: comment and blank lines dropped, continuation lines joined. */
function dockerInstructions(rel: string): string[] {
  return instructionsOf(repoFile(rel))
}

/** The instructions of a Dockerfile's (or script's) text, as {@link dockerInstructions} reads them. */
function instructionsOf(text: string): string[] {
  const out: string[] = []
  let current = ''
  for (const line of text.split('\n')) {
    const body = line.trim()
    if (body.startsWith('#') || body === '') continue
    if (body.endsWith('\\')) {
      current += `${body.slice(0, -1)} `
      continue
    }
    out.push(`${current}${body}`)
    current = ''
  }
  return out
}

/** The RUN instructions holding `fragment`. */
const runsWith = (instructions: string[], fragment: string): string[] => instructions.filter((i) => i.startsWith('RUN ') && i.includes(fragment))

/** The one RUN instruction holding `fragment`. */
function runWith(instructions: string[], fragment: string): string {
  const runs = runsWith(instructions, fragment)
  expect(runs.length).toBe(1)
  return runs[0]!
}

function expand(value: string, vars: Map<string, string>): string {
  return value.replace(/\$\{(\w+)\}/g, (all, name: string) => vars.get(name) ?? all)
}

/** A RUN's plain assignments (`NAME=value;`, `NAME="value";`), each expanded over the ARG defaults and the assignments before it. */
function shellVars(run: string, args: Record<string, string>): Map<string, string> {
  const vars = new Map(Object.entries(args))
  for (const statement of run.split(';')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)=(?:"((?:[^"$]|\$\{\w+\})*)"|([\w./:-]+))\s*$/.exec(statement)
    if (m) vars.set(m[1]!, expand(m[2] ?? m[3]!, vars))
  }
  return vars
}

/** A RUN's `install -m <mode> <source> <target>` statements: where each is, and its source and target expanded over `vars`. */
function installStatements(run: string, vars: Map<string, string>): { at: number, source: string, target: string }[] {
  return [...run.matchAll(/(?:^|;)\s*install\s+-m\s+\d+\s+"?([^\s";]+)"?\s+"?([^\s";]+)"?\s*(?=;|$)/g)]
    .map((m) => ({ at: m.index!, source: expand(m[1]!, vars), target: expand(m[2]!, vars) }))
}

/** A Dockerfile text's instructions, ARG defaults, bind mounts (context → target) and `ENV PATH` lines (each split at `:`). */
function imageParts(text: string) {
  const instructions = instructionsOf(text)
  const args: Record<string, string> = Object.fromEntries(instructions.flatMap((i) => {
    const m = /^ARG (\w+)=(\S+)$/.exec(i)
    return m ? [[m[1]!, m[2]!]] : []
  }))
  const mounts = new Map([...instructions.join('\n').matchAll(/--mount=type=bind,from=([\w-]+),target=(\S+)/g)].map((m) => [m[1]!, m[2]!]))
  const paths = instructions.filter((i) => i.startsWith('ENV PATH=')).map((i) => i.slice('ENV PATH='.length).split(':'))
  return { instructions, args, mounts, paths }
}

/** `docker/Dockerfile.test.base`, as {@link imageParts} reads it, with its one default PATH, whose first directory is the default agent-director binary's. */
function baseImage() {
  const parts = imageParts(repoFile(BASE_DOCKERFILE))
  expect(parts.paths.length).toBe(1)
  const path = parts.paths[0]!
  return { ...parts, path, binDir: path[0]! }
}

/**
 * The shell statements of `lines` (RUN instructions, or a script's joined
 * lines), split at `;`, `&&`, `||` and `|`, with every `echo "…"` string
 * emptied (an ERROR line naming a command does not run it) and redirections
 * dropped.
 */
function shellStatements(lines: string[]): string[] {
  return lines.flatMap((line) => line
    .replace(/\becho\s+"(?:[^"\\]|\\.)*"/g, 'echo ""')
    .split(/;|&&|\|\|?/)
    .map((s) => s.replace(/\s\d*>&?\s*[^\s;]+/g, '').trim())
    .filter((s) => s !== ''))
}

/** The statements of the `if` at `statements[at]` up to its own `fi`, each with its nesting depth (0: the if's own body). */
function ifBody(statements: string[], at: number): { depth: number, text: string }[] {
  const body: { depth: number, text: string }[] = []
  let depth = 0
  for (const statement of statements.slice(at + 1)) {
    if (statement === 'fi') {
      if (depth === 0) return body
      depth--
      continue
    }
    const text = statement.replace(/^(then|else)\s+/, '')
    if (/^if\s/.test(text)) depth++
    body.push({ depth, text })
  }
  throw new Error(`no fi closes ${statements[at]}`)
}

/** The statements among `statements` that write files `target` matches: a swap. */
const swapStatements = (statements: string[], target: RegExp): string[] => statements.filter((s) => FILE_WRITE.test(s) && target.test(s))

/** `text` with `from` replaced by `to`, checked to change it (a planted row that plants nothing would pass vacuously). */
function planted(text: string, from: string | RegExp, to: string): string {
  const out = text.replace(from, to)
  expect(out).not.toBe(text)
  return out
}

/** The base-image tags `text` names that are not BASE_IMAGE; a text naming none is a problem too. */
function baseTagProblems(text: string): string[] {
  const repo = BASE_IMAGE.slice(0, BASE_IMAGE.indexOf(':'))
  const tags = [...text.matchAll(new RegExp(`${escapeRegExp(repo)}:[\\w-]+(?:\\.[\\w-]+)*`, 'g'))].map((m) => m[0])
  if (tags.length === 0) return [`names no ${repo} tag`]
  return tags.filter((tag) => tag !== BASE_IMAGE).map((tag) => `names ${tag}, not ${BASE_IMAGE}`)
}

/** BASE_IMAGE's tag one version back, derived from it. */
function previousBaseTag(): string {
  const m = /^(.+:v)(\d+)$/.exec(BASE_IMAGE)
  if (m === null || Number(m[2]) === 0) throw new Error(`${BASE_IMAGE} has no previous version`)
  return `${m[1]}${Number(m[2]) - 1}`
}

/**
 * What is wrong with a base Dockerfile text (`docker/Dockerfile.test.base`'s
 * shape): empty when it reads only the apt helper, client check and native agent installers from the repo context
 * and only the install script from its one named context (the optional kit uses the same context and fixed digest checks); pins the current runtime and
 * independently pins the released client above CSCB's host floor, with release hashes;
 * checks install.sh against its pin before installing it off PATH; installs
 * the release's binaries with that install.sh's `--from-release` of the
 * pinned tag and both pinned SHA-256s (no hooks, no symlink, a throwaway
 * HOME); puts the binary alone, first on PATH (not /usr/local/bin) and checks
 * its SHA-256, version and commit and that it is the first agent-director on
 * PATH; keeps agent-director-admin off PATH (not in a PATH directory, not
 * linked, checked by the build) with its SHA-256 checked, it and its
 * directory left mode 0755 so testuser can run it; fetches the npm
 * client tarball at the release's version and checks it before the release
 * record names it; installs the global client from npm at that version as
 * its one package install and runs the client check's `--client` on it; and
 * writes nothing into the global client (no swap).
 */
function baseLayoutProblems(text: string): string[] {
  const problems: string[] = []
  const { instructions, args, mounts, paths } = imageParts(text)
  if (paths.length !== 1) return [`${paths.length} ENV PATH lines, not one`]
  const path = paths[0]!
  const binDir = path[0]!
  const statements = shellStatements(instructions)

  const copy = `COPY --chmod=0755 ${AD_CLIENT_CHECK_SOURCE} ${AD_CLIENT_CHECK}`
  const copies = instructions.filter((i) => /^(COPY|ADD)\s/i.test(i))
  const aptHelper = 'COPY docker/ubuntu-apt-install.sh /opt/cscb-ci/ubuntu-apt-install.sh'
  const nativeInstallers = 'COPY docker/install-real-agents.sh docker/install-real-codex.sh /opt/cscb-ci/'
  if (JSON.stringify(copies) !== JSON.stringify([aptHelper, copy, nativeInstallers])) problems.push(`the repo context is read by ${JSON.stringify(copies)}, not only ${aptHelper}, ${copy} and ${nativeInstallers}`)
  const installs = statements.filter((s) => /\bnpm\s+(i|install|add)\b|\bbun\s+(add|install)\b|\s(-g|--global)\b/.test(s))
    .map(s => s.replace(/^(?:then|else)\s+/, ''))
  if (JSON.stringify(installs) !== JSON.stringify([KIT_CLIENT_INSTALL, GLOBAL_CLIENT_INSTALL])) problems.push(`the package installs are ${JSON.stringify(installs)}, not the kit and registry branches`)
  if (args.AD_SOURCE !== 'release') problems.push('the default AD source is not release')

  const stages = instructions.flatMap((i) => /^FROM\s+\S+\s+AS\s+(\S+)$/i.exec(i)?.[1] ?? [])
  if (JSON.stringify([...mounts.keys()]) !== JSON.stringify([INSTALL_CONTEXT]) || JSON.stringify(stages) !== JSON.stringify([INSTALL_CONTEXT])) {
    problems.push(`the named contexts are ${JSON.stringify([...mounts.keys()])} with fallback stages ${JSON.stringify(stages)}, not only ${INSTALL_CONTEXT}`)
  }
  if (/sha256sum\s+(?:-c|--check)\s+[^;]*SHA256SUMS/.test(text)) problems.push('an unrestricted SHA256SUMS check is run')

  const version = args.AD_VERSION ?? ''
  if (semver.valid(version) !== version || semver.parse(version)?.build.length !== 0) problems.push(`AD_VERSION ${version || '(none)'} is not an exact version without build metadata`)
  else if (version !== CI_AD_RUNTIME_VERSION || !meetsPhase1Floor(version)) {
    problems.push(`AD_VERSION ${version} is not the release-gate runtime ${CI_AD_RUNTIME_VERSION}`)
  }
  const clientVersion = args.AD_CLIENT_VERSION ?? ''
  if (semver.valid(clientVersion) !== clientVersion || semver.parse(clientVersion)?.build.length !== 0 || clientVersion !== packageAdPin() || !meetsPhase1Floor(clientVersion)) {
    problems.push(`AD_CLIENT_VERSION ${clientVersion || '(none)'} is not the released package.json pin (${packageAdPin()}) at or above the host floor`)
  }
  if (!/^[0-9a-f]{40}$/.test(args.AD_COMMIT ?? '')) problems.push('AD_COMMIT is not a 40-hex commit')
  else if (args.AD_COMMIT !== CI_AD_RUNTIME_COMMIT) problems.push(`AD_COMMIT is not the release-gate runtime's commit ${CI_AD_RUNTIME_COMMIT}`)
  for (const name of RELEASE_SHA256_ARGS) if (!/^[0-9a-f]{64}$/.test(args[name] ?? '')) problems.push(`${name} is not a pinned SHA-256`)

  // The release layer: install.sh from its context, then its --from-release.
  const releaseRuns = runsWith(instructions, `from=${INSTALL_CONTEXT},`)
  if (releaseRuns.length !== 1) return [...problems, `${releaseRuns.length} RUNs bind ${INSTALL_CONTEXT}, not one`]
  const release = releaseRuns[0]!
  const vars = shellVars(release, args)
  const releaseStatements = shellStatements([release])
  for (const fragment of [
    'if [ "${AD_SOURCE}" = kit ]; then',
    '"${AD_SHA256} agent-director-linux-amd64"', '"${AD_ADMIN_SHA256} agent-director-admin-linux-amd64"',
    '"${AD_INSTALL_SH_SHA256} install.sh"', '"${AD_CLIENT_TGZ_SHA256} agent-director-${AD_CLIENT_VERSION}.tgz"',
    'grep -Fxq "${digest}  ${asset}" "${INSTALL_CTX}/SHA256SUMS"',
    '"${INSTALL_CTX}/${asset}" | sha256sum --check --status',
    '--binary "${INSTALL_CTX}/agent-director-linux-amd64" --admin-binary "${INSTALL_CTX}/agent-director-admin-linux-amd64"',
  ]) if (!release.includes(fragment)) problems.push(`the checked kit path lacks ${fragment}`)
  const placed = installStatements(release, vars)
  const placedOne = (file: string) => {
    const all = placed.filter((p) => basename(p.source) === file)
    if (all.length !== 1) problems.push(`${all.length} installs of ${file} in the release layer, not one`)
    return all.length === 1 ? all[0]! : undefined
  }
  /** Whether `release` checks a value against `pin` (`!= "${pin}"`) after `at`. */
  const checkedAfter = (pin: string, at: number): boolean => {
    const check = release.indexOf(`!= "\${${pin}}"`)
    return check >= 0 && check > at
  }

  if (vars.get('INSTALL_CTX') !== mounts.get(INSTALL_CONTEXT) || !release.includes('"${INSTALL_CTX}/install.sh"')) problems.push(`install.sh is not read from the ${INSTALL_CONTEXT} context`)
  const script = placedOne('install.sh')
  if (script !== undefined) {
    const check = release.indexOf('!= "${AD_INSTALL_SH_SHA256}"')
    if (check < 0 || check > script.at) problems.push('install.sh is not checked against AD_INSTALL_SH_SHA256 before it is installed')
    if (path.includes(dirname(script.target))) problems.push(`install.sh is installed on PATH, at ${script.target}`)
  }

  if (vars.get('AD_TAG') !== `v${version}`) problems.push(`the release layer's AD_TAG is ${vars.get('AD_TAG')}, not v${version}`)
  const fromRelease = releaseStatements.filter((s) => s.includes('--from-release'))
  if (fromRelease.length !== 1) problems.push(`${fromRelease.length} install.sh --from-release runs, not one`)
  else {
    const call = fromRelease[0]!
    const missing = ['--from-release "${AD_TAG}"', '--sha256 "${AD_SHA256}"', '--admin-sha256 "${AD_ADMIN_SHA256}"', '--no-hooks', '--no-symlink'].filter((flag) => !call.includes(flag))
    if (missing.length > 0) problems.push(`install.sh --from-release runs without ${missing.join(', ')}`)
    const ran = /\bbash\s+"?([^\s"]+)"?\s+--from-release\b/.exec(call)?.[1]
    if (script === undefined || ran === undefined || expand(ran, vars) !== script.target) problems.push('the --from-release run is not of the checked install.sh')
    if (!/(?:^|\s)HOME=/.test(call)) problems.push("install.sh --from-release runs with the image's own HOME, not a throwaway one")
  }

  const bin = placedOne('agent-director')
  if (bin !== undefined) {
    if (bin.target !== join(binDir, 'agent-director') || binDir === '/usr/local/bin' || !path.includes('/usr/local/bin')) {
      problems.push(`the release's binary goes to ${bin.target}, not to ${binDir}, first on PATH and not /usr/local/bin`)
    }
    for (const pin of ['AD_SHA256', 'AD_VERSION', 'AD_COMMIT']) if (!checkedAfter(pin, bin.at)) problems.push(`the installed binary is not checked against ${pin}`)
    if (vars.get('AD_BIN') !== bin.target || release.indexOf('"$(command -v agent-director)" != "${AD_BIN}"') < bin.at) problems.push("the build does not check that the release's binary is the first agent-director on PATH")
  }
  if (instructions.some((i) => i.includes('/usr/local/bin/agent-director'))) problems.push('/usr/local/bin holds an agent-director')

  const admin = placedOne('agent-director-admin')
  if (admin !== undefined) {
    if (path.includes(dirname(admin.target))) problems.push(`agent-director-admin is installed on PATH, at ${admin.target}`)
    if (!checkedAfter('AD_ADMIN_SHA256', admin.at)) problems.push('the installed agent-director-admin is not checked against AD_ADMIN_SHA256')
  }
  const adminOnPath = statements.filter((s) => (/^ln\s/.test(s) && /agent-director-admin|\$\{AD_ADMIN\}/.test(s)) || path.some((dir) => s.includes(`${dir}/agent-director-admin`)))
  if (adminOnPath.length > 0) problems.push(`agent-director-admin is put on PATH by ${JSON.stringify(adminOnPath)}`)
  if (!releaseStatements.some((s) => /^if command -v agent-director-admin\b/.test(s))) problems.push('the build does not check that no agent-director-admin is on PATH')
  // Off PATH, yet runnable by testuser: the last numeric mode the layer gives the admin binary and its directory leaves them other-readable and other-executable.
  const unquoted = (word: string) => expand(word.replace(/"/g, ''), vars)
  const modesOf = (target: string): string[] => releaseStatements.flatMap((s) => {
    const install = /^install\s+-m\s+([0-7]{3,4})\s+\S+\s+(\S+)$/.exec(s)
    if (install) return unquoted(install[2]!) === target ? [install[1]!] : []
    const chmod = /^chmod\s+([0-7]{3,4})\s+(.+)$/.exec(s)
    return chmod !== null && chmod[2]!.split(/\s+/).some((w) => unquoted(w) === target) ? [chmod[1]!] : []
  })
  for (const [what, target] of [['agent-director-admin', vars.get('AD_ADMIN')], ["agent-director-admin's directory", vars.get('AD_ADMIN_DIR')]] as const) {
    const mode = target === undefined ? undefined : modesOf(target).at(-1)
    if (mode === undefined || (parseInt(mode, 8) & 0o005) !== 0o005) problems.push(`${what} is left mode ${mode ?? '(never set)'}, not 0755 (testuser cannot run it)`)
  }

  // The client layer: the npm client tarball and the release record, then the global client and its check.
  const clientRuns = runsWith(instructions, ' --client ')
  if (clientRuns.length !== 1) return [...problems, `${clientRuns.length} RUNs run the client check's --client, not one`]
  const client = clientRuns[0]!
  const at = instructions.indexOf(client)
  const clientVars = shellVars(client, args)
  const clientStatements = shellStatements([client])
  const compactClient = client.replace(/\s+/g, ' ')
  if (!compactClient.includes('if [ "${AD_SOURCE}" = kit ]; then bun add -g --ignore-scripts "${CLIENT_TGZ}"')) problems.push('the local client install is not guarded by kit mode')
  if (!compactClient.includes('else bun add -g --ignore-scripts "agent-director@${AD_CLIENT_VERSION}"')) problems.push('the published client install is not the registry branch')
  if (!compactClient.includes('CANDIDATE_OVERLAY=false; if [ "${AD_SOURCE}" = kit ]; then CANDIDATE_OVERLAY=true;')) problems.push('only kit mode must mark a candidate overlay')
  const copyAt = instructions.indexOf(copy)
  if (copyAt < 0 || copyAt > at || instructions.indexOf(release) > at) problems.push('the client layer runs before the client check is copied or the release is installed')
  if (!/^RUN set -[a-z]*e[a-z]*;/.test(client)) problems.push('the client layer does not run under set -e')
  if (clientVars.get('AD_CHECK') !== AD_CLIENT_CHECK || clientVars.get('GLOBAL_CLIENT') !== GLOBAL_CLIENT_DIR) problems.push(`the client layer's check is ${clientVars.get('AD_CHECK')} on ${clientVars.get('GLOBAL_CLIENT')}`)
  if (clientVars.get('CLIENT_TGZ_URL') !== `https://registry.npmjs.org/agent-director/-/agent-director-${clientVersion}.tgz`) problems.push(`the client tarball comes from ${clientVars.get('CLIENT_TGZ_URL')}, not npm at ${clientVersion}`)
  const tgzCheck = client.indexOf('!= "${AD_CLIENT_TGZ_SHA256}"')
  if (tgzCheck < 0 || tgzCheck > client.indexOf('release.json')) problems.push('the npm client tarball is not checked against AD_CLIENT_TGZ_SHA256 before the release record names it')
  const record = ['--arg version "${AD_VERSION}"', '--arg commit "${AD_COMMIT}"', '--arg client_version "${AD_CLIENT_VERSION}"', '--arg client_tarball "${CLIENT_TGZ}"'].filter((field) => !client.includes(field))
  if (record.length > 0) problems.push(`the release record lacks ${record.join(', ')}`)
  const install = clientStatements.findIndex(s => s.replace(/^(?:then|else)\s+/, '') === GLOBAL_CLIENT_INSTALL)
  const check = clientStatements.indexOf('"${AD_CHECK}" --client "${GLOBAL_CLIENT}"')
  if (install < 0 || check < install) problems.push("the global client is not checked with the client check's --client after its install")
  const swaps = swapStatements(statements, /node_modules|\$\{GLOBAL_CLIENT\}/)
  if (swaps.length > 0) problems.push(`files are written into the global client: ${JSON.stringify(swaps)}`)
  return problems
}

// Pin the complete readers, including their output and failure branches.
// Matching individual fragments would also admit a second source of pins.
const baseVersionReader = String.raw`AD_VERSION="$(bun --no-env-file -e '
    import { realpathSync } from "node:fs"
    import { resolve } from "node:path"
    import { readCodexConfig as readCheckedText } from "./ci-live/lib/codex-auth.ts"
    const recipe = "${BASE_DOCKERFILE}"
    if (realpathSync.native(recipe) !== resolve(recipe)) process.exit(1)
    const pins = readCheckedText(recipe, 1024 * 1024).split("\n").filter(line => /^\s*ARG\s+AD_VERSION(?:=|\s|$)/i.test(line))
    if (pins.length !== 1 || !/^ARG AD_VERSION=(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$/.test(pins[0])) process.exit(1)
    process.stdout.write(pins[0].split("=")[1])
  ' 2>/dev/null)" || AD_VERSION=""`
const livePinReader = `if ! read -r AD_VERSION AD_SHA256 < <(bun --no-env-file -e '
     import { privateText } from "./ci-live/lib/guided-files.ts"
     import { parseAdPins } from "./scripts/lib/ad-latest.ts"
     const root = process.cwd()
     const read = path => privateText(root, root + "/" + path)
     const pins = parseAdPins({ dockerfile: read("${BASE_DOCKERFILE}"),
       packageJson: read("package.json"), lockfile: read("bun.lock") })
     if (pins.ok) console.log(pins.value.version, pins.value.binarySha256)
   ' 2>/dev/null); then`

function singlePinReader(text: string, reader: string): boolean {
  const lines = text.split('\n').map(line => line.trim()).join('\n')
  const parts = lines.split(reader.split('\n').map(line => line.trim()).join('\n'))
  return parts.length === 2 && parts[0]!.endsWith('\n') && parts[1]!.startsWith('\n')
    && !/\bAD_(?:VERSION|SHA256)=|\bread\b[^\n]*\bAD_(?:VERSION|SHA256)\b/.test(parts.join('\n'))
}

/**
 * What is wrong with a /ci base-build step text: empty when it reads the release from
 * the base's `ARG AD_VERSION` (never typed), extracts install.sh at the
 * release tag `v<AD_VERSION>` as its one `git show`, passes only the install
 * script's named context (no release-candidate context), fetches nothing into
 * agent-director's tree and types no commit.
 */
function ciSkillProblems(text: string): string[] {
  const problems: string[] = []
  const assigned = (name: string) => [...text.matchAll(new RegExp(`^\\s*${name}=(.*)$`, 'gm'))].map((m) => m[1]!)
  if (!singlePinReader(text, baseVersionReader)) problems.push('AD_VERSION must come only from the checked base recipe')
  if (JSON.stringify(assigned('AD_TAG')) !== JSON.stringify(['"v${AD_VERSION}"'])) problems.push(`AD_TAG is assigned ${JSON.stringify(assigned('AD_TAG'))}, not only "v\${AD_VERSION}"`)
  const shows = [...text.matchAll(/\bgit -C "\$\{CSCB_AD_SRC_DIR\}" show "([^"]*)"/g)].map((m) => m[1])
  if (JSON.stringify(shows) !== JSON.stringify(['${AD_TAG}:skills/install-agent-director/install.sh'])) problems.push(`install.sh is extracted with ${JSON.stringify(shows)}, not at the release tag`)
  const contexts = [...text.matchAll(/--build-context\s+([\w-]+)=/g)].map((m) => m[1])
  if (JSON.stringify(contexts) !== JSON.stringify([INSTALL_CONTEXT])) problems.push(`the build contexts are ${JSON.stringify(contexts)}, not only ${INSTALL_CONTEXT}`)
  const fetches = text.match(/\bgit\s+(?:-C\s+\S+\s+)?(?:fetch|pull|clone)\b[^\n]*/g) ?? []
  if (fetches.length > 0) problems.push(`it fetches into agent-director's tree: ${JSON.stringify(fetches)}`)
  const commits = text.match(COMMIT_RE) ?? []
  if (commits.length > 0) problems.push(`it types the commit(s) ${commits.join(', ')}`)
  return problems
}

/**
 * What is wrong with a /ci-live skill text: empty when it reads the release
 * and its binary's SHA-256 from the base's ARGs (never typed), downloads the
 * release's `agent-director-linux-amd64` into a fresh scratch directory,
 * checks it against `AD_SHA256`, only gives it its execute bit (never runs
 * it), stages it in both runs with `--agent-director-binary <AD_BIN>`, and
 * types no commit.
 */
function ciLiveSkillProblems(text: string): string[] {
  const problems: string[] = []
  if (!singlePinReader(text, livePinReader)) problems.push('AD_VERSION and AD_SHA256 must come only from the checked release pins')
  const downloads = [...text.matchAll(/\bcurl\s[^\n]*?-o\s+"\$\{AD_BIN\}"\s+"([^"]+)"/g)].map((m) => m[1])
  const asset = 'https://github.com/${AD_REPO}/releases/download/v${AD_VERSION}/agent-director-linux-amd64'
  if (JSON.stringify(downloads) !== JSON.stringify([asset])) problems.push(`the binary is downloaded from ${JSON.stringify(downloads)}, not only ${asset}`)
  if (!/^\s*AD_BIN_DIR="\$\(mktemp -d [^\n]+\)" \|\| exit 2$/m.test(text)) problems.push('the binary is not downloaded into a fresh scratch directory')
  const digest = 'elif [ "$(sha256sum "${AD_BIN}" | cut -d\' \' -f1)" != "${AD_SHA256}" ]; then'
  if (!text.includes(digest)) problems.push('the downloaded binary is not checked against AD_SHA256')
  const allowed = ['elif ! curl -fsSL -o "${AD_BIN}" "' + asset + '"; then', digest, 'chmod 0755 "${AD_BIN}"', 'echo "release binary: ${AD_BIN}"']
  const uses = text.split('\n').filter(l => /\$\{?AD_BIN\b/.test(l) && !allowed.includes(l.trim()))
  if (uses.length > 0) problems.push(`the binary is used beyond its download, check and execute bit: ${JSON.stringify(uses.map((l) => l.trim()))}`)
  const given = [...text.matchAll(new RegExp(`\\bbun ci-live/run\\.ts\\b[^\\n]*?${escapeRegExp(AGENT_DIRECTOR_BINARY_OPTION)}\\s+['"]?([^\\s'"\`]+)`, 'g'))].map((m) => m[1]!)
  if (given.length < 2 || given.some((g) => g !== '<AD_BIN>')) problems.push(`the runs stage ${JSON.stringify(given)}, not the downloaded <AD_BIN>`)
  const commits = text.match(COMMIT_RE) ?? []
  if (commits.length > 0) problems.push(`it types the commit(s) ${commits.join(', ')}`)
  return problems
}

/** The release candidate's old layout names: its build context or directory, its operator variable, its sums file, the swap helper and its pins. */
const RC_LAYOUT_NAMES: ReadonlyArray<readonly [string, RegExp]> = [
  ["the release candidate's build context or directory", /\bagent-director-rc\b/],
  ["the release candidate's directory variable", /\bCSCB_AD_RC_DIR\b/],
  ['a SHA256SUMS file', /\bSHA256SUMS\b/],
  ['the swap helper', /\brc-client\b|\bRC_CLIENT_\w+/],
  ['a release-candidate pin', /\bAD_RC_\w+/],
]

/** Each of `leftovers` that `text` names, with its first match. */
const leftoversIn = (text: string, leftovers: ReadonlyArray<readonly [string, RegExp]>): string[] => leftovers.flatMap(([what, re]) => {
  const m = re.exec(text)
  return m ? [`${what}: ${m[0]}`] : []
})

/**
 * What in an integration-tree text names the release candidate's old layout
 * ({@link RC_LAYOUT_NAMES}). A version string such as `<P1>-rc.N` is not
 * checked: a scenario may use one as a stand-in version.
 */
const rcLayoutProblems = (text: string): string[] => leftoversIn(text, RC_LAYOUT_NAMES)

/**
 * What in `text` pins a release candidate: a prerelease or one of {@link RC_LAYOUT_NAMES}, or a
 * commit other than `releaseCommit` (the release's, `AD_COMMIT`), except
 * the one reviewed `AD_LEGACY_COMMIT` ARG in the base Dockerfile. The contract's
 * release-candidate-counts wording (`<P1>-rc.N` counts as `<P1>`) names no
 * release candidate's version and passes.
 */
function rcPinProblems(text: string, releaseCommit: string, file: string): string[] {
  // The checked local kit uses a manifest in this existing context only.
  // Old RC layouts and RC versions remain forbidden everywhere.
  const permittedManifest = file === BASE_DOCKERFILE || file === CI_BASE_BUILD_STEP
  const leftovers = leftoversIn(text, RC_LAYOUT_NAMES.filter(([name]) => !permittedManifest || name !== 'a SHA256SUMS file'))
  if (permittedManifest && /sha256sum\s+(?:-c|--check)\s+[^;\n]*SHA256SUMS/.test(text)) leftovers.push('an unrestricted SHA256SUMS check is run')
  // Scan every candidate token, including appended or suffixed pins.
  for (const match of text.matchAll(/(?:\d+\.\d+\.\d+)?-rc\.\d+[\w.+-]*/g)) {
    leftovers.push(`a release-candidate version: ${match[0]}`)
  }
  // Only the reviewed base ARG may name the legacy release commit. Strip
  // exactly one whole line, never globally allowlist that hash in other code.
  const audited = file === BASE_DOCKERFILE
    ? text.replace(new RegExp(`^ARG AD_LEGACY_COMMIT=${LEGACY_DISPLAYED_STATE_AD_COMMIT}$`, 'm'), '')
    : text
  const commits = [...new Set(audited.match(COMMIT_RE) ?? [])].filter((commit) => commit !== releaseCommit)
  return [...leftovers, ...commits.map((commit) => `a commit other than the release's: ${commit}`)]
}

/** Every file under `rel` (relative to the repo), recursively. */
function filesUnder(rel: string): string[] {
  return readdirSync(join(REPO, rel), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? filesUnder(join(rel, e.name)) : [join(rel, e.name)])
}

/** The image files (docker/, its docs aside), the /ci base-build step, the ci-live/lib modules and the skills (the repo's and the package's). */
function rcAuditFiles(): string[] {
  return [
    ...filesUnder('docker').filter((f) => !f.endsWith('.md')),
    CI_BASE_BUILD_STEP,
    ...filesUnder(join('ci-live', 'lib')),
    ...filesUnder(join('.claude', 'skills')),
    ...filesUnder('skills'),
  ]
}

/** The integration tree (scenarios, their helpers and fixtures), audited for the old layout names only ({@link rcLayoutProblems}). */
function rcLayoutAuditFiles(): string[] {
  return filesUnder(join('tests', 'integration'))
}

const CODEX_COPY = 'COPY --chmod=0755 docker/install-real-codex.sh /opt/cscb-ci/'
const CODEX_VERIFY = `bash ${CODEX_VERIFIER} --verify`

describe('the /ci images (source audit)', () => {
  test('the CI base installs the tested Bun pin and fails the build on an installed-version mismatch', () => {
    const instructions = dockerInstructions(BASE_DOCKERFILE)
    expect(instructions.filter(line => /^ARG BUN_VERSION=/.test(line))).toEqual(['ARG BUN_VERSION=1.4.4'])
    const installers = instructions.filter(line => /^RUN /.test(line) && line.includes('https://bun.sh/install'))
    expect(installers).toHaveLength(1)
    expect(installers[0]).toContain('bash -s "bun-v${BUN_VERSION}"')
    expect(installers[0]).toMatch(/(?:test|\[)\s+"\$\(bun --version\)"\s+=\s+"\$\{BUN_VERSION\}"/)
  })

  const FROM_CONSUMERS = ['docker/Dockerfile.live', 'docker/Dockerfile.real-agent', 'docker/Dockerfile.test', 'docker/Dockerfile.test.candidate']

  /** Discover actual FROM instructions throughout the source tree, not a hand-picked list. */
  function discoverBaseConsumers(rel = ''): Map<string, string> {
    const files = new Map<string, string>()
    for (const entry of readdirSync(join(REPO, rel), { withFileTypes: true })) {
      if (['.git', 'node_modules', '.scratch', 'artifacts', 'dist'].includes(entry.name)) continue
      const path = join(rel, entry.name)
      if (entry.isDirectory()) for (const [name, text] of discoverBaseConsumers(path)) files.set(name, text)
      else if (entry.isFile()) {
        const text = repoFile(path)
        if (/^\s*FROM\s+(?:--\S+\s+)*cscb-ci-base:/im.test(text)) files.set(path, text)
      }
    }
    return files
  }

  function consumerProblems(files: ReadonlyMap<string, string>): string[] {
    return [...files].flatMap(([name, text]) => [
      ...(!FROM_CONSUMERS.includes(name) ? [`unlisted base consumer: ${name}`] : []),
      ...[...text.matchAll(/^\s*FROM\s+(?:--\S+\s+)*(cscb-ci-base:[\w.-]+)/gim)]
        .filter(match => match[1] !== BASE_IMAGE).map(match => `${name}: ${match[1]}`),
    ])
  }

  test('b.bvq: every FROM consumer is discovered, including candidate, and uses the current base', () => {
    const files = discoverBaseConsumers()
    expect([...files.keys()].sort()).toEqual(FROM_CONSUMERS)
    expect(consumerProblems(files)).toEqual([])
    expect(BASE_IMAGE).toBe('cscb-ci-base:v23')
  })

  test('b.jjf: current base builders and live diagnostics agree on the current base', () => {
    for (const file of [CI_BASE_BUILD_STEP, 'scripts/real-agent-matrix.ts', 'ci-live/lib/docker.ts', 'docker/Dockerfile.live']) {
      const tags = repoFile(file).match(/cscb-ci-base:v[0-9]+/g) ?? []
      expect(tags.length, file).toBeGreaterThan(0)
      expect([...new Set(tags)], file).toEqual([BASE_IMAGE])
    }
  })

  test('b.bvq: discovery rejects a new unlisted consumer even on the current base', () => {
    const files = discoverBaseConsumers()
    files.set('docker/Dockerfile.unlisted', `FROM ${BASE_IMAGE}\n`)
    expect(consumerProblems(files)).toContain('unlisted base consumer: docker/Dockerfile.unlisted')
  })

  const obsoleteBaseTags = Array.from({ length: Number(previousBaseTag().split(':v')[1]) - 8 }, (_, index) => `v${index + 9}`)
  test.each(obsoleteBaseTags)('b.bvq: an obsolete %s FROM is refused', tag => {
    const file = FROM_CONSUMERS[0]!
    expect(consumerProblems(new Map([[file, `FROM cscb-ci-base:${tag}\n`]]))).toContain(`${file}: cscb-ci-base:${tag}`)
  })

  /** The legacy installer must have a distinct, checked download before use. */
  function legacyInstallerProblems(text: string): string[] {
    const { instructions, args } = imageParts(text)
    const legacy = instructions.find(line => /^RUN\s/.test(line) && line.includes('LEGACY_DIR=')) ?? ''
    const expanded = expand(legacy, shellVars(legacy, args))
    const problems: string[] = []
    if (expanded.includes('/opt/agent-director/install/install.sh')) problems.push('runtime installer reused')
    const download = [...expanded.matchAll(/curl\s[^;]*/g)].find(match =>
      [args.AD_LEGACY_COMMIT, `v${args.AD_LEGACY_VERSION}`].some(identity =>
        match[0].includes(`https://raw.githubusercontent.com/gabemahoney/agent-director/${identity}/skills/install-agent-director/install.sh`)))
    const target = download?.[0].match(/(?:^|\s)-o\s+"?([^"\s;]+)/)?.[1]
    if (target === undefined) problems.push('own legacy installer download missing')
    const checked = target === undefined ? null : new RegExp(`${escapeRegExp(args.AD_LEGACY_INSTALL_SH_SHA256 ?? '')}"?\\s+"?${escapeRegExp(target)}"?[^;]*sha256sum\\s+--check`).exec(expanded)
    if (checked === null || (download !== undefined && expanded.indexOf(checked[0]) < download.index!)) problems.push('own legacy installer digest check missing')
    return problems
  }

  test('b.bvq: legacy downloads and verifies its own installer; planted runtime reuse fails', () => {
    const text = repoFile(BASE_DOCKERFILE)
    expect(legacyInstallerProblems(text)).toEqual([])
    const copied = text.replace(/(LEGACY_DIR="[^\n]+\n)/, '$1    install -m 0755 /opt/agent-director/install/install.sh "${LEGACY_DIR}/install/install.sh"; \\\n')
    expect(copied).not.toBe(text)
    expect(legacyInstallerProblems(copied)).toContain('runtime installer reused')
  })
  test('the per-run test image refreshes the client checker from the current tree over a cached base', () => {
    expect(dockerInstructions(join('docker', 'Dockerfile.test')))
      .toContain(`COPY --chmod=0755 ${AD_CLIENT_CHECK_SOURCE} ${AD_CLIENT_CHECK}`)
  })

  test.each(['test', 'test.candidate', 'real-agent'])('the %s image stages exactly the login helpers and the credential detector', image => {
    const copies = dockerInstructions('docker/Dockerfile.' + image).filter(line => /^COPY .*ci-live\//.test(line))
    expect(copies).toEqual(['COPY ci-live/lib/codex-auth.ts ci-live/lib/codex-login-bridge.ts ci-live/lib/credential-text.ts /ci-live/lib/'])
  })

  const TAGGED = [
    join('docker', 'Dockerfile.test'),
    join('docker', 'Dockerfile.test.candidate'),
    join('docker', 'Dockerfile.live'),
    join('docker', 'Dockerfile.real-agent'),
    BASE_DOCKERFILE,
    CI_BASE_BUILD_STEP,
    // The /ci skill stays while it names a base tag.
    CI_SKILL,
    CI_LIVE_SKILL,
  ]

  test('b.iy3: the current runtime invalidates the cached pre-upgrade base', () => {
    // v8 already exists with the old runtime. Agreement among references
    // alone cannot make that cached image contain a different binary.
    expect(BASE_IMAGE).not.toBe('cscb-ci-base:v8')
  })

  test('t2.yiv.sf.39: the 0.18.0 downgrade fixture invalidates the cached 0.16.1 base', () => {
    // v9 already exists with the 0.16.1 downgrade fixture. A cached v9 has no
    // 0.18.0 package, so test-40 and test-47 would find no earlier release.
    expect(BASE_IMAGE).not.toBe('cscb-ci-base:v9')
  })

  test.each(TAGGED)('every base-image tag %s names is BASE_IMAGE; a planted previous tag is refused', (rel) => {
    expect(BASE_IMAGE).toMatch(/:v\d+$/)
    const text = repoFile(rel)
    expect(baseTagProblems(text)).toEqual([])
    const previous = previousBaseTag()
    expect(baseTagProblems(planted(text, BASE_IMAGE, previous))).toEqual([`names ${previous}, not ${BASE_IMAGE}`])
  })

  test('the actual CI skill discloses real-agent model calls in its Credentials section', () => {
    const credentials = repoFile(CI_SKILL).split('\n### Credentials\n')[1]?.split('\n### ')[0]
    expect(credentials).toBeDefined()
    expect(/\breal-agent\b/.test(credentials!)).toBe(true)
    expect(/\bmodel calls?\b/.test(credentials!)).toBe(true)
    expect(/\bkey serves no model call\b/.test(credentials!)).toBe(false)
  })

  test.each(FROM_CONSUMERS)('%s is built FROM BASE_IMAGE and nothing else', (rel) => {
    expect(dockerInstructions(rel).filter((i) => /^FROM\s/i.test(i))).toEqual([`FROM ${BASE_IMAGE}`])
  })

  // A cached base cannot choose the verifier or the release being verified.
  // The live build must also check the same PATH used by the entrypoint.
  const livePath = 'export PATH="/opt/agent-director/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"'
  function verifiesInheritedCodex(file: string, text: string): boolean {
    const instructions = instructionsOf(text)
    const checks = instructions.filter(i => i.includes('install-real-codex.sh'))
    if (checks.length !== 2 || checks[0] !== CODEX_COPY || instructions[1] !== CODEX_COPY) return false
    if (file !== LIVE_DOCKERFILE) return checks[1] === `RUN ${CODEX_VERIFY} ${CODEX_NATIVE}`
    const run = checks[1]!.replace(/\s+/g, ' ')
    const check = [
      `ln -s ${CODEX_NATIVE} /usr/local/bin/codex;`, "gosu testuser bash -eu -c '", livePath + ';',
      'test "$(id -un)" = testuser;', 'test "$HOME" = /home/testuser;', 'selected=$(command -v codex);',
      'test "$selected" = /usr/local/bin/codex;', `${CODEX_VERIFY} "$selected";`,
      "' || {",
    ].join(' ')
    return run.startsWith('RUN set -eux; ') && new RegExp(`${escapeRegExp(check)} [^}]*; exit 1; };`).test(run)
  }

  test.each(FROM_CONSUMERS)('%s replaces the cached verifier and checks the inherited Codex installation', file => {
    const text = repoFile(file)
    expect(verifiesInheritedCodex(file, text)).toBe(true)
    if (file === LIVE_DOCKERFILE) expect(repoFile('docker/live/entrypoint.sh')).toContain(livePath)
    expect(verifiesInheritedCodex(file, planted(text, CODEX_COPY, ''))).toBe(false)
    expect(verifiesInheritedCodex(file, planted(text, CODEX_VERIFY, 'true'))).toBe(false)
  })

  test.each([
    ['wrong user', 'gosu testuser bash', 'gosu root bash'],
    ['different PATH', livePath, 'export PATH=/usr/local/bin:/usr/bin'],
    ['hard-coded selection', '$(command -v codex)', '/usr/local/bin/codex'],
    ['unchecked selection', '--verify "$selected"', `--verify ${CODEX_NATIVE}`],
    ['ignored failure', '>&2; exit 1; };', '>&2; true; };'],
  ])('the live image refuses %s in the testuser Codex check', (_name, from, to) => {
    expect(verifiesInheritedCodex(LIVE_DOCKERFILE, planted(repoFile(LIVE_DOCKERFILE), from!, to!))).toBe(false)
  })

  test("the /ci base-build step's BASE_TAG is BASE_IMAGE, and it builds docker/Dockerfile.test.base under that tag", () => {
    const step = repoFile(CI_BASE_BUILD_STEP)
    expect([...step.matchAll(/^\s*BASE_TAG=(\S+)/gm)].map((m) => m[1])).toEqual([BASE_IMAGE])
    expect(step).toContain('-f docker/Dockerfile.test.base -t "${BASE_TAG}" .')
  })

  test("the base's layout: latest runtime and client independent of the host floor, with checked provenance", () => {
    const { args } = baseImage()
    expect(args.AD_VERSION).toBe(CI_AD_RUNTIME_VERSION)
    expect(args.AD_COMMIT).toBe(CI_AD_RUNTIME_COMMIT)
    expect(args.AD_CLIENT_VERSION).toBe(CI_AD_CLIENT_VERSION)
    expect(packageAdPin()).toBe(CI_AD_CLIENT_VERSION)
    expect(CI_AD_CLIENT_VERSION).not.toBe(PHASE1_FLOOR_VERSION)
    expect(baseLayoutProblems(repoFile(BASE_DOCKERFILE))).toEqual([])
  })

  // Each row plants one change in the real base text; the audit must name it.
  test.each<[string, (text: string) => string, string]>([
    ['the release-candidate context back', (t) => planted(planted(t, `FROM ubuntu:22.04 AS ${INSTALL_CONTEXT}`, `FROM ubuntu:22.04 AS agent-director-rc\nFROM ubuntu:22.04 AS ${INSTALL_CONTEXT}`), `--mount=type=bind,from=${INSTALL_CONTEXT},`, `--mount=type=bind,from=agent-director-rc,target=/mnt/agent-director-rc \\\n    --mount=type=bind,from=${INSTALL_CONTEXT},`), 'the named contexts are ["agent-director-rc","agent-director-install"]'],
    ['an unrestricted SHA256SUMS check', (t) => planted(t, '    STAGE=$(mktemp -d); \\', '    sha256sum -c "${INSTALL_CTX}/SHA256SUMS"; \\\n    STAGE=$(mktemp -d); \\'), 'an unrestricted SHA256SUMS check is run'],
    ["a release candidate's version pin", (t) => planted(t, /^ARG AD_VERSION=\S+$/m, `ARG AD_VERSION=${PHASE1_RC_VERSION}`), `AD_VERSION ${PHASE1_RC_VERSION} is not the release-gate runtime`],
    ['the old runtime instead of the release gate\'s', (t) => planted(t, /^ARG AD_VERSION=\S+$/m, `ARG AD_VERSION=${OLD_AD_VERSION}`), `AD_VERSION ${OLD_AD_VERSION} is not the release-gate runtime`],
    ['a foreign runtime commit', (t) => planted(t, /^ARG AD_COMMIT=\S+$/m, `ARG AD_COMMIT=${'0'.repeat(40)}`), 'AD_COMMIT is not the release-gate runtime\'s commit'],
    ['install.sh unchecked', (t) => planted(t, '!= "${AD_INSTALL_SH_SHA256}"', '= ""'), 'install.sh is not checked against AD_INSTALL_SH_SHA256'],
    ['install.sh run without its pinned SHA-256s', (t) => planted(t, / --sha256 "\$\{AD_SHA256\}" --admin-sha256 "\$\{AD_ADMIN_SHA256\}"/g, ''), 'install.sh --from-release runs without --sha256 "${AD_SHA256}", --admin-sha256 "${AD_ADMIN_SHA256}"'],
    ['the binary SHA-256 check dropped', (t) => planted(t, '"${BIN_SHA256}" != "${AD_SHA256}"', '-z "${BIN_SHA256}"'), 'the installed binary is not checked against AD_SHA256'],
    ['the version check dropped', (t) => planted(t, '"${REPORTED_VERSION}" != "${AD_VERSION}"', '-z "${REPORTED_VERSION}"'), 'the installed binary is not checked against AD_VERSION'],
    ['the commit check dropped', (t) => planted(t, '"${REPORTED_COMMIT}" != "${AD_COMMIT}"', '-z "${REPORTED_COMMIT}"'), 'the installed binary is not checked against AD_COMMIT'],
    ['the binary in /usr/local/bin', (t) => planted(t, 'AD_BIN_DIR="${AD_ROOT}/bin"', 'AD_BIN_DIR=/usr/local/bin'), "the release's binary goes to /usr/local/bin/agent-director"],
    ['agent-director-admin installed beside the binary', (t) => planted(t, 'AD_ADMIN_DIR="${AD_ROOT}/admin"', 'AD_ADMIN_DIR="${AD_BIN_DIR}"'), 'agent-director-admin is installed on PATH'],
    ["agent-director-admin's directory on PATH", (t) => planted(t, /^ENV PATH=(\S+)$/m, 'ENV PATH=$1:/opt/agent-director/admin'), 'agent-director-admin is installed on PATH'],
    ['agent-director-admin linked onto PATH', (t) => planted(t, '    chmod -R a+rX "${AD_ROOT}"; \\', '    ln -s "${AD_ADMIN}" /usr/local/bin/agent-director-admin; \\\n    chmod -R a+rX "${AD_ROOT}"; \\'), 'agent-director-admin is put on PATH by'],
    ["the build's agent-director-admin PATH check dropped", (t) => planted(t, 'if command -v agent-director-admin >/dev/null 2>&1; then', 'if false; then'), 'the build does not check that no agent-director-admin is on PATH'],
    ['agent-director-admin left 0700', (t) => planted(t, '    chmod 0755 "${AD_ADMIN_DIR}" "${AD_ADMIN}"; \\', '    chmod 0755 "${AD_ADMIN_DIR}" "${AD_ADMIN}"; \\\n    chmod 0700 "${AD_ADMIN}"; \\'), 'agent-director-admin is left mode 0700, not 0755'],
    ["agent-director-admin's directory left 0700", (t) => planted(t, '    chmod 0755 "${AD_ADMIN_DIR}" "${AD_ADMIN}"; \\', '    chmod 0755 "${AD_ADMIN_DIR}" "${AD_ADMIN}"; \\\n    chmod 0700 "${AD_ADMIN_DIR}"; \\'), "agent-director-admin's directory is left mode 0700, not 0755"],
    ['the global client from a tarball, not npm', (t) => planted(t, /bun add -g --ignore-scripts "agent-director@\$\{AD_(?:CLIENT_)?VERSION\}"/, 'bun add -g --ignore-scripts "${CLIENT_TGZ}"'), 'the package installs are'],
    ['a swap of the global client', (t) => planted(t, '    "${AD_CHECK}" --client "${GLOBAL_CLIENT}"', '    tar -xzf "${CLIENT_TGZ}" -C "${GLOBAL_CLIENT}" --strip-components=1; \\\n    "${AD_CHECK}" --client "${GLOBAL_CLIENT}"'), 'files are written into the global client'],
    ['the global client losing its check', (t) => planted(t, '    "${AD_CHECK}" --client "${GLOBAL_CLIENT}"', '    ls "${GLOBAL_CLIENT}"'), "0 RUNs run the client check's --client, not one"],
    ['the client tarball unchecked', (t) => planted(t, '!= "${AD_CLIENT_TGZ_SHA256}"', '= ""'), 'the npm client tarball is not checked against AD_CLIENT_TGZ_SHA256'],
    ['a kit manifest not checked against the pin', (t) => planted(t, 'grep -Fxq "${digest}  ${asset}"', 'true "${digest}  ${asset}"'), 'the checked kit path lacks grep -Fxq'],
    ['kit bytes unchecked', (t) => planted(t, '"${INSTALL_CTX}/${asset}" | sha256sum --check --status', '"${INSTALL_CTX}/${asset}" | cat'), 'the checked kit path lacks'],
    ['kit mode as the default', (t) => planted(t, 'ARG AD_SOURCE=release', 'ARG AD_SOURCE=kit'), 'the default AD source is not release'],
    ['a candidate overlay on the default path', (t) => planted(t, 'CANDIDATE_OVERLAY=false;', 'CANDIDATE_OVERLAY=true;'), 'only kit mode must mark a candidate overlay'],
  ])('a base with %s is refused', (_name, mutate, problem) => {
    const problems = baseLayoutProblems(mutate(repoFile(BASE_DOCKERFILE)))
    expect(problems.filter((p) => p.includes(problem)).length).toBeGreaterThan(0)
  })

  test("the /ci base-build step extracts install.sh at the release tag it reads from the base's ARG AD_VERSION, passes only that context, fetches nothing and types no commit; a planted release-candidate context, typed commit or fetch is refused", () => {
    const step = repoFile(CI_BASE_BUILD_STEP)
    for (const arg of ['AD_VERSION', 'AD_SHA256']) {
      const lines = repoFile(BASE_DOCKERFILE).split('\n').filter(line => line.startsWith('ARG ' + arg + '='))
      expect(lines).toEqual(['ARG ' + arg + '=' + baseImage().args[arg]])
    }
    expect(ciSkillProblems(step)).toEqual([])
    expect(ciSkillProblems(planted(step, 'readCheckedText(recipe,', 'readFileSync(recipe,'))).toEqual(['AD_VERSION must come only from the checked base recipe'])
    expect(ciSkillProblems(planted(step, 'pins[0].split("=")[1]', '"other"'))).toEqual(['AD_VERSION must come only from the checked base recipe'])
    expect(ciSkillProblems(planted(step, 'AD_TAG="v${AD_VERSION}"', 'AD_TAG="other"'))[0]).toContain('AD_TAG is assigned')

    const context = `--build-context ${INSTALL_CONTEXT}=`
    expect(ciSkillProblems(planted(step, context, `--build-context agent-director-rc="\${CSCB_AD_RC_DIR}" \\\n    ${context}`))).toEqual(['the build contexts are ["agent-director-rc","agent-director-install"], not only agent-director-install'])
    const commit = baseImage().args.AD_COMMIT!
    expect(ciSkillProblems(planted(step, /"\$\{AD_TAG\}:skills\//g, `"${commit}:skills/`))).toEqual([
      `install.sh is extracted with ["${commit}:skills/install-agent-director/install.sh"], not at the release tag`,
      `it types the commit(s) ${commit}`,
    ])
    expect(ciSkillProblems(planted(step, /^(\s*)(AD_INSTALL_CTX="\$\(mktemp)/m, '$1git -C "${CSCB_AD_SRC_DIR}" fetch --tags\n$1$2'))).toEqual([
      'it fetches into agent-director\'s tree: ["git -C \\"${CSCB_AD_SRC_DIR}\\" fetch --tags"]',
    ])
  })

  test("the /ci-live skill downloads the release's linux-amd64 asset into a scratch directory, checks it against the base's AD_SHA256, never runs it, and stages it in both runs; a planted run of it or a release-candidate binary is refused", () => {
    const skill = repoFile(CI_LIVE_SKILL)
    expect(ciLiveSkillProblems(skill)).toEqual([])
    for (const [from, to] of [['pins.value.version', '"other"'], ['pins.value.binarySha256', 'pins.value.adminSha256'],
      ['privateText(root,', 'readFileSync('], ['if (pins.ok)', 'console.log("other"); if (pins.ok)'],
      ['if ! read -r', 'AD_SHA256=other\n   if ! read -r']] as const) {
      expect(ciLiveSkillProblems(planted(skill, from, to))).toEqual(['AD_VERSION and AD_SHA256 must come only from the checked release pins'])
    }
    expect(ciLiveSkillProblems(planted(skill, '!= "${AD_SHA256}"', '!= "other"'))[0]).toContain('not checked against AD_SHA256')
    expect(ciLiveSkillProblems(planted(skill, 'download/v${AD_VERSION}', 'download/latest'))[0]).toContain('the binary is downloaded from')
    expect(ciLiveSkillProblems(planted(skill, '       chmod 0755 "${AD_BIN}"', '       chmod 0755 "${AD_BIN}"\n       "${AD_BIN}" version'))).toEqual([
      'the binary is used beyond its download, check and execute bit: ["\\"${AD_BIN}\\" version"]',
    ])
    expect(ciLiveSkillProblems(planted(skill, `--dry-run ${AGENT_DIRECTOR_BINARY_OPTION} <AD_BIN>`, `--dry-run ${AGENT_DIRECTOR_BINARY_OPTION} "\${CSCB_AD_RC_DIR}/agent-director-linux-amd64"`))[0]).toContain('not the downloaded <AD_BIN>')
  })

  describe('live release recipe with a recording download', () => {
    let home: string
    let root: string
    beforeEach(() => {
      home = realpathSync(mkdtempSync(join(tmpdir(), 'live-pins-')))
      root = join(home, 'repo')
      mkdirSync(root)
    })
    afterEach(() => { rmSync(home, { recursive: true, force: true }) })

    const duplicateVersions: Record<string, string> = {
      'duplicate version': 'ARG AD_VERSION', 'indented version': '  ARG AD_VERSION', 'lowercase version': 'arg ad_version',
      'mixed case version': 'ArG Ad_Version', 'tabbed version': 'ARG\tAD_VERSION',
    }
    test.each(['valid', 'recipe link', 'parent link', 'manifest link', 'lock link', ...Object.keys(duplicateVersions), 'duplicate hash',
      'allocation failure', 'digest mismatch'])('checks %s before staging the asset', fault => {
      const blocks = splitFences(repoFile(CI_LIVE_SKILL)).blocks.filter(b => b.body.includes('AD_BIN_DIR='))
      expect(blocks.map(b => b.info)).toEqual(['bash'])
      const script = blocks[0]!.body
      const bin = join(root, 'tools'), scratch = join(root, 'download'), events = join(root, 'events')
      const asset = join(scratch, 'agent-director-linux-amd64')
      for (const dir of [bin, scratch, join(root, 'docker')]) mkdirSync(dir)
      for (const tool of ['bun', 'sed', 'cut']) symlinkSync(Bun.which(tool)!, join(bin, tool))
      for (const dir of ['ci-live', 'scripts']) symlinkSync(join(REPO, dir), join(root, dir))
      for (const file of [BASE_DOCKERFILE, BASE_DOCKERFILE + '.dockerignore', 'package.json', 'bun.lock']) copyFileSync(join(REPO, file), join(root, file))
      const links: Record<string, string> = { 'recipe link': BASE_DOCKERFILE, 'parent link': 'docker',
        'manifest link': 'package.json', 'lock link': 'bun.lock' }
      if (links[fault]) {
        const path = join(root, links[fault]!)
        renameSync(path, path + '.real')
        symlinkSync(path + '.real', path)
      }
      const pins = baseImage().args
      const duplicate = duplicateVersions[fault]
      if (duplicate || fault === 'duplicate hash') {
        const declaration = duplicate ? duplicate + '=' + pins.AD_VERSION : 'ARG AD_SHA256=' + pins.AD_SHA256
        writeFileSync(join(root, BASE_DOCKERFILE), repoFile(BASE_DOCKERFILE) + '\n' + declaration + '\n')
      }
      // Only the real checked reader, sed and cut are on PATH. Shell
      // functions record the external operations without fetching or running an asset.
      function run(body: string) {
        writeFileSync(events, '')
        const child = spawnSync('/bin/bash', ['-c', body], {
          cwd: root, encoding: 'utf8', timeout: 3000,
          env: hostSafeChildEnv(home, { tools: [], pathDirs: [bin], extras: { TMPDIR: root, CSCB_AD_SRC_DIR: root } }),
        })
        assertNoLeak({ error: child.error, stdout: child.stdout, stderr: child.stderr, events: writtenFile(events) })
        expect(child.error).toBeUndefined()
        expect(child.signal).toBeNull()
        return { child, calls: readFileSync(events, 'utf8').split('\n').filter(Boolean) }
      }
      if (duplicate || fault === 'valid') {
        // Exercise the base builder through its first tag lookup on the same recipe as the live skill.
        const { child, calls } = run(`
          mktemp() { echo "$PWD/download"; }
          rm() { :; }
          git() { echo "git $*" >> events; exit 0; }
          ${repoFile(CI_BASE_BUILD_STEP)}
        `)
        expect(calls).toEqual(duplicate ? [] : [`git -C ${root} rev-parse --verify --quiet refs/tags/v${pins.AD_VERSION}`])
        expect(child.status).toBe(duplicate ? 1 : 0)
        expect(child.stdout).toBe('')
        expect(child.stderr).toBe(duplicate ? 'non-runnable: docker/Dockerfile.test.base sets no ARG AD_VERSION: run /ci from the repo root\n' : '')
      }
      const stubs = `
        git() { echo "git $*" >> events; echo 'readonly RELEASE_REPO_SLUG="fixture/release"'; }
        mktemp() { echo mktemp >> events; ${fault === 'allocation failure' ? 'return 1' : 'echo "$PWD/download"'}; }
        curl() { echo "curl $*" >> events; }
        sha256sum() { echo "sha256sum $*" >> events; echo "${fault === 'digest mismatch' ? 'wrong' : pins.AD_SHA256}  $1"; }
        chmod() { echo "chmod $*" >> events; }
        rm() { echo "rm $*" >> events; }
      `
      const { child, calls } = run(stubs + '\n' + script)
      expect(child.status).toBe(fault === 'allocation failure' ? 2 : 0)
      expect(child.stderr).toBe('')
      if (links[fault] || duplicate || fault === 'duplicate hash') {
        expect(calls).toEqual([])
        expect(child.stdout).toBe('non-runnable: check the base pins and file ownership and links from the repo root\n')
        return
      }
      expect(calls.slice(0, 2)).toEqual([`git -C ${root} show v${pins.AD_VERSION}:skills/install-agent-director/install.sh`, 'mktemp'])
      if (fault === 'allocation failure') {
        expect(calls).toHaveLength(2)
        expect(child.stdout).toBe('')
        return
      }
      expect(calls.slice(2)).toEqual([
        `curl -fsSL -o ${asset} https://github.com/fixture/release/releases/download/v${pins.AD_VERSION}/agent-director-linux-amd64`,
        'sha256sum ' + asset, fault === 'valid' ? 'chmod 0755 ' + asset : 'rm -rf ' + scratch,
      ])
      expect(child.stdout).toBe(fault === 'valid' ? 'release binary: ' + asset + '\n'
        : `non-runnable: the downloaded agent-director-linux-amd64 of v${pins.AD_VERSION} does not match the pinned AD_SHA256 in docker/Dockerfile.test.base\n`)
    })
  })

  test("image files, ci-live/lib modules and skills contain no release-candidate pin, candidate layout or foreign commit", () => {
    const files = rcAuditFiles()
    for (const rel of [BASE_DOCKERFILE, LIVE_DOCKERFILE, AD_CLIENT_CHECK_SOURCE, join('ci-live', 'lib', 'docker.ts'), CI_BASE_BUILD_STEP, CI_SKILL, CI_LIVE_SKILL, DEBUG_SKILL_PATH]) expect(files).toContain(rel)
    const commit = baseImage().args.AD_COMMIT!
    expect(files.flatMap((rel) => rcPinProblems(repoFile(rel), commit, rel).map((p) => `${rel}: ${p}`))).toEqual([])
  })

  test('the stable published pin cannot hide an appended or suffixed candidate pin', () => {
    const base = repoFile(BASE_DOCKERFILE), commit = baseImage().args.AD_COMMIT!
    expect(rcPinProblems(base, commit, BASE_DOCKERFILE)).toEqual([])
    for (const version of [`${CI_AD_CLIENT_VERSION}-rc.1`, `${CI_AD_CLIENT_VERSION}-rc.1.extra`, `${CI_AD_CLIENT_VERSION}-rc.1-other`]) {
      expect(rcPinProblems(`${base}\nARG OTHER_VERSION=${version}\n`, commit, BASE_DOCKERFILE))
        .toContain(`a release-candidate version: ${version}`)
    }
  })

  test('legacy displayed-state fixture has its own release identity and remains off PATH', () => {
    const { args, instructions } = baseImage()
    expect(args.AD_LEGACY_VERSION).toBe(LEGACY_DISPLAYED_STATE_AD_VERSION)
    expect(args.AD_LEGACY_COMMIT).toBe(LEGACY_DISPLAYED_STATE_AD_COMMIT)
    for (const key of ['AD_LEGACY_SHA256', 'AD_LEGACY_ADMIN_SHA256', 'AD_LEGACY_INSTALL_SH_SHA256']) {
      expect(args[key]).toMatch(/^[0-9a-f]{64}$/)
    }
    const text = repoFile(BASE_DOCKERFILE)
    expect(text).toContain('LEGACY_DIR="/opt/agent-director-${AD_LEGACY_VERSION}"')
    expect(text).toContain('LEGACY_URL="https://github.com/gabemahoney/agent-director/releases/download/v${AD_LEGACY_VERSION}"')
    expect(text).toContain('for legacy_bin in "${LEGACY_DIR}/bin/agent-director" "${LEGACY_DIR}/admin/agent-director-admin"')
    expect(text).toContain('.version == $version and .commit == $commit')
    expect(text).toContain('"${LEGACY_DIR}/release.json"')
    expect(instructions.filter(i => i.startsWith('ENV PATH=')).join('\n')).not.toContain('LEGACY')
    expect(instructions.filter(i => i.startsWith('ENV PATH=')).join('\n')).not.toContain(`/opt/agent-director-${LEGACY_DISPLAYED_STATE_AD_VERSION}`)
  })

  test('legacy commit exemption is limited to one exact base ARG; arbitrary or relocated pins still fail', () => {
    const commit = baseImage().args.AD_COMMIT!
    const base = repoFile(BASE_DOCKERFILE)
    const allowed = `ARG AD_LEGACY_COMMIT=${LEGACY_DISPLAYED_STATE_AD_COMMIT}`
    for (const [text, file] of [
      [base.replace(allowed, `ARG AD_LEGACY_COMMIT=${'0'.repeat(40)}`), BASE_DOCKERFILE],
      [base + '\n' + allowed, BASE_DOCKERFILE],
      [allowed, LIVE_DOCKERFILE],
      [base.replace(allowed, `ARG OTHER_COMMIT=${LEGACY_DISPLAYED_STATE_AD_COMMIT}`), BASE_DOCKERFILE],
    ]) expect(rcPinProblems(text!, commit, file!)).toContainEqual(expect.stringContaining("a commit other than the release's"))
    expect(rcPinProblems(base.replace(`ARG AD_LEGACY_VERSION=${LEGACY_DISPLAYED_STATE_AD_VERSION}`,
      `ARG AD_LEGACY_VERSION=${PHASE1_RC_VERSION}`), commit, BASE_DOCKERFILE))
      .toContain(`a release-candidate version: ${PHASE1_RC_VERSION}`)
  })

  /** Another commit, derived from the release's. */
  const otherCommit = (commit: string): string => [...commit].reverse().join('')

  // Each row: a line planted in the real base text (given the release's commit), and what the audit reports.
  test.each<[string, (commit: string) => string, (commit: string) => string[]]>([
    ["a release candidate's version", () => `ARG AD_VERSION=${PHASE1_RC_VERSION}`, () => [`a release-candidate version: ${PHASE1_RC_VERSION}`]],
    ["a commit other than the release's", (c) => `ARG AD_COMMIT=${otherCommit(c)}`, (c) => [`a commit other than the release's: ${otherCommit(c)}`]],
    ["the release candidate's build context", () => '--build-context agent-director-rc="${CSCB_AD_RC_DIR}"', () => ["the release candidate's build context or directory: agent-director-rc", "the release candidate's directory variable: CSCB_AD_RC_DIR"]],
    ['a SHA256SUMS check', () => 'sha256sum -c SHA256SUMS', () => ['an unrestricted SHA256SUMS check is run']],
    ['the swap helper', () => 'COPY docker/rc-client-check.sh /opt/check.sh', () => ['the swap helper: rc-client']],
    ['a release-candidate pin', () => 'ARG AD_RC_COMMIT=x', () => ['a release-candidate pin: AD_RC_COMMIT']],
    ["the contract's release-candidate-counts wording (excepted)", () => `# any ${PHASE1_FLOOR_VERSION}-rc.N counts as ${PHASE1_FLOOR_VERSION} (release candidates included)`, () => []],
  ])('a planted %s in an image file is reported', (_name, line, expected) => {
    const commit = baseImage().args.AD_COMMIT!
    expect(rcPinProblems(`${repoFile(BASE_DOCKERFILE)}\n${line(commit)}\n`, commit, BASE_DOCKERFILE)).toEqual(expected(commit))
  })

  test("no file in the integration tree names the release candidate's old layout: no build context or directory, directory variable, SHA256SUMS, swap helper or pin", () => {
    const files = rcLayoutAuditFiles()
    expect(files).toContain(TEST_1)
    expect(files.flatMap((rel) => rcLayoutProblems(repoFile(rel)).map((p) => `${rel}: ${p}`))).toEqual([])
  })

  // Each row: a line planted in the real test-1 scenario, and what the integration-tree audit reports.
  test.each<[string, () => string, string[]]>([
    ["the release candidate's directory variable", () => 'AD_SRC="${CSCB_AD_RC_DIR}/agent-director-linux-amd64"', ["the release candidate's directory variable: CSCB_AD_RC_DIR"]],
    ["the release candidate's directory", () => 'AD_BIN=/opt/agent-director-rc/bin/agent-director', ["the release candidate's build context or directory: agent-director-rc"]],
    ['a SHA256SUMS check', () => 'sha256sum -c SHA256SUMS', ['a SHA256SUMS file: SHA256SUMS']],
    ['the swap helper', () => 'RC_CHECK=/opt/check/rc-client-check.sh', ['the swap helper: rc-client']],
    ['a release-candidate pin', () => 'echo "${AD_RC_VERSION}"', ['a release-candidate pin: AD_RC_VERSION']],
    ["a scenario's release-candidate version stand-in (allowed)", () => `STANDIN_VERSION="${PHASE1_FLOOR_VERSION}-rc.3"`, []],
  ])('a planted %s in an integration scenario is judged by the integration-tree audit', (_name, line, expected) => {
    expect(rcLayoutProblems(`${repoFile(TEST_1)}\n${line()}\n`)).toEqual(expected)
  })

  test('the 0.10.0 binary is fetched for its pinned release into a directory off PATH', () => {
    const { instructions, args, path } = baseImage()
    const run = runWith(instructions, 'id=gh_token')
    const vars = shellVars(run, args)
    expect(vars.get('AD_TAG')).toBe(`v${args.AD_PREV_VERSION}`)
    expect(run).toContain('/releases/tags/${AD_TAG}"')
    const target = expand(/\s-o\s+"?([^\s";]+)"?/.exec(run)![1]!, vars)
    expect(target).toMatch(/^\/[^$]*\/agent-director$/)
    expect(path).not.toContain(dirname(target))
  })

  test('the 0.10.0 legs are packed at exact versions', () => {
    const { instructions, args } = baseImage()
    expect([args.AD_PREV_VERSION, args.CSCB_PREV_VERSION].map((v) => /^\d+\.\d+\.\d+$/.test(v ?? ''))).toEqual([true, true])
    const pack = runWith(instructions, '"agent-director@${AD_PREV_VERSION}"')
    expect([pack.includes('"agent-director@${AD_PREV_VERSION}"'), pack.includes('"claude-slack-channel-bots@${CSCB_PREV_VERSION}"')]).toEqual([true, true])
  })

  test('the base installs native Claude versions and Codex off PATH, retaining the ordinary stub selection', () => {
    const { instructions, path } = baseImage()
    expect(instructions).toContain('ENV DISABLE_AUTOUPDATER=1')
    expect(instructions).toContain(`RUN bash /opt/cscb-ci/install-real-agents.sh ${MIN_CLAUDE_CODE_VERSION} ${LIVE_CLAUDE_CODE_VERSION} && bash ${CODEX_VERIFIER} --install`)
    expect(path.some(p => /claude-code|codex/.test(p))).toBe(false)
    const ordinary = repoFile('tests/integration/lib/scenario.sh')
    expect(ordinary.includes('_scenario_place "${SCENARIO_FIXTURES}/stub-claude.sh" "${SCENARIO_BIN}/claude"')).toBe(true)
  })

  test('the prior published downgrade package has its own exact version, checksum, manifest and tarball beside the retained 0.10.0 fixture', () => {
    const { instructions, args } = baseImage()
    expect(args.CSCB_PREV_VERSION).toBe('0.10.0')
    expect(args.CSCB_DOWNGRADE_VERSION).toBe('0.18.0')
    expect(args.CSCB_DOWNGRADE_SHA256).toBe('16d102793cc62395b771c431078b4124267b3d11cb8b56e84c48e8910d096b62')
    const run = runWith(instructions, '"claude-slack-channel-bots@${CSCB_DOWNGRADE_VERSION}"')
    expect(run).toContain('npm pack --ignore-scripts --pack-destination "$d" "claude-slack-channel-bots@${CSCB_DOWNGRADE_VERSION}"')
    expect(run).toContain('printf \'%s  %s\\n\' "$CSCB_DOWNGRADE_SHA256" "$f" | sha256sum --check --status')
    expect(run).toContain('test "$(tar -xOf "$f" package/package.json | jq -r .version)" = "$CSCB_DOWNGRADE_VERSION"')
    expect(run).toContain('release.json')
    expect(run).toContain('"published":"2026-10-21T08:49:18.397Z"')
    expect(run).toContain('https://registry.npmjs.org/claude-slack-channel-bots')
    expect(run.indexOf('sha256sum --check --status')).toBeLessThan(run.indexOf('release.json'))
  })

  test('the base installs sqlite3 and file with apt and writes the marker /etc/cscb-ci-image', () => {
    const { instructions } = baseImage()
    const packages = instructions.flatMap((i) => [...i.matchAll(/bash\s+\/opt\/cscb-ci\/ubuntu-apt-install\.sh\s+install((?:\s+[a-z0-9][\w.+-]*)+)/g)].flatMap((m) => m[1]!.trim().split(/\s+/)))
    expect(['sqlite3', 'file'].filter((p) => !packages.includes(p))).toEqual([])
    expect(instructions.filter((i) => /^RUN\s.*>\s*\/etc\/cscb-ci-image(\s|$)/.test(i)).length).toBe(1)
  })

  test("Dockerfile.live copies the staged binary over the base's default binary and checks that it is the first agent-director on PATH", () => {
    const bin = join(baseImage().binDir, 'agent-director')
    const live = dockerInstructions(LIVE_DOCKERFILE)
    expect(live.filter((i) => i.startsWith('COPY --from=agent-director-bin '))).toEqual([`COPY --from=agent-director-bin agent-director ${bin}`])
    expect(runWith(live, 'command -v agent-director')).toContain(`if [ "$(command -v agent-director)" != ${bin} ]`)
    expect(live.filter((i) => i.includes('/usr/local/bin/agent-director'))).toEqual([])
  })

  test.each(['cscb-live-helpers.sh', 'cscb-live-preflight.sh', 'entrypoint.sh'])("docker/live/%s's PATH lines start with the base's default binary directory", (file) => {
    const { binDir } = baseImage()
    const firsts = [...repoFile(join('docker', 'live', file)).matchAll(/^\s*export PATH="([^"]*)"/gm)].map((m) => m[1]!.split(':')[0])
    expect(firsts.length).toBeGreaterThan(0)
    expect(firsts.filter((dir) => dir !== binDir)).toEqual([])
  })
})

describe('native agent installers and contained heavy image', () => {
  function nativeProblems(claude: string, codex: string): string[] {
    const problems: string[] = []
    for (const [name, text] of [['Claude', claude], ['Codex', codex]]) {
      if (!text!.includes('[[ -e /etc/cscb-ci-image ]]')) problems.push(`${name} lacks the container refusal`)
      if (/^\s*(?:export\s+)?PATH=|\bln\s+-s|npm\s+install\s+.*claude-code/m.test(name === 'Codex' ? text!.replace('ln -s bin/codex "$dir/codex"', '') : text!)) problems.push(`${name} installs a launcher or changes PATH`)
    }
    for (const fragment of [
      'dir="/opt/claude-code/${version}"',
      '"$release_root/$version/manifest.json"',
      '.platforms["linux-x64"].checksum',
      '"$release_root/$version/linux-x64/claude"',
      'sha256sum --check --status',
      'DISABLE_AUTOUPDATER=1 "$dir/claude" --version',
      '[[ "${actual%% *}" == "$version" ]]',
    ]) if (!claude.includes(fragment)) problems.push(`Claude lacks ${fragment}`)
    const pins = codex.match(/^(?:version|target|archive_sha256|package_sha256)=.*$/gm)
    if (JSON.stringify(pins) !== JSON.stringify([
      `version=${CODEX_RELEASE.version}`, `target=${CODEX_RELEASE.target}`,
      `archive_sha256=${CODEX_RELEASE.archiveSha256}`, `package_sha256=${PACKAGE_SHA256}`,
    ])) problems.push('Codex native release pins')
    if (/\bnpm\b|@openai\/codex|--version|codex-cli/.test(instructionsOf(codex).join('\n'))) problems.push('Codex uses npm or a version banner')
    return problems
  }
  const claude = () => repoFile('docker/install-real-agents.sh')
  const codex = () => repoFile('docker/install-real-codex.sh')
  // Derived from the verified release tree, independent of the image and the synthetic pins below.
  const PACKAGE_SHA256 = 'cb25bceb2f99b367dcc3d5eae0768d24a0eb0873210a4e6a1183126af4ac9e9b'

  test('pins the published native Codex archive, complete package and live verifier alongside the independent Claude checks', () => {
    expect(CODEX_RELEASE.version).toBe('0.179.0')
    expect(CODEX_RELEASE.target).toBe('x86_64-unknown-linux-musl')
    expect(CODEX_RELEASE.archiveSha256).toBe('415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf')
    expect(CODEX_RELEASE.executable).toBe(`/opt/codex/${CODEX_RELEASE.version}/bin/codex`)
    expect(CODEX_NATIVE).toBe(`/opt/codex/${CODEX_RELEASE.version}/codex`)
    expect(CODEX_VERIFIER).toBe('/opt/cscb-ci/install-real-codex.sh')
    expect(nativeProblems(claude(), codex())).toEqual([])
  })

  test.each([
    ['Claude checksum omitted', 'claude', 'sha256sum --check --status', 'true'],
    ['Claude version verification omitted', 'claude', '[[ "${actual%% *}" == "$version" ]]', 'true'],
    ['Codex wrong release', 'codex', `version=${CODEX_RELEASE.version}`, 'version=0.0.1'],
    ['Codex unpinned archive', 'codex', CODEX_RELEASE.archiveSha256, '0'.repeat(64)],
    ['Codex image-supplied package digest', 'codex', PACKAGE_SHA256, '$(package_digest)'],
    ['Codex npm install', 'codex', 'install_release() {', 'install_release() {\n    npm install @openai/codex'],
    ['Codex banner probe', 'codex', 'verify "$dir/codex"', '"$dir/codex" --version'],
    ['Claude installer on host', 'claude', '[[ -e /etc/cscb-ci-image ]]', 'true'],
    ['Codex installer on host', 'codex', '[[ -e /etc/cscb-ci-image ]]', 'true'],
    ['Codex on PATH', 'codex', 'set -euo pipefail', 'set -euo pipefail\nexport PATH=/opt/codex:$PATH'],
  ])('rejects %s', (_name, file, from, to) => {
    const changed = planted(file === 'claude' ? claude() : codex(), from!, to!)
    expect(nativeProblems(file === 'claude' ? changed : claude(), file === 'codex' ? changed : codex()).length).toBeGreaterThan(0)
  })

  describe('synthetic Codex release (no native qualification)', () => {
    let root: string
    beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-archive-'))) })
    afterEach(() => { rmSync(root, { recursive: true, force: true }) })

    const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
    const instrumented = '#!/bin/sh\nprintf "called\\n" >> "$HOME/events/executed"\n'
    const impostor = instrumented + `echo "codex-cli ${CODEX_RELEASE.version}"\n`
    const voice = 'codex-resources/voice/models/synthetic.bin'

    function fixture(manifestVersion: string = CODEX_RELEASE.version) {
      const bin = join(root, 'tools'), events = join(root, 'events'), tree = join(root, 'release')
      const archive = join(root, 'download.tar.gz'), marker = join(root, 'cscb-ci-image')
      const dir = join(root, 'opt/codex', CODEX_RELEASE.version), record = join(dir, 'release.json')
      const selected = join(bin, 'codex')
      for (const path of [bin, events, tree]) mkdirSync(path)
      writeFileSync(marker, 'synthetic image')
      // Only these utilities and the adapters below are reachable on PATH.
      for (const name of ['bash', 'cp', 'mkdir', 'mktemp', 'rm', 'ln', 'readlink', 'cmp', 'find', 'sort', 'sha256sum', 'jq', 'gzip', 'tar']) {
        const path = Bun.which(name)
        if (!path) throw new Error(`missing fixture utility: ${name}`)
        symlinkSync(path, join(bin, name === 'tar' ? 'real-tar' : name))
      }
      const adapter = (name: string, script: string) => writeFileSync(join(bin, name), '#!/bin/bash\nset -eu\n' + script, { mode: 0o700 })
      adapter('uname', 'echo "Linux x86_64"')
      adapter('tar', 'echo unpack >> "$HOME/events/unpacked"\nexec real-tar "$@"')
      adapter('curl', `[[ $# == 7 && "$1 $2 $3 $4 $5" == "-q -fsSL --proto =https -o" && "$6" == "$TMPDIR"/*/* ]]
echo "$7" >> "$HOME/events/downloads"
cp "$HOME/download.tar.gz" "$6"`)
      symlinkSync(join(dir, 'codex'), selected)

      function run(command: string, ...args: string[]) {
        const child = spawnSync('/bin/bash', ['-c', command, 'fixture', ...args], {
          cwd: root, encoding: 'utf8', timeout: 3000,
          env: hostSafeChildEnv(root, { tools: [], pathDirs: [bin], extras: { TMPDIR: root } }),
        })
        assertNoLeak({ error: child.error, stdout: child.stdout, stderr: child.stderr,
          events: writtenFile(events), proof: existsSync(record) ? writtenFile(record) : undefined })
        expect(child.error).toBeUndefined()
        expect(child.signal).toBeNull()
        expect(existsSync(join(events, 'executed'))).toBe(false)
        return { status: child.status, stdout: child.stdout, stderr: child.stderr }
      }

      // Build the expected tree digest independently from the fixture's member
      // list. Asking the installer for it would hide a dropped subtree.
      const records: string[] = []
      for (const path of ['bin', 'codex-path', 'codex-resources', 'codex-resources/voice', 'codex-resources/voice/models']) {
        mkdirSync(join(tree, path))
        chmodSync(join(tree, path), 0o755)
        records.push(`d 755 ${path}\0`)
      }
      const files: Record<string, string> = {
        'bin/codex': instrumented + 'echo "different banner"\nexit 73\n',
        'bin/codex-code-mode-host': instrumented + 'exit 74\n',
        'bin/codex-exec-server': instrumented + 'exit 75\n',
        'codex-path/rg': instrumented + 'exit 76\n',
        'codex-resources/bwrap': instrumented + 'exit 77\n',
        [voice]: 'synthetic resource',
        'codex-package.json': JSON.stringify({ version: manifestVersion, target: CODEX_RELEASE.target, entrypoint: 'bin/codex' }),
      }
      for (const [path, bytes] of Object.entries(files)) {
        const mode = bytes.startsWith('#!') ? 0o755 : 0o644
        writeFileSync(join(tree, path), bytes)
        chmodSync(join(tree, path), mode)
        records.push(`f ${mode.toString(8)} ${path}\0`, `${sha(bytes)}  ${path}\0`)
      }
      expect(run('real-tar -czf download.tar.gz -C release .').status).toBe(0)
      const archiveSha256 = sha(readFileSync(archive))
      const proof = JSON.stringify({ ...CODEX_RELEASE, archiveSha256, executable: join(dir, 'bin/codex') }) + '\n'
      // Remap only the two image paths and the pins for our local bytes.
      const source = planted(codex(), '/etc/cscb-ci-image', '"$HOME/cscb-ci-image"')
        .replace('dir="/opt/codex/', 'dir="$HOME/opt/codex/')
        .replace('mkdir -p /opt/codex', 'mkdir -p "$HOME/opt/codex"')
        .replace(CODEX_RELEASE.archiveSha256, archiveSha256)
        .replace(PACKAGE_SHA256, sha(records.sort().join('')))
      expect(source).not.toMatch(/\/etc\/cscb-ci-image|(?<!\$HOME)\/opt\/codex/)
      const install = (script = source) => run(script, '--install')
      const verify = (script = source) => run(script, '--verify', join(dir, 'codex'))
      const verifyPath = (script = source) => run('set -- --verify "$(command -v codex)"\n' + script)
      const success = { status: 0, stdout: proof, stderr: '' }
      return { archive, archiveSha256, dir, events, marker, record, selected, source, install, verify, verifyPath, success }
    }

    function refused(reason: string) {
      return { status: 1, stdout: '', stderr: expect.stringContaining(reason) }
    }
    function installed() {
      const f = fixture()
      expect(f.install()).toEqual(f.success)
      return f
    }

    test('installs the complete native layout and verifies the selected link without requesting a banner or re-downloading', () => {
      const f = installed()
      expect(realpathSync(f.selected)).toBe(join(f.dir, 'bin/codex'))
      expect(readFileSync(f.record, 'utf8')).toBe(f.success.stdout)
      expect(readFileSync(join(f.dir, voice), 'utf8')).toBe('synthetic resource')
      assertNoLeak(writtenFile(f.dir))
      expect(f.verifyPath()).toEqual(f.success)
      expect(readFileSync(join(f.events, 'downloads'), 'utf8')).toBe(
        `https://github.com/openai/codex/releases/download/rust-v${CODEX_RELEASE.version}/codex-package-${CODEX_RELEASE.target}.tar.gz\n`)
      expect(readFileSync(join(f.events, 'unpacked'), 'utf8')).toBe('unpack\n')
    })

    test('without the CI marker both operations refuse before any download, extraction or execution', () => {
      const f = fixture()
      rmSync(f.marker)
      for (const result of [f.install(), f.verify()]) expect(result).toEqual({ status: 2, stdout: '', stderr: '' })
      expect(readdirSync(f.events)).toEqual([])
    })

    // Change only gzip mtime. The tar stream and all installed hashes still match.
    function repack(archive: string) {
      const bytes = readFileSync(archive)
      bytes[4] ^= 1
      writeFileSync(archive, bytes)
      return sha(bytes)
    }

    test('a wrong archive digest refuses before extraction even when the package bytes would verify', () => {
      const f = fixture()
      repack(f.archive)
      expect(f.install()).toEqual(refused('archive checksum mismatch'))
      expect(readdirSync(f.events)).toEqual(['downloads'])
      expect(existsSync(f.dir)).toBe(false)
      expect(f.install(planted(f.source, 'sha256sum --check --status', 'sha256sum >/dev/null'))).toEqual(f.success)
    })

    test('a wrong version in a digest-matching package is refused at install time', () => {
      const f = fixture('0.0.1')
      expect(f.install()).toEqual(refused('release manifest mismatch'))
    })

    test('a cached checker can certify its own archive, but the checkout pin refuses that same installation', () => {
      const f = fixture()
      const staleDigest = repack(f.archive)
      const stale = planted(f.source, f.archiveSha256, staleDigest)
      const oldProof = { ...f.success, stdout: planted(f.success.stdout, f.archiveSha256, staleDigest) }
      expect(f.install(stale)).toEqual(oldProof)
      expect(f.verifyPath(stale)).toEqual(oldProof)
      expect(f.verifyPath()).toEqual(refused('release provenance mismatch'))
    })

    test('a different PATH executable fails even with identical bytes unless selection verification is bypassed', () => {
      const f = installed()
      expect(f.verifyPath()).toEqual(f.success)
      rmSync(f.selected)
      copyFileSync(join(f.dir, 'bin/codex'), f.selected)
      expect(f.verifyPath()).toEqual(refused('executable selection mismatch'))
      expect(f.verifyPath(planted(f.source, 'verify "$2"', 'verify "$dir/codex"'))).toEqual(f.success)
    })

    test.each([
      ['missing CLI', 'bin/codex', 'remove', 'executable selection mismatch'],
      ['non-executable CLI', 'bin/codex', 'mode', 'executable selection mismatch'],
      ['wrong CLI with the expected banner', 'bin/codex', 'replace', 'package contents or permissions mismatch'],
      ['missing Code Mode host', 'bin/codex-code-mode-host', 'remove', 'package contents or permissions mismatch'],
      ['non-executable Code Mode host', 'bin/codex-code-mode-host', 'mode', 'package contents or permissions mismatch'],
      ['linked Code Mode host', 'bin/codex-code-mode-host', 'link', 'package contents or permissions mismatch'],
      ['substituted exec server', 'bin/codex-exec-server', 'replace', 'package contents or permissions mismatch'],
      ['substituted rg', 'codex-path/rg', 'replace', 'package contents or permissions mismatch'],
      ['substituted sandbox', 'codex-resources/bwrap', 'replace', 'package contents or permissions mismatch'],
      ['missing voice resource', voice, 'remove', 'package contents or permissions mismatch'],
      ['stale release version', 'release.json', 'version', 'release provenance mismatch'],
    ])('verification refuses a %s without executing package code', (_name, member, fault, reason) => {
      const f = installed()
      const file = join(f.dir, member!)
      if (fault === 'remove' || fault === 'link') rmSync(file)
      if (fault === 'link') symlinkSync('codex', file)
      if (fault === 'mode') chmodSync(file, 0o644)
      if (fault === 'replace') writeFileSync(file, impostor)
      if (fault === 'version') writeFileSync(file, planted(f.success.stdout, CODEX_RELEASE.version, '0.0.1'))
      expect(f.verify()).toEqual(refused(reason!))
      if (member === 'bin/codex-exec-server') {
        const bypass = planted(f.source, '== "$package_sha256"', '== "${digest%% *}"')
        expect(f.verify(bypass)).toEqual(f.success)
      }
    })
  })

  test('the heavy image copies only the checkout verifier, packed package, login helpers, test tree and entrypoints, and accepts credentials solely at run time', () => {
    const instructions = dockerInstructions('docker/Dockerfile.real-agent')
    expect(instructions.filter(i => /^(?:COPY|ADD)\s/.test(i))).toEqual([
      CODEX_COPY, 'COPY package.tgz /tmp/package.tgz', 'COPY package.tgz /opt/cscb-ci/package.tgz',
      'COPY ci-live/lib/codex-auth.ts ci-live/lib/codex-login-bridge.ts ci-live/lib/credential-text.ts /ci-live/lib/',
      'COPY scripts/codex-auth-evidence.ts /opt/cscb-ci/', 'COPY tests /tests',
      'COPY docker/real-agent-job.sh /opt/cscb-ci/real-agent-job.sh',
      'COPY docker/real-agent-codex-job.sh /opt/cscb-ci/real-agent-codex-job.sh',
    ])
    expect(instructions.filter(i => /^(?:ARG|ENV)\s/.test(i) && /API_KEY|TOKEN|CI_ANTHROPIC/.test(i))).toEqual([])
    expect(instructions).toContain('ENTRYPOINT ["bash", "/opt/cscb-ci/real-agent-job.sh"]')
    const job = repoFile('docker/real-agent-job.sh')
    expect(job).toContain('[[ -e /etc/cscb-ci-image ]] || exit 2')
    expect(job).toContain('gosu testuser bun install /tmp/package.tgz')
    expect(job).toContain('gosu testuser /opt/agent-director/check/ad-client-check.sh --package /test-repo/node_modules/claude-slack-channel-bots')
    expect(job).toContain('"/opt/claude-code/$version/claude" --version')
    expect(job).toContain('if int(rc)!=0 or not valid: sys.exit(1)')
    expect(job).not.toMatch(/^\s*(?:agent-director|tmux|claude)\s/m)
  })
})

// ---------------------------------------------------------------------------
// The client under test (source audit of the check, Dockerfile.live and test-1)
// ---------------------------------------------------------------------------

const LIVE_DOCKERFILE = join('docker', 'Dockerfile.live')
const TEST_1 = join('tests', 'integration', 'test-1-install-startup.sh')

/**
 * What in a client-check script text writes outside its own scratch
 * directory: a file-writing statement (cp, mv, rm, tar, ln, rsync, install,
 * unzip) or `mkdir` that does not work in `${SCRATCH}` or names the client or
 * the package, a redirection to a file outside `${SCRATCH}` (or /dev/null),
 * or a package manager's install. Empty for a check that changes nothing.
 */
function checkOnlyProblems(text: string): string[] {
  const lines = text.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  const statements = shellStatements(instructionsOf(lines.join('\n')))
  const writes = statements.filter((s) => (FILE_WRITE.test(s) || /^mkdir\s/.test(s)) && (!s.includes('${SCRATCH}') || /\$\{(CLIENT_DIR|TARGET|ENTRY)\}|node_modules/.test(s)))
  const redirects = lines.filter((l) => !l.includes('((')).flatMap((l) => [...l.matchAll(/(?:^|[\s)])\d?>>?\s*(?!&)("[^"]*"|[^\s;|&)]+)/g)].map((m) => m[1]!))
    .filter((target) => !target.startsWith('"${SCRATCH}/') && target !== '/dev/null')
  const managers = statements.filter((s) => PACKAGE_MANAGER_RUN.test(s))
  return [
    ...writes.map((s) => `writes files: ${s}`),
    ...redirects.map((target) => `redirects into ${target}`),
    ...managers.map((s) => `runs a package manager: ${s}`),
  ]
}

/**
 * What is wrong with a Dockerfile.live text's client check: empty when it
 * reads no package.json, its one package install is Claude Code's (no
 * agent-director), and after staging its binary and checking it is first on
 * PATH it runs `AD_CLIENT_CHECK --client` once, on the base's global client,
 * stopping the build when it fails, and writes nothing into a client (no swap).
 */
function liveClientCheckProblems(text: string): string[] {
  const problems: string[] = []
  const live = instructionsOf(text)
  if (live.some((i) => i.includes('package.json'))) problems.push('it reads a package.json')
  const installs = shellStatements(live).filter((s) => /\b(npm|npx|bunx?|pnpm|yarn)\s/.test(s) || s.includes('agent-director@'))
  if (JSON.stringify(installs) !== JSON.stringify([PINNED_CLAUDE_CODE_INSTALL])) problems.push(`the package installs are ${JSON.stringify(installs)}, not only Claude Code's`)
  const runs = runsWith(live, 'command -v agent-director')
  if (runs.length !== 1) return [...problems, `${runs.length} RUNs check the staged binary, not one`]
  const run = runs[0]!
  if (live.indexOf(run) < live.findIndex((i) => i.startsWith('COPY --from=agent-director-bin '))) problems.push('the check runs before the binary is staged')
  const statements = shellStatements([run])
  const checkRe = new RegExp(`^if ! "?${escapeRegExp(AD_CLIENT_CHECK)}"? --client "?([^\\s"]+)"?$`)
  const checks = statements.flatMap((s, i) => checkRe.test(s) ? [i] : [])
  if (checks.length !== 1) problems.push(`${checks.length} runs of ${AD_CLIENT_CHECK} --client, not one`)
  else {
    const at = checks[0]!
    if (checkRe.exec(statements[at]!)![1] !== GLOBAL_CLIENT_DIR) problems.push(`the check runs on ${checkRe.exec(statements[at]!)![1]}, not the base's global client`)
    if (at < statements.findIndex((s) => s.includes('command -v agent-director'))) problems.push('the check runs before the staged binary is found first on PATH')
    if (ifBody(statements, at).filter((s) => s.depth === 0).at(-1)?.text !== 'exit 1') problems.push('a failed check does not stop the build')
  }
  const swaps = swapStatements(statements, /node_modules|agent-director\/client/)
  if (swaps.length > 0) problems.push(`files are written into a client: ${JSON.stringify(swaps)}`)
  return problems
}

/**
 * What is wrong with a test-1 text's client check: empty when, directly after
 * `bun install /tmp/package.tgz` in /test-repo, it runs `AD_CLIENT_CHECK
 * --package` on the installed package (plain assignments and the exact
 * candidate-only installer between) and
 * fails the test when the check fails; its one package install is the
 * package's; and nothing writes into node_modules (no swap).
 */
function test1ClientCheckProblems(text: string): string[] {
  const problems: string[] = []
  const lines = instructionsOf(text)
  const install = lines.findIndex((l) => /^bun install \/tmp\/package\.tgz\s/.test(l))
  if (install < 0) return ['no bun install /tmp/package.tgz']
  const repoDir = lines.slice(0, install).flatMap((l) => /^cd (\/\S+)$/.exec(l)?.[1] ?? []).at(-1)
  if (repoDir !== '/test-repo') problems.push(`the package is installed in ${repoDir}, not /test-repo`)
  const vars = new Map<string, string>()
  let at = install + 1
  for (let m; (m = /^([A-Z_][A-Z0-9_]*)=([^\s$"'`;()]+)$/.exec(lines[at] ?? '')); at++) vars.set(m[1]!, m[2]!)
  // b.r6d route-a decision: a supplied candidate tarball replaces only the
  // private integration dependency. Ordinary release installs remain as-is.
  // Permit exactly this checked helper at this boundary, not arbitrary swaps.
  const candidateCall = /^bash "\$\{FIXTURES\}\/install-candidate-client\.sh" "\$\{INSTALLED_PKG\}"\s+\|\| fail "candidate client overlay failed"$/
  const candidateCalls = lines.filter(line => line.includes('install-candidate-client.sh'))
  if (candidateCall.test(lines[at] ?? '')) at++
  if (candidateCalls.length > 0 && (candidateCalls.length !== 1 || !candidateCall.test(lines[at - 1] ?? ''))) {
    problems.push('candidate client install is not the one guarded pre-check step')
  }
  const call = /^if ! (?:\w+=\$\()?"?([^\s"]+)"? --package "?([^\s")]+)"?[\s)].*; then$/.exec(lines[at] ?? '')
  const pkgName = JSON.parse(repoFile('package.json')).name as string
  if (call === null || expand(call[1]!, vars) !== AD_CLIENT_CHECK || expand(call[2]!, vars) !== join(repoDir ?? '', 'node_modules', pkgName)) {
    problems.push(`directly after the install, ${JSON.stringify(lines[at])} is not ${AD_CLIENT_CHECK} --package on the installed package`)
  } else if (lines.slice(at + 1, lines.indexOf('fi', at)).filter((l) => /^fail\s/.test(l)).length !== 1) {
    problems.push('a failed check does not fail the test')
  }
  const statements = shellStatements(lines)
  const installs = statements.filter((s) => PACKAGE_MANAGER_RUN.test(s))
  if (JSON.stringify(installs) !== JSON.stringify(['bun install /tmp/package.tgz'])) problems.push(`the package installs are ${JSON.stringify(installs)}, not only the package's`)
  const swaps = swapStatements(statements, /node_modules|agent-director/)
  if (swaps.length > 0) problems.push(`files are written into the installed package: ${JSON.stringify(swaps)}`)
  return problems
}

/** Explicit candidate exception retains the provenance check for ordinary runs. */
function candidateClientInstallProblems(text: string): string[] {
  const required = [
    '[[ -f /etc/cscb-ci-image && $# == 1 ]] || exit 70',
    'record=/opt/agent-director/client/release.json',
    // Only a boolean candidate_overlay is an overlay, as docker/ad-client-check.sh and check_ad_runtime read it.
    '[[ "$(jq \'.candidate_overlay == true\' "${record}")" == true ]] || exit 0',
    '[[ "$1" == /test-repo/node_modules/claude-slack-channel-bots ]] || exit 70',
    'target=$1/node_modules/agent-director',
    'tar -xzf /opt/agent-director/client/candidate.tgz -C "${target}" --strip-components=1 --no-same-owner',
  ]
  const lines = text.split('\n').map(line => line.trim())
  const problems = required.filter(line => !lines.includes(line)).map(line => `missing candidate boundary: ${line}`)
  const guard = lines.indexOf(required[2])
  const firstWrite = lines.findIndex(line => /\b(?:rm|mkdir|tar)\b/.test(line) && !line.startsWith('#'))
  if (guard < 0 || firstWrite <= guard) problems.push('candidate no-op guard must precede every write')
  return problems
}

describe('the client under test (source audit)', () => {
  test('the client check changes nothing: it writes only in its own scratch directory and runs no package manager; a planted copy over the client, removal or write into it is reported', () => {
    expect(statSync(join(REPO, AD_CLIENT_CHECK_SOURCE)).isFile()).toBe(true)
    const script = repoFile(AD_CLIENT_CHECK_SOURCE)
    expect(checkOnlyProblems(script)).toEqual([])
    const before = '# --- 4 exports'
    expect(checkOnlyProblems(planted(script, before, `cp -a "\${SCRATCH}/tarball/." "\${CLIENT_DIR}/"\n${before}`))).toEqual(['writes files: cp -a "${SCRATCH}/tarball/." "${CLIENT_DIR}/"'])
    expect(checkOnlyProblems(planted(script, before, `rm -rf "\${CLIENT_DIR}"\n${before}`))).toEqual(['writes files: rm -rf "${CLIENT_DIR}"'])
    expect(checkOnlyProblems(planted(script, before, `jq . "\${AD_TGZ}" > "\${CLIENT_DIR}/package.json"\n${before}`))).toEqual(['redirects into "${CLIENT_DIR}/package.json"'])
    expect(checkOnlyProblems(planted(script, before, `bun add "agent-director@\${AD_VERSION}"\n${before}`))).toEqual(['runs a package manager: bun add "agent-director@${AD_VERSION}"'])
  })

  test("Dockerfile.live copies no package.json, installs no agent-director (its one package install is Claude Code's), and after staging its binary runs AD_CLIENT_CHECK --client on the base's global client, stopping the build when it fails", () => {
    expect(liveClientCheckProblems(repoFile(LIVE_DOCKERFILE))).toEqual([])
  })

  test.each<[string, (text: string) => string, string]>([
    ['its client check gone', (t) => planted(t, `${AD_CLIENT_CHECK} --client`, '/bin/true --client'), `0 runs of ${AD_CLIENT_CHECK} --client, not one`],
    ['a swap before its check', (t) => planted(t, `    if ! ${AD_CLIENT_CHECK} --client`, `    cp -a /opt/agent-director/client/agent-director/. ${GLOBAL_CLIENT_DIR}/; \\\n    if ! ${AD_CLIENT_CHECK} --client`), 'files are written into a client'],
    ['an agent-director install', (t) => planted(t, `    ${PINNED_CLAUDE_CODE_INSTALL}; \\`, `    bun add -g "agent-director@${PHASE1_RC_VERSION}"; \\\n    ${PINNED_CLAUDE_CODE_INSTALL}; \\`), 'the package installs are'],
    ['a failed check that does not stop the build', (t) => planted(t, /(fi; \\\n {8})exit 1; \\\n(\s+fi; \\\n\s+rm -f)/, '$1true; \\\n$2'), 'a failed check does not stop the build'],
  ])('a Dockerfile.live with %s is refused', (_name, mutate, problem) => {
    const problems = liveClientCheckProblems(mutate(repoFile(LIVE_DOCKERFILE)))
    expect(problems.filter((p) => p.includes(problem)).length).toBeGreaterThan(0)
  })

  /** The check's ERROR lines (one per step, its refusal and a usage error) that Dockerfile.live `text` routes to a line naming --agent-director-binary. */
  function routedToOption(text: string): string[] {
    const run = runWith(instructionsOf(text), 'command -v agent-director')
    const echoed = '"((?:[^"\\\\]|\\\\.)*)"'
    const routes = [...run.matchAll(new RegExp(`\\b(?:if|elif)\\s+grep\\s+-qE\\s+'([^']*)'\\s+\\S+;\\s*then\\s+echo\\s+${echoed}`, 'g'))].map((m) => ({ re: new RegExp(m[1]!), text: m[2]! }))
    const fallback = new RegExp(`\\belse\\s+echo\\s+${echoed}`).exec(run)?.[1]
    expect(routes.length).toBeGreaterThan(0)
    expect(fallback).toBeDefined()
    const lineFor = (error: string) => routes.find((r) => r.re.test(error))?.text ?? fallback!

    // Every step the check fails at, in the check's own ERROR shape, plus its usage and refusal lines.
    const script = repoFile(AD_CLIENT_CHECK_SOURCE).split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
    const prefix = /\becho "(ERROR: [^"$]+) \$1: \$2"/.exec(script)?.[1]
    expect(prefix).toBeDefined()
    const steps = [...new Set([...script.matchAll(/\bfail (?:'([^']+)'|(\w+))\s/g)].map((m) => m[1] ?? m[2]!))]
    expect(steps).toEqual(expect.arrayContaining(['5 (binary)', '6 (floor)', '7 (client-create)']))
    const name = basename(AD_CLIENT_CHECK)
    const errors = [
      ...steps.map((step) => `${prefix} ${step}: what differs`),
      `ERROR: ${name}: /etc/cscb-ci-image is absent: this check runs only in a cscb-ci image (it runs agent-director); refusing to run`,
      `ERROR: ${name}: unknown mode --x (usage: ${name} --package <dir> | --client <dir>)`,
    ]
    return errors.filter((e) => lineFor(e).includes(AGENT_DIRECTOR_BINARY_OPTION))
  }

  test("Dockerfile.live's failed-check line names --agent-director-binary only for the check's step 5 (binary), routing each ERROR line the check can print; a route that sends the floor step there is refused", () => {
    const text = repoFile(LIVE_DOCKERFILE)
    const binaryOnly = routedToOption(text)
    expect(binaryOnly.length).toBe(1)
    expect(binaryOnly[0]).toMatch(/ 5 \(binary\): what differs$/)
    expect(routedToOption(planted(text, /check 5 '/, "check [56] '")).length).toBe(2)
  })

  test("test-1 checks the installed package directly after install and the exact guarded candidate exception; ordinary runs preserve npm client provenance", () => {
    expect(test1ClientCheckProblems(repoFile(TEST_1))).toEqual([])
    expect(candidateClientInstallProblems(repoFile('tests/integration/fixtures/install-candidate-client.sh'))).toEqual([])
  })

  test('candidate exception refuses a missing no-op guard, a guard that takes a string "true" as an overlay, an ordinary client target and a replacement source', () => {
    const source = repoFile('tests/integration/fixtures/install-candidate-client.sh')
    for (const mutated of [
      source.replace('== true ]] || exit 0', '== true ]] || true'),
      source.replace("jq '.candidate_overlay == true'", () => "jq -r '.candidate_overlay // false'"),
      source.replace('target=$1/node_modules/agent-director', 'target=/test-repo/node_modules/agent-director'),
      source.replace('/opt/agent-director/client/candidate.tgz', '/tmp/unrecorded.tgz'),
    ]) expect(candidateClientInstallProblems(mutated).length).toBeGreaterThan(0)
    const call = 'bash "${FIXTURES}/install-candidate-client.sh" "${INSTALLED_PKG}"'
    expect(test1ClientCheckProblems(repoFile(TEST_1).replace(call, call + '\n' + call)).length).toBeGreaterThan(0)
  })

  test.each<[string, (text: string) => string, string]>([
    ['its client check gone', (t) => planted(t, '"${AD_CLIENT_CHECK}" --package', 'true --package'), `is not ${AD_CLIENT_CHECK} --package on the installed package`],
    ['a swap after the install', (t) => planted(t, /^AD_CLIENT_CHECK=/m, 'cp -a /opt/agent-director/client/agent-director/. /test-repo/node_modules/agent-director/\nAD_CLIENT_CHECK='), 'files are written into the installed package'],
    ['a failed check that does not fail the test', (t) => planted(t, 'fail "the agent-director client check', 'echo "the agent-director client check'), 'a failed check does not fail the test'],
    ['an agent-director install', (t) => planted(t, /^AD_CLIENT_CHECK=/m, `bun add "agent-director@${PHASE1_RC_VERSION}"\nAD_CLIENT_CHECK=`), 'the package installs are'],
  ])('a test-1 with %s is refused', (_name, mutate, problem) => {
    const problems = test1ClientCheckProblems(mutate(repoFile(TEST_1)))
    expect(problems.filter((p) => p.includes(problem)).length).toBeGreaterThan(0)
  })

  test("test-1 runs the Phase 1 class-check fixture with bun on the same installed package directly after the AD_CLIENT_CHECK --package check and before its other steps, and fails the test with the fixture's first FAIL line when it fails", () => {
    const lines = dockerInstructions(TEST_1)
    const helper = lines.findIndex((l) => /^if ! /.test(l) && l.includes(' --package '))
    expect(helper).toBeGreaterThan(0)
    const helperFi = lines.indexOf('fi', helper)
    const helperPkg = /\s--package "?([^\s")]+)"?/.exec(lines[helper]!)![1]!

    // Exactly one run of the fixture, on the package the check checked.
    const runRe = /^if ! (?:\w+=\$\()?CSCB_PKG_DIR="?([^\s"]+)"? bun "?([^\s")]+)"? 2>(\S+)\); then$/
    const runs = lines.flatMap((l, i) => runRe.test(l) ? [i] : [])
    expect(runs.length).toBe(1)
    const at = runs[0]!
    const [, pkgDir, fixture, errFile] = runRe.exec(lines[at]!)!
    expect(pkgDir).toBe(helperPkg)

    // The fixture path resolves, beside test-1, to the fixture file.
    expect(lines).toContain('FIXTURES="$(realpath "$(dirname "$0")")/fixtures"')
    const vars = new Map([['FIXTURES', join(REPO, dirname(TEST_1), 'fixtures')]])
    for (const line of lines.slice(0, at)) {
      const m = /^([A-Z_][A-Z0-9_]*)="?((?:[^"$`()\\]|\$\{\w+\})*)"?$/.exec(line)
      if (m && m[1] !== 'FIXTURES') vars.set(m[1]!, expand(m[2]!, vars))
    }
    const fixturePath = join(REPO, 'tests', 'integration', 'fixtures', 'phase1-client-check.ts')
    expect(expand(fixture!, vars)).toBe(fixturePath)
    expect(statSync(fixturePath).isFile()).toBe(true)

    // Order: the check, then only its output, the fixture's path and its existence check, then the fixture, then test-1's other steps.
    expect(at).toBeGreaterThan(helperFi)
    expect(lines.slice(helperFi + 1, at).filter((l) => !/^(echo\s|[A-Z_][A-Z0-9_]*=|test -f\s)/.test(l))).toEqual([])
    expect(at).toBeLessThan(lines.findIndex((l) => l.includes('"${CLI}"')))

    // A failed fixture fails the test, its reason the fixture's first FAIL line, read from the file its stderr goes to.
    const fi = lines.indexOf('fi', at)
    const body = lines.slice(at + 1, fi)
    expect(body.filter((l) => /^fail\s/.test(l)).length).toBe(1)
    expect(body.filter((l) => l.includes(`grep -m 1 '^FAIL: ' ${errFile}`)).length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Dockerfile.live's Claude Code pin (against MIN_CLAUDE_CODE_VERSION)
// ---------------------------------------------------------------------------

/** The build-arg that pins Dockerfile.live's Claude Code. */
const CLAUDE_CODE_ARG = 'CLAUDE_CODE_VERSION'

/** The one Claude Code install Dockerfile.live may run: the pinned build-arg's version. */
const PINNED_CLAUDE_CODE_INSTALL = `npm install -g "@anthropic-ai/claude-code@\${${CLAUDE_CODE_ARG}}"`

/** A plain major.minor.patch release: no pre-release, no build metadata, no range. */
const PLAIN_RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/**
 * What is wrong with a Dockerfile text's Claude Code pin against `min`: empty
 * when it declares `ARG CLAUDE_CODE_VERSION=<release>` once (and assigns the
 * build-arg nowhere else), the release is plain major.minor.patch and at or
 * above `min`, and its only Claude Code install is {@link PINNED_CLAUDE_CODE_INSTALL}.
 */
function claudeCodePinProblems(text: string, min: string): string[] {
  const problems: string[] = []
  const instructions = instructionsOf(text)
  const isDeclaration = (i: string): boolean => new RegExp(`^ARG\\s+${CLAUDE_CODE_ARG}(?:[=\\s]|$)`).test(i)
  const declarations = instructions.filter(isDeclaration)
  const overrides = instructions.filter((i) => !isDeclaration(i) && new RegExp(`\\b${CLAUDE_CODE_ARG}=`).test(i))
  if (declarations.length !== 1) problems.push(`${declarations.length} ARG ${CLAUDE_CODE_ARG} declarations, not one`)
  else if (overrides.length > 0) problems.push(`${CLAUDE_CODE_ARG} is assigned outside its ARG: ${JSON.stringify(overrides.map((i) => i.slice(0, 80)))}`)
  else {
    const value = new RegExp(`^ARG\\s+${CLAUDE_CODE_ARG}=(\\S+)$`).exec(declarations[0]!)?.[1]
    if (value === undefined || !PLAIN_RELEASE.test(value)) problems.push(`${declarations[0]} declares no plain major.minor.patch release`)
    else if (!semver.gte(value, min)) problems.push(`${CLAUDE_CODE_ARG} ${value} is below ${min}`)
  }
  const installs = shellStatements(instructions.filter((i) => i.startsWith('RUN ')))
    .filter((s) => /claude-code|claude\.ai\/install|\bclaude\s+(?:install|update)\b/.test(s))
  if (installs.length !== 1 || installs[0] !== PINNED_CLAUDE_CODE_INSTALL) problems.push(`Claude Code installs ${JSON.stringify(installs)}, not only ${PINNED_CLAUDE_CODE_INSTALL}`)
  return problems
}

/** `version` one patch below, derived from it. */
function onePatchBelow(version: string): string {
  const parsed = PLAIN_RELEASE.test(version) ? semver.parse(version) : null
  if (parsed === null || parsed.patch === 0) throw new Error(`${JSON.stringify(version)} has no release one patch below it`)
  return `${parsed.major}.${parsed.minor}.${parsed.patch - 1}`
}

describe("Dockerfile.live's Claude Code pin", () => {
  const MIN = MIN_CLAUDE_CODE_VERSION
  const live = (): string => repoFile(LIVE_DOCKERFILE)
  /** The value of Dockerfile.live's one ARG CLAUDE_CODE_VERSION declaration. */
  const pinnedValue = (text = live()): string => {
    const values = [...text.matchAll(new RegExp(`^ARG ${CLAUDE_CODE_ARG}=(\\S+)$`, 'gm'))].map((m) => m[1]!)
    expect(values.length).toBe(1)
    return values[0]!
  }
  /** Dockerfile.live's text with its declaration's value replaced by `value`. */
  const withPin = (value: string): string => live().replace(`ARG ${CLAUDE_CODE_ARG}=${pinnedValue()}`, `ARG ${CLAUDE_CODE_ARG}=${value}`)

  // live coverage advances independently of the supported floor.
  test('the live Slack image uses the shard management target; the former minimum-version pin is refused', () => {
    const usesLiveTarget = (text: string) => pinnedValue(text) === LIVE_CLAUDE_CODE_VERSION
    expect(pinnedValue()).toBe(LIVE_CLAUDE_CODE_VERSION)
    expect(usesLiveTarget(live())).toBe(true)
    expect(usesLiveTarget(withPin(MIN_CLAUDE_CODE_VERSION))).toBe(false)
    expect(semver.gt(LIVE_CLAUDE_CODE_VERSION, MIN_CLAUDE_CODE_VERSION)).toBe(true)
  })

  test('Dockerfile.live declares CLAUDE_CODE_VERSION once, a plain release at or above MIN_CLAUDE_CODE_VERSION, and installs Claude Code only at it; a pin one patch below MIN_CLAUDE_CODE_VERSION is refused', () => {
    expect(MIN).toMatch(PLAIN_RELEASE)
    expect(claudeCodePinProblems(live(), MIN)).toEqual([])

    // Negative control: one patch below the constant, derived from it, is refused as Dockerfile.live's pin.
    const below = onePatchBelow(MIN)
    expect(claudeCodePinProblems(withPin(below), MIN)).toEqual([`${CLAUDE_CODE_ARG} ${below} is below ${MIN}`])
  })

  test.each([
    ['no declaration', (text: string) => text.replace(new RegExp(`^ARG ${CLAUDE_CODE_ARG}=\\S+\\n`, 'm'), ''), '0 ARG CLAUDE_CODE_VERSION declarations, not one'],
    ['a declaration with no value', (text: string) => text.replace(new RegExp(`^ARG ${CLAUDE_CODE_ARG}=\\S+$`, 'm'), `ARG ${CLAUDE_CODE_ARG}`), `ARG ${CLAUDE_CODE_ARG} declares no plain major.minor.patch release`],
    ['"latest"', (text: string) => text.replace(new RegExp(`^ARG ${CLAUDE_CODE_ARG}=\\S+$`, 'm'), `ARG ${CLAUDE_CODE_ARG}=latest`), `ARG ${CLAUDE_CODE_ARG}=latest declares no plain major.minor.patch release`],
    ['a pre-release value', (text: string) => text.replace(new RegExp(`^(ARG ${CLAUDE_CODE_ARG}=\\S+)$`, 'm'), '$1-beta.1'), 'declares no plain major.minor.patch release'],
    ['two declarations', (text: string) => text.replace(new RegExp(`^(ARG ${CLAUDE_CODE_ARG}=\\S+)$`, 'm'), '$1\n$1'), '2 ARG CLAUDE_CODE_VERSION declarations, not one'],
    ['an override inside the RUN', (text: string) => text.replace(PINNED_CLAUDE_CODE_INSTALL, `${CLAUDE_CODE_ARG}=latest; ${PINNED_CLAUDE_CODE_INSTALL}`), 'CLAUDE_CODE_VERSION is assigned outside its ARG'],
    ['an unpinned install', (text: string) => text.replace(PINNED_CLAUDE_CODE_INSTALL, 'npm install -g @anthropic-ai/claude-code'), 'Claude Code installs ["npm install -g @anthropic-ai/claude-code"]'],
    ['a "latest" install', (text: string) => text.replace(PINNED_CLAUDE_CODE_INSTALL, 'npm install -g "@anthropic-ai/claude-code@latest"'), 'Claude Code installs ["npm install -g \\"@anthropic-ai/claude-code@latest\\""]'],
    ['a second, unpinned install', (text: string) => text.replace(PINNED_CLAUDE_CODE_INSTALL, `${PINNED_CLAUDE_CODE_INSTALL}; claude update`), 'Claude Code installs ['],
    ['no install', (text: string) => text.replace(`${PINNED_CLAUDE_CODE_INSTALL}; \\`, '\\'), 'Claude Code installs [], not only'],
  ])('a pin with %s is refused, never skipped', (_name, mutate, problem) => {
    const mutated = mutate(live())
    expect(mutated).not.toBe(live())
    const problems = claudeCodePinProblems(mutated, MIN)
    expect(problems.length).toBe(1)
    expect(problems[0]).toContain(problem)
  })
})

// ---------------------------------------------------------------------------
// The staged binary's failure texts: the live image build's message, and no host-upgrade advice
// ---------------------------------------------------------------------------

/** Dockerfile.live's RUN that stages and checks the binary. */
const liveCheckRun = (): string => runWith(dockerInstructions(LIVE_DOCKERFILE), 'command -v agent-director')

/** Every `echo "…"` text in `run`, as written. */
const echoedTexts = (run: string): string[] => [...run.matchAll(/\becho\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!)

/** The ERROR lines Dockerfile.live's RUN prints, each as the shell prints it (`$(command -v agent-director)` filled in). */
function liveErrorLines(): string[] {
  return echoedTexts(liveCheckRun())
    .filter((t) => t.startsWith('ERROR: '))
    .map((t) => t.replace(/\$\(command -v agent-director\)/g, '/usr/local/bin/agent-director'))
}

/**
 * A failed `docker build`'s stderr as BuildKit's plain progress prints it: the
 * RUN step's own output lines (`#9 <time> …`), then docker's own lines, which
 * quote the RUN's whole text (every routed ERROR text in it), the Dockerfile
 * excerpt and the final `failed to solve` line (`final`: the older form, or
 * DOCKER_29_FINAL, the form docker 29 prints).
 */
function failedBuildStderr(own: string[], final = 'ERROR: failed to solve: '): string {
  const run = liveCheckRun()
  const quoted = `/bin/sh -c ${run.slice('RUN '.length)}`.replace(/"/g, '\\"')
  return [
    `#9 [4/4] ${run}`,
    `#9 0.051 + chmod 0755 ${join(baseImage().binDir, 'agent-director')}`,
    ...own.map((line, i) => `#9 0.${120 + i} ${line}`),
    `#9 ERROR: process "${quoted}" did not complete successfully: exit code: 1`,
    '------',
    ...own.map((line) => ` > 0.120 ${line}`),
    '------',
    ...repoFile(LIVE_DOCKERFILE).split('\n').map((line, i) => `  ${i + 1} | >>> ${line}`),
    `${final}process "${quoted}" did not complete successfully: exit code: 1`,
  ].join('\n')
}

/** The start of docker 29's own final line for a failed build (docker 29.7.2's plain progress). */
const DOCKER_29_FINAL = 'ERROR: failed to build: failed to solve: '

/** Why `text` advises upgrading or installing the host's agent-director, or null. */
function upgradeAdvice(text: string): string | null {
  if (/upgrad/i.test(text)) return 'an upgrade'
  if (/install-agent-director/i.test(text)) return 'the install-agent-director skill'
  if (/agent-director/i.test(text) && /\binstall|\bnpm\b|\bupdat/i.test(text)) return 'an install or update of agent-director'
  return null
}

describe("the staged binary's failure texts", () => {
  const OPTION = AGENT_DIRECTOR_BINARY_OPTION
  const NO_ADVICE = /\bnpm\b|host agent-director|install|upgrad/i

  // Each row: a fragment of one ERROR line Dockerfile.live echoes, the client check's line printed before it (if any), and the runner's message.
  const ROUTES: [string, string[], string][] = [
    [
      'is not the agent-director release',
      [`ERROR: ad-client check 5 (binary): the first agent-director binary on PATH reports version ${OLD_AD_VERSION}, not the release's ${PHASE1_FLOOR_VERSION}`],
      `the staged agent-director binary is not the agent-director release this image's agent-director client is checked against: give that release's agent-director-linux-amd64 with ${OPTION} <path>`,
    ],
    [
      'do not pair',
      ['ERROR: ad-client check 6 (floor): the binary is below the client floor'],
      `the agent-director release's binary and client do not pair: the release pinned in ${BASE_DOCKERFILE} is not usable as is`,
    ],
    [
      'predates this tree',
      [`ERROR: ${basename(AD_CLIENT_CHECK)}: /etc/cscb-ci-image is absent: this check runs only in a cscb-ci image (it runs agent-director); refusing to run`],
      `the base image ${BASE_IMAGE} predates this tree's ${BASE_DOCKERFILE} or ${AD_CLIENT_CHECK_SOURCE}: bump the base image version (docker/README.md)`,
    ],
    ['agent-director on PATH is', [], "the staged agent-director binary is not the first agent-director on the image's PATH"],
  ]

  test('every ERROR line Dockerfile.live echoes has exactly one route', () => {
    const lines = liveErrorLines()
    expect(lines.length).toBe(ROUTES.length)
    expect(lines.map((line) => ROUTES.filter(([fragment]) => line.includes(fragment)).length)).toEqual(lines.map(() => 1))
  })

  test.each(ROUTES)("Dockerfile.live's line holding %p is the build's reason, read from its own ERROR lines only", (fragment, checkLines, message) => {
    const routed = liveErrorLines().filter((line) => line.includes(fragment))
    expect(routed.length).toBe(1)
    const stderr = failedBuildStderr([...checkLines, routed[0]!])
    expect(liveBuildErrorLines(stderr)).toEqual([...checkLines, routed[0]!])
    expect(liveBuildFailureMessage(1, stderr)).toBe(`docker build of the live image failed (exit 1): ${message} (see run.log)`)
    expect(message).not.toMatch(NO_ADVICE)
  })

  test("a build that fails elsewhere gets no reason, though docker's own lines and the Dockerfile excerpt quote every routed ERROR text", () => {
    const stderr = failedBuildStderr([])
    for (const [fragment] of ROUTES) expect([fragment, stderr.split(fragment).length - 1 >= 3]).toEqual([fragment, true])
    expect(liveBuildErrorLines(stderr)).toEqual([])
    expect(liveBuildFailureMessage(17, stderr)).toBe('docker build of the live image failed (exit 17)')
    // A client check line alone, with no Dockerfile.live line after it, names no reason either.
    expect(liveBuildFailureMessage(1, failedBuildStderr([`ERROR: ad-client check 5 (binary): the binary reports ${OLD_AD_VERSION}`]))).toBe('docker build of the live image failed (exit 1)')
  })

  test("docker 29's final `ERROR: failed to build: failed to solve:` line is docker's own, never one of the build's ERROR lines", () => {
    const [fragment, checkLines, message] = ROUTES[0]!
    const routed = liveErrorLines().filter((line) => line.includes(fragment))
    const failed = failedBuildStderr([...checkLines, routed[0]!], DOCKER_29_FINAL)
    expect(liveBuildErrorLines(failed)).toEqual([...checkLines, routed[0]!])
    expect(liveBuildFailureMessage(1, failed)).toBe(`docker build of the live image failed (exit 1): ${message} (see run.log)`)
    const elsewhere = failedBuildStderr([], DOCKER_29_FINAL)
    expect(liveBuildErrorLines(elsewhere)).toEqual([])
    expect(liveBuildFailureMessage(17, elsewhere)).toBe('docker build of the live image failed (exit 17)')
  })

  test.each([
    ['install agent-director, then rerun', 'an install or update of agent-director'],
    ['run npm install -g agent-director on the host', 'an install or update of agent-director'],
    ['update agent-director and rerun', 'an install or update of agent-director'],
    ['upgrade the host binary', 'an upgrade'],
    ['run the install-agent-director skill', 'the install-agent-director skill'],
    ['npm pack failed: run npm install in the repo and rerun', null],
    ['the staged agent-director binary is not the first agent-director on the image\'s PATH', null],
  ])('upgradeAdvice(%p) is %p', (text, why) => {
    expect(upgradeAdvice(text)).toBe(why)
  })

  test("no failure text in the runner (every ci-live source) or Dockerfile.live's ERROR lines advises upgrading or installing the host's agent-director, or names the install-agent-director skill", () => {
    const LITERAL = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g
    const files = runnerSources().map((p) => relative(CI_LIVE, p))
    expect(files).toContain(join('runtime', 'container-run.ts'))
    expect(files).toContain(join('checks', 'framework.ts'))
    const findings: string[] = []
    for (const rel of files) {
      const text = code(rel)
      // Each string or template literal, and each error's whole argument (a message built from several literals).
      const units = [...text.matchAll(LITERAL)].map((m) => m[0]).concat(indicesOf(/\bnew \w*Error\(/g, text).map((at) => callArguments(text, at)))
      for (const unit of units) {
        const why = upgradeAdvice(unit)
        if (why) findings.push(`${rel}: ${why}: ${unit.slice(0, 120)}`)
      }
    }
    const errorLines = echoedTexts(liveCheckRun()).filter((t) => t.startsWith('ERROR: '))
    expect(errorLines.length).toBe(ROUTES.length)
    for (const line of errorLines) {
      const why = upgradeAdvice(line)
      if (why) findings.push(`${LIVE_DOCKERFILE}: ${why}: ${line.slice(0, 120)}`)
    }
    expect(findings).toEqual([])
  })
})
