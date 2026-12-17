/**
 * test-helpers/fake-home-subprocess.ts — Run a source module's entry point in
 * a fresh Bun subprocess whose launch-time HOME is a fake home.
 *
 * Bun snapshots HOME at process launch, so mutating `process.env.HOME` inside
 * a test does not move `node:os` `homedir()`. Code that falls back to, or
 * refuses, a path under the home dir is therefore tested in a child process
 * launched with HOME set to the test's own `mkdtempSync` directory: if the
 * code regresses, only that fake home can be written to.
 *
 * - Module mode takes `modulePath`, `call` and JSON `input`. Script mode takes
 *   `scriptPath` and optional `args`, executes it as the real Bun entry, and
 *   observes the same child's home through a scratch preload under `home`.
 *   The preload directory is removed on success, refusal or abnormal exit.
 * - The child env is a direct `hostSafeChildEnv` call (host-safe-env.ts):
 *   HOME is the fake home, PATH holds only checked `pathDirs` and directories of
 *   `tools` (default `FAKE_HOME_CHILD_TOOLS`, with no agent-director entry),
 *   TMUX_TMPDIR is the helper's per-process temp dir, and SLACK_STATE_DIR
 *   (when given), `env` and the JSON input are its extras. Nothing else from the parent env is
 *   passed on, so the Slack token variables and any other ambient credential
 *   never reach the child.
 * - A home that is the real home (`isRealHome`: the account's passwd home or
 *   the launch-time home) throws before any child starts.
 * - The child prints one control line, `HOMEDIR::<path>`, before running the
 *   entry point. The caller asserts `observedHomedir` equals the fake home
 *   before trusting anything else the child did. `stdout` keeps the control
 *   line for existing callers; `payloadStdout` removes just that line.
 *   With a script stdout descriptor the preload records the home separately
 *   so no control bytes reach the descriptor. Both stdout strings are empty.
 * - `spawnSync` gets a timeout (30 s by default). A child that hangs, or is
 *   killed by any signal, throws an error naming the signal instead of
 *   blocking the run or passing unnoticed.
 *
 * SPDX-License-Identifier: MIT
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostSafeChildEnv, isRealHome } from './host-safe-env.ts'

/** Default bound on one child run. */
export const FAKE_HOME_SUBPROCESS_TIMEOUT_MS = 30_000

/**
 * Default tools available to code under test (e.g. stop-hook-bootstrap's
 * jq check shells out through `sh`). Bun itself starts by absolute path.
 */
export const FAKE_HOME_CHILD_TOOLS: readonly string[] = Object.freeze(['bun', 'sh'])

interface FakeHomeModuleOptions {
  /** Absolute path of the source module to import in the child. */
  modulePath: string
  /**
   * JavaScript run in the child after the import, with `mod` (the imported
   * module) and `input` (the parsed `input` option) in scope. May use `await`.
   */
  call: string
  /** JSON-serialisable value handed to `call` as `input`. */
  input: unknown
  scriptPath?: never
  args?: never
  stdoutFd?: never
}

interface FakeHomeScriptOptions {
  /** Absolute script entry path; Bun preserves import.meta.main and process.argv. */
  scriptPath: string
  /** Arguments after the script path, unchanged. */
  args?: readonly string[]
  /** Send script stdout to a caller-owned file descriptor instead of capturing it. */
  stdoutFd?: number
  modulePath?: never
  call?: never
  input?: never
}

export type FakeHomeRunOptions = (FakeHomeModuleOptions | FakeHomeScriptOptions) & {
  /** Launch-time HOME for the child: the test's own temp dir. */
  home: string
  /**
   * SLACK_STATE_DIR for the child: where startup-errors.log lands. Leave it
   * out to start the child with SLACK_STATE_DIR unset, so the server's default
   * state directory (`$XDG_CONFIG_HOME/claude-slack-channel-bots`, else `<home>/.config/claude-slack-channel-bots`, bugs
   *) is under the fake home.
   */
  stateDir?: string
  /** More variables for the child (`XDG_CONFIG_HOME`, say); never SLACK_STATE_DIR or the helper's input. */
  env?: Record<string, string>
  /** Tools resolved by name; defaults to FAKE_HOME_CHILD_TOOLS. Use [] when none are needed. */
  tools?: readonly string[]
  /** Checked fixture tool directories, forwarded to hostSafeChildEnv. */
  pathDirs?: readonly string[]
  /** Bound on the child run in ms; defaults to FAKE_HOME_SUBPROCESS_TIMEOUT_MS. */
  timeoutMs?: number
  /** Run Bun with --no-install, as the cscb-ci image's fixtures do. */
  noInstall?: boolean
  /** Child working directory; defaults to the caller's. */
  cwd?: string
}

export interface FakeHomeRunResult {
  status: number | null
  stdout: string
  /** stdout with the helper's one homedir control line removed. */
  payloadStdout: string
  stderr: string
  /** The child's homedir(), observed before the entry runs. */
  observedHomedir: string
}

export function runInFakeHome(opts: FakeHomeRunOptions): FakeHomeRunResult {
  if (isRealHome(opts.home)) {
    throw new Error('runInFakeHome: home must be a temp dir, not the real home dir')
  }
  const timeoutMs = opts.timeoutMs ?? FAKE_HOME_SUBPROCESS_TIMEOUT_MS
  const observeHome = `
    const { homedir } = require('node:os');
    process.stdout.write('HOMEDIR::' + homedir() + '\\n');
  `
  // A preload observes the entry's own process before it runs, without importing
  // the entry (which would lose import.meta.main and the original argv).
  let preloadDir: string | undefined
  let homeRecord: string | undefined
  try {
    let args: string[]
    if (opts.scriptPath !== undefined) {
      preloadDir = mkdtempSync(join(opts.home, '.fake-home-preload-'))
      const preload = join(preloadDir, 'observe-home.cjs')
      if (opts.stdoutFd === undefined) {
        writeFileSync(preload, observeHome)
      } else {
        homeRecord = join(preloadDir, 'observed-home')
        writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(homeRecord)}, require('node:os').homedir(), { flag: 'wx', mode: 0o600 })`)
      }
      args = ['--preload', preload, opts.scriptPath, ...(opts.args ?? [])]
    } else {
      args = ['-e', `${observeHome}
    const input = JSON.parse(process.env.FAKE_HOME_INPUT_JSON);
    const mod = await import(${JSON.stringify(opts.modulePath)});
    ${opts.call}
  `]
    }
    const res = spawnSync(process.execPath, opts.noInstall ? ['--no-install', ...args] : args, {
      cwd: opts.cwd,
      env: hostSafeChildEnv(opts.home, {
        tools: opts.tools ?? FAKE_HOME_CHILD_TOOLS,
        pathDirs: opts.pathDirs,
        extras: {
          ...opts.env,
          ...(opts.stateDir === undefined ? {} : { SLACK_STATE_DIR: opts.stateDir }),
          ...(opts.scriptPath === undefined ? { FAKE_HOME_INPUT_JSON: JSON.stringify(opts.input) } : {}),
        },
      }),
      stdio: opts.stdoutFd === undefined ? 'pipe' : ['ignore', opts.stdoutFd, 'pipe'],
      encoding: 'utf-8',
      timeout: timeoutMs,
    })
    const stdout = res.stdout ?? ''
    const stderr = res.stderr ?? ''
    if (res.signal !== null || res.error !== undefined) {
      throw new Error(
        `runInFakeHome: child did not exit normally (signal=${res.signal ?? 'none'}, ` +
          `error=${res.error?.message ?? 'none'}, timeout=${timeoutMs} ms)\nstderr:\n${stderr}`,
      )
    }
    const m = stdout.match(/^HOMEDIR::(.*)$/m)
    return {
      status: res.status, stdout, stderr,
      observedHomedir: homeRecord ? readFileSync(homeRecord, 'utf8') : (m?.[1] ?? ''),
      payloadStdout: stdout.replace(/^HOMEDIR::.*\r?\n/m, ''),
    }
  } finally {
    if (preloadDir !== undefined) rmSync(preloadDir, { recursive: true, force: true })
  }
}
