---
name: ci-live
description: Run the live Slack acceptance checks documented in ci-live/README.md against the test workspace in a throwaway docker container. Returns PASS or FAIL per check.
user-invocable: true
allowed-tools: [Bash]
---

# /ci-live

Use this skill for the live pre-deploy checks in `testplans/live-acceptance.md`
against the **test workspace** only. A fresh container installs the package
as a customer would. It uses the `/ci` base `cscb-ci-base:v23` with the new
native Codex install. To isolate production bots, the container has its own
HOME, config, tmux, agent-director store and port. It uses the default Docker
network without `--network=host`, published ports or a host `~/.claude` mount.

## Never

- Never start, stop or restart the host's CSCB, its `slack_bot_*` / `cscb_*`
  tmux sessions or its agent-director rows, never touch host port 3100, never
  POST to the host's `/interject`. The runner does all of that only inside the
  test container (`docker exec`).
- Never print, paste, `cat` or pass on a command line a token, the
  configuration token or the test human's password. Check secret files by
  mode and size only (`stat -c '%a %s'`).
- Never read, print or relay the second account's address, or any other
  `live.json` value. For Checks 14, 16 and 20, report only their statuses.
- Never export `ANTHROPIC_*` for this. The container's Claude credentials come
  from `CI_ANTHROPIC_API_KEY`, `CI_ANTHROPIC_BASE_URL`, `CI_ANTHROPIC_MODEL`.
- Never `bun install` in `ci-live/` without `--ignore-scripts`.
- Never read, copy, hash, move, relink or change a real Codex login yourself.
  Never mount or copy a host Codex home or config. Keep Codex login bytes,
  tokens, digests and scratch Agent Folder contents out of logs, images,
  build contexts, results, archives, arguments, environment variables,
  repositories, scheduler jobs and cross-host kits. Scratch paths such as
  `CODEX_HOME` are metadata. Never export raw native transcripts, replicate a
  login to another VM or keep a login-mounted container.
- Never launch Codex on the host, sign in or request tokens. Only the
  Operator enters credentials in a terminal, outside wizard chats and tools.
- Rely only on agent-director for agent state. Never interpret a TUI.
  The runner manages the login independently. Never bypass lease or survivor
  checks, override pending readiness, resend uncertain input or substitute
  a skill root. Missing installed-skill evidence and unknown dialogs fail
  the check.
- Never run the agent-director binary given with `--agent-director-binary`
  (or any agent-director binary) on the host, and never install, copy or
  upgrade one there (`~/.config/agent-director`, `~/.local/bin`, anything on
  `PATH`, `node_modules`). The runner only reads the given binary and stages
  a copy in the live image build; its version is checked inside the build.
- Never run `bun ci-live/run.ts apps --delete-strays` or
  `bun ci-live/run.ts config-token --rotate` unless the operator asks: the
  first deletes apps in the test workspace, the second spends the refresh
  token (and leaves the `hgx` copies stale). `apps --list` only reads.

## Prerequisites (operator, once)

For files, Claude credentials, one-time `login` and `hgx` secrets on a
new VM, see `ci-live/README.md`. The [Docker guide](../../../docker/README.md#ci-live-the-live-slack-acceptance-run)
describes the checks.

Keep the selected login home (`CODEX_HOME` or `$HOME/.codex`) separate from
the checkout, staged binary and build contexts. Even dry runs check metadata.
Overlaps, aliases and linked or nonregular logins can give
`Codex login home must be separate from all build inputs.`
Keep credentials, password files and other mounts separate from both
`$HOME/.codex` and any `CODEX_HOME` override, including aliases, because
unrelated selections also bind credentials.

A full live run or either Guided Setup path needs that host's existing
login and top-level model. Dry runs and unrelated selections admit no login.
The runner passes only the model and bounded key names from the config.
Use local Linux Docker with matching runner and image `testuser` UIDs.
To pin the mounts, the host needs procfs access to the same-user bootstrap
process's root and mount information. The runner waits up to 30 minutes
for the shared exclusive `codex-login.lock` beside the login.
Any surviving `cscb.codex-login=true` container, even stopped, or failure
to verify retirement blocks admission.

The runner requires a singly linked regular `auth.json` it owns (0600,
up to 1 MiB). It checks the JSON for a complete ChatGPT grant or single
API key, typed claims, saved sessions and valid timestamps. Refresh must
preserve login mode and established account and owner IDs. Reusing
superseded tokens fails.

Follow [Guided Setup prerequisites](../../../ci-live/README.md#guided-setup-prerequisites)
for App D. It must be usable in both test channels and free of other sessions.
The two paths run in sequence and restore D's staged credentials.

CI and real-agent tests require Codex CLI `0.179.0` exactly. CSCB supports
`0.179.0` or later at runtime without checking the Codex version.
Before extraction, `docker/install-real-codex.sh` checks the published native
release archive `codex-package-x86_64-unknown-linux-musl.tar.gz` against
the repository's pinned SHA-256.
The live image checks that `testuser` finds `/usr/local/bin/codex` on `PATH`
and that it resolves to `/opt/codex/0.179.0/bin/codex`. Before either wizard
starts, Guided Setup checks the image verifier against the checkout and
verifies that selection. Each Codex launch repeats `--verify` on its target
because a banner cannot identify the executable. Report stale images,
missing companions or a different PATH selection as failures. Have the
operator fix the image before retrying.

The Slack files below live under `~/.config/cscb-test/` (dir mode 700, files mode 600;
`CSCB_LIVE_CONFIG_DIR` overrides the dir). The run refuses (exit 2) when a
secret file, a persona's credentials file or the dir is group- or
other-accessible: the message names each loose path, its mode, and the
`chmod` command(s) that fix them all (`chmod 600` for a file, `chmod 700` for
a directory). A VM reboot can loosen
these modes (the pod's `fsGroup` re-applies its group at boot), so after a
reboot check them by mode only:
`stat -c '%a %n' ~/.config/cscb-test ~/.config/cscb-test/* ~/.config/cscb-test/credentials*/*`.

| File | What | Written by |
|---|---|---|
| `live.json` | `{"workspace_domain": "<domain>", "test_email": "<TEST_EMAIL>"}` with overrides `CSCB_LIVE_WORKSPACE`, `CSCB_LIVE_TEST_EMAIL`. Optional `second_user` for Checks 14, 16, 20 has an `email` and can name `password_env` or `password_file`. With neither, it uses an emailed code from the test mailbox. | operator |
| `slack_config_token` (+ optional `slack_config_refresh_token`) | the workspace's app configuration token (manifest API only). Optional once `apps.json` records all four apps: a missing or refused token, or `no_permission` (the token cannot manage the test apps), gives one `WARNING` and reuses the recorded apps unchecked (no further export, drift check or update); still needed to create an app, resolve an unfinished create or delete strays. `no_permission` never triggers rotation. Rotated with the refresh token when expired, both files saved mode 600 before the new token is used; `bun ci-live/run.ts config-token --rotate` rotates once on demand | operator; the runner rewrites both after a rotation |
| `test_password` (or env `CSCB_LIVE_TEST_PASSWORD`) | the test human's password (email + password login, no 2FA) | operator |
| `playwright-state.json`, `playwright-state-second.json` | the test human's and the second account's browser sessions | the runner / `login`, `login --second` |
| `apps.json` | app, bot, team, channel and user IDs and app-level token names (no secret). All four recorded app IDs permit unchecked reuse when the configuration token is unusable, including `no_permission`. A real run without it creates no app and exits 2, unless given `--create-apps`. One that doesn't parse or isn't a JSON object stops every command that reads it (exit 2); it is never read as empty. A persona entry holding only `pending_create` is an unfinished create: the next run adopts the one matching app on the apps list, creates it when there is none, and exits 2 naming them when there are several. An unrecorded app of that name it can't check, or an apps list it can't read, stops provisioning with the intent kept and nothing created: rerun | the runner |
| `credentials/`, `credentials-staged/` | Only the personas' Slack files. A–C mount read-only. D stays staged until needed. | the runner |
| `run.lock` | the PID of the real-mode command (a run, `--provision-only`, `login`, `config-token` or `apps`) in progress. A stale one (its PID not running, or not a runner) is removed with a `WARNING: removed the stale run lock …` line | the runner |
| `mailbox.json` (optional) | the mail.tm test mailbox (`provider`, `api`, `address`, `password`, `account_id`, `token`) that receives the test human's and the second account's forwarded mail; the run reads Slack's emailed sign-in code from it (up to 2 min), counting only mail sent exactly to the signing-in account's own address. `bun ci-live/run.ts mailbox --latest\|--forwarding [--show-body]` shows its newest message or Gmail's forwarding confirm link, and takes no lock | operator; the runner rewrites the token |

For password sign-in, give each account a [dedicated variable or private file](../../../docker/README.md#secrets).
A nonempty variable takes precedence. Never select a provider or token
variable, a login or any `auth.json` file.

The [credential detector](../../../docker/README.md#credential-checks)
checks literal text and every decoded view for credential fields, known
values and token shapes. Even `api_key=` can trigger refusal. An unknown
opaque value without a field or token shape escapes detection.

The detector handles mixed JSON string and Unicode escapes, percent encoding
and form data. It refuses incomplete escapes, more than 16 decoding steps
or more than 64 distinct views including the original. The additional
1 MiB limit per raw run of token or escape characters applies only to
streamed scheduler evidence.

On refusal, preserve prior evidence privately and follow step 4.

Install the runner's own dependency once (Playwright core; it drives the
installed Google Chrome, headless; no browser download):

```bash
(cd ci-live && bun install --ignore-scripts)
```

## Procedure

1. Check docker (`docker info`) and the `/ci` base image with
   `bun scripts/safe-docker-inspect.ts docker image inspect cscb-ci-base:v23`.
   If inspection fails, stop and relay the failure; never fall back to
   raw Docker inspection. If the base is confirmed missing, `/ci` builds
   it when its prerequisites pass; inspect it again through the wrapper
   before continuing. A later `/ci` gate failure is still a failure.
   `/ci` admission FAILs unpublished runtime/client pins, digest or cached-base
   mismatch and any failed pinned-release lookup; there is no warning, offline path
   or override. Follow [the strict-check failure codes and recovery](../../../docker/README.md#pinned-agent-director-release-check):
   update/commit pins and rebuild the base, or restore lookup access and retry
   later. This live run's staged-binary check does not replace that gate.
   Both runs stage the base's pinned `agent-director-linux-amd64` asset.
   Read the pins through checked files because a linked recipe can expose
   a login. Read `RELEASE_REPO_SLUG` from the release tag in
   `CSCB_AD_SRC_DIR` without fetching into that checkout. Download from
   GitHub into fresh scratch outside the worktree, `~/.config/agent-director`,
   `~/.local/bin`, `PATH` and `node_modules`. Verify the pinned digest and
   set the execute bit for staging. Never run the binary on the host.

   ```bash
   if ! read -r AD_VERSION AD_SHA256 < <(bun --no-env-file -e '
     import { privateText } from "./ci-live/lib/guided-files.ts"
     import { parseAdPins } from "./scripts/lib/ad-latest.ts"
     const root = process.cwd()
     const read = path => privateText(root, root + "/" + path)
     const pins = parseAdPins({ dockerfile: read("docker/Dockerfile.test.base"),
       packageJson: read("package.json"), lockfile: read("bun.lock") })
     if (pins.ok) console.log(pins.value.version, pins.value.binarySha256)
   ' 2>/dev/null); then
     echo "non-runnable: check the base pins and file ownership and links from the repo root"
   elif [ -z "${CSCB_AD_SRC_DIR:-}" ]; then
     echo "non-runnable: CSCB_AD_SRC_DIR is unset: set it to a checkout of agent-director's source tree holding the tag v${AD_VERSION}"
   else
     AD_REPO="$(git -C "${CSCB_AD_SRC_DIR}" show "v${AD_VERSION}:skills/install-agent-director/install.sh" 2>/dev/null | sed -n 's/^readonly RELEASE_REPO_SLUG="\(.*\)"$/\1/p')"
     AD_BIN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cscb-ci-live-ad-release-XXXXXX")" || exit 2
     AD_BIN="${AD_BIN_DIR}/agent-director-linux-amd64"
     if [ -z "${AD_REPO}" ]; then
       rm -rf "${AD_BIN_DIR}"
       echo "non-runnable: CSCB_AD_SRC_DIR (${CSCB_AD_SRC_DIR}) has no tag v${AD_VERSION} with skills/install-agent-director/install.sh naming RELEASE_REPO_SLUG: set CSCB_AD_SRC_DIR to a checkout of agent-director's source tree holding that tag"
     elif ! curl -fsSL -o "${AD_BIN}" "https://github.com/${AD_REPO}/releases/download/v${AD_VERSION}/agent-director-linux-amd64"; then
       rm -rf "${AD_BIN_DIR}"
       echo "non-runnable: could not download agent-director-linux-amd64 of v${AD_VERSION} from agent-director's GitHub release"
     elif [ "$(sha256sum "${AD_BIN}" | cut -d' ' -f1)" != "${AD_SHA256}" ]; then
       rm -rf "${AD_BIN_DIR}"
       echo "non-runnable: the downloaded agent-director-linux-amd64 of v${AD_VERSION} does not match the pinned AD_SHA256 in docker/Dockerfile.test.base"
     elif
       chmod 0755 "${AD_BIN}"
     then
       echo "release binary: ${AD_BIN}"
     else
       rm -rf "${AD_BIN_DIR}"
       exit 2
     fi
   fi
   ```

   Stop and report failure if no `release binary:` line prints. Carry its path as
   `<AD_BIN>` across Bash calls because variables expire and omitting
   `--agent-director-binary` selects the host binary, which may fail the
   release check. Remove the scratch directory after the last run.
2. Gate first:
   `bun ci-live/run.ts --dry-run --agent-director-binary <AD_BIN>`.
   It reads no secret: a local stub
   stands in for Slack and fixture pages for the sign-in, install and token
   pages. It builds the live image with the given binary, which the runner
   checks by reading only (never runs it) and copies into the build as a
   named context, and which the build checks against the base's client, the
   release's. A binary that is not that release's fails the build: the
   `container` FAIL row says to give the release's
   `agent-director-linux-amd64` with `--agent-director-binary`, and
   `run.log` holds the build's `ERROR:` lines; nothing asks for a change on
   the host. It then runs the pre-flight, the install (with the check of the
   agent-director client the installed package resolves), the setup, S2, S3 and
   29a in a real container, the prompt guard's self-test (it must deny a
   stub prompt no check expects), then Teardown, the HOST check, and a
   secrecy scan of every output. Must print `VERDICT: PASS`. It takes about a minute
   (a few when the image is rebuilt), so run it in the foreground (one Bash
   call, timeout 600000). It has its own lock, so it can run beside a real
   run. It reads no real Codex login/config, takes no Codex lease and makes
   no model call; skipped GS rows establish no native acceptance.
3. The live run:
   `bun ci-live/run.ts --agent-director-binary <AD_BIN>`
   (allow the existing 2–3 hours plus an estimated 30–60 minutes for the
   native Guided Setup pair, excluding first-time setup). It provisions
   idempotently (the four apps "CSCB
   Test A"–"D" from `slack-app-manifest.yml`, installs, app-level tokens, the
   channels `a-home`, `coordination`, `d-home`), then runs every check in the
   plan's order in a fresh container, then attempts removal. The run is
   memory-bounded: the container gets `--memory 8g`, `--memory-swap 8g` and
   `--pids-limit 2048` (the `docker run` guard refuses a run without them),
   Chrome is one browser with one context and one page per account, idle on
   `about:blank` between flows, and a watchdog writes a `watchdog:` line to
   `run.log` every 30 s. It stops the run when the host's non-reclaimable
   memory passes 40 GiB or Chrome's process tree PSS passes 4 GiB. The host
   measure is `max(anon + shmem, active_anon + inactive_anon + unevictable)`,
   shared with `/ci`; reclaimable page cache is excluded. A prompt guard runs
   through the checks: it denies (Deny clicked, else `agent-director decide`
   in the container) any permission prompt no check declared once it is 15 s
   old, and any prompt a check left open when it ends (Check 27's excepted),
   so one bot Claude's detour doesn't block its persona for the rest of the
   run. A denial is a note, not a FAIL.
   - `--agent-director-binary <path>`: the agent-director binary to stage in
     the live image (always the release's, as above). It combines
     with the flags below, but not with `--provision-only` or `--stage`,
     which build no image.
   - `--provision-only [--stage apps|install|tokens|channels]` skips acceptance
     checks. `--stage` alone also implies provisioning only.
   - `--only 1,2,5`: run only these checks. The pre-flight, install, setup and
     Check 1 always run, as later checks need their state, and so do 29a,
     Teardown and HOST, and Check 34 whenever any of Checks 30 to 33 is
     selected (it undoes their state); every other check reports
     `SKIPPED (not selected)`.
   - `--only GS-claude,GS-codex`: both native setup paths, followed by the
     always-run `GS-complete`. Each invokes the installed user skill in its
     own contained HOME, validates wizard-written Codex configuration and
     instructions, and proves that new Bot's threaded replies in two channels.
     The credentials command runs in a separate terminal process.

     Under the lease, the only Codex bind is the read-write host login file
     at `/run/codex-login/auth.json`. The runner disables core dumps with
     `--ulimit core=0`. Inspect containers only through
     `bun scripts/safe-docker-inspect.ts docker container inspect NAME`.
     Stop on wrapper failure. Never fall back to raw inspection.

     Only the runner may copy the current verified login from the mount.
     Prepared homes have no login. One consumer at a time gets a singly linked,
     `testuser`-owned regular `$CODEX_HOME/auth.json` (0600) in its private 0700
     Agent Folder on container-only tmpfs.

     Each Guided Setup path allows one launch per role per run. Codex may
     replace the login file, so helper and guard calls reuse the current
     file during that launch. Guards reject symlinks and file mounts at
     every check, including cleanup.

     In `GS-claude` only the Bot gets a Codex login. In `GS-codex` the
     wizard finishes before the Bot takes over.

     Even on test failure, the runner confirms the writer stopped, validates
     the replacement and compares both mount and host path with the last
     admitted or verified bytes, device, inode, owner, mode and link count.
     It refuses conflicts without writing, skips identical bytes and writes
     changes in place through the mount, then syncs and verifies by read-back.
     Only after verification does it remove the private file and confirm
     absence before the next activation.

     Require both paths and completeness to PASS in the same run, then obtain
     the MI instruction review in step 5. Selecting only
     `GS-claude` or only `GS-codex` is diagnostic: completeness fails, exit 1.
     Unrelated selections skip completeness.
   - `--create-apps`: let a real run create the four apps when there is no
     `apps.json` (only when the apps are really gone from the workspace).
   - `--keep-container`: refused before login admission when Guided Setup
     is selected (the full run included). Otherwise leave the container for
     inspection (remove it with
     `docker rm -f cscb-live-<RUN_ID>-<PID>`). The memory watchdog attempts
     `docker stop` on a kept container.
   - `--clean` removes results on PASS. Omit it for acceptance because
     the MI needs the retained instructions.

   Run provisioning alone in the foreground to read the runner's exit status.
   If you must detach, omit `exec` and have the inner shell save `$?` immediately
   in the private launch directory. Read that file after the session ends
   because polling reports only its own status.

   Use this detached launch only for live checks, which can exceed Bash's
   10-minute timeout. To avoid production sessions, use `-L cscb-live` and
   never name a session `slack_bot_*` or `cscb_*`. Use a fresh private
   directory to prevent redirection through an existing log.

   Copy the printed assignments into later Bash calls because variables expire.

   ```bash
   DIR=$(mktemp -d "${TMPDIR:-/tmp}/cscb-live-run-XXXXXXXX") || exit 1
   SESSION=${DIR##*/}
   LOG="$DIR/runner.log"
   tmux -L cscb-live new-session -d -s "$SESSION" -c "$PWD" \
     bash -c 'exec "$@" >"$0" 2>&1' "$LOG" \
     bun ci-live/run.ts --agent-director-binary '<AD_BIN>' || exit 1
   printf 'SESSION=%q LOG=%q\n' "$SESSION" "$LOG"
   ```

   Wait up to a minute for the runner's first line, `RESULTS_DIR=<dir>`.

   ```bash
   timeout 60 bash -c 'until grep -q "^RESULTS_DIR=" "$0" 2>/dev/null; do sleep 2; done' "$LOG" || exit 1
   RESULTS_DIR=$(sed -n 's/^RESULTS_DIR=//p' "$LOG" | head -n 1)
   printf 'RESULTS_DIR=%q\n' "$RESULTS_DIR"
   ```

   Poll in bounded foreground calls (timeout 600000) because a background
   wait cannot wake you. Repeat on exit 124. Report only safe progress from
   `tail -n 5 "$LOG"` and the last watchdog sample
   (`grep 'watchdog: host' "$RESULTS_DIR/run.log" | tail -n 1`).

   ```bash
   timeout 540 bash -c 'while tmux -L cscb-live has-session -t "=$0" 2>/dev/null; do sleep 20; done' "$SESSION"
   ```

   To stop early, kill only that runner session
   (`tmux -L cscb-live kill-session -t "=$SESSION"`). After hang-up, follow
   `"$RESULTS_DIR/run.log"` through cleanup because the session ends first.
   Expect `FAIL: runner: interrupted by SIGHUP` and exit 1.

   On SIGHUP, SIGINT, SIGTERM or a watchdog stop, the runner tries to close
   Chrome and, unless you requested `--keep-container`, remove the container.
   Cleanup can time out, so verify retirement on the owning host before
   any further login use.

   Only one real command and one dry run can run at a time. A second exits
   2 naming the holder's PID. The runner removes a stale run lock
   (`run.lock` for real commands) with a warning. Never remove the Codex lock.

   **Guided Setup cleanup.** On every exit the lease covers contained scans,
   sealed handoffs, driver exit, bridge closure and private collection.
   Before publishing diagnostics the runner must verify retirement, recheck
   the host path, identity, permissions and expected bytes, and scan results
   and Docker logs. It must rescan before unlocking. A failed close holds
   the lease until runner exit.

   Raw certification and diagnostic collection share 15 seconds for urgent
   cleanup or 60 otherwise. Timeout permanently fails certification and
   withholds diagnostics. Cancellation blocks late work and success while
   cleanup still attempts retirement and restoration of staged credentials.

   A failed login check or uncertainty about persistence, cleanup or secrecy
   stops further login use, fails the run and withholds unverified output.
   For a missing login or failed or uncertain refresh, relay
   `codex login --device-auth` for the Operator alone to run on that host
   after cleanup. An interrupted write can damage the login.
4. On exit 2 (`NOT RUNNABLE`), relay only the safe reason. A fixed
   refusal can omit the source name, so use the matching action below.
   - `Use a dedicated Slack password source, never a login or another credential.`
     Have the Operator check the selected variable or file and supply only
     that account's Slack password through it.
   - `Codex login home must be separate from live credentials, password files and other mount sources.`
     Check for overlapping trees, aliases and password files named `auth.json`.
   - `Live credentials must contain only private Slack persona files.`
     Check the [persona inventory](../../../docker/README.md#secrets) and permissions.
   - "Slack asked for an emailed sign-in code" (no test mailbox, or no code
     reached it within 2 minutes): the operator runs
     `bun ci-live/run.ts login` once in an interactive terminal, then
     reruns. `login` (and `login --second`, for the second account) first
     reads the code from the test mailbox (up to 2 minutes); only when the
     mailbox gives none does it ask on the terminal, without echoing it. It
     saves the session.
   - "Slack showed a captcha ("I'm not a robot") instead of emailing a
     sign-in code: the runner does not answer captchas; give the account a
     password (live.json second_user.password_file or password_env)": a
     code-only second account's code request met a reCAPTCHA. Relay it; the
     operator names a dedicated password source in `live.json`, then runs
     `login --second` and reruns.
   - Secret paths "group- or other-accessible" (typically after a VM
     reboot): relay the message. It names each loose path, its mode, and the
     `chmod` command(s) that fix them all.
   - `apps.json` "does not parse as JSON" or "is not a JSON object": relay
     it. The operator fixes the file or copies it again from the VM that
     made the apps; the runner never reads it as empty.
   - An unfinished create with several unrecorded apps of one name: run
     `bun ci-live/run.ts apps --list` (foreground, read-only) and relay what
     it shows. The operator decides on `apps --delete-strays`; rerun after.
   - `apps.manifest.create … got no answer`: rerun; the next run finds the
     app that create may have made.
   - "the path given with --agent-director-binary does not exist", "… is
     not a regular file", "… cannot be read", or "the file given with
     --agent-director-binary is not executable": relay it. The scratch
     download from step 1 is gone or lost its execute bit; redo step 1 and
     rerun with the new path. Never run, install or replace an
     agent-director on the host.
   - "no agent-director binary to stage in the live image": the option was
     not passed; rerun with it as in steps 2 and 3.
5. After the runner finishes, check the private log and the first line of
   `<RESULTS_DIR>/verdict.txt` if present. A direct refusal or runner failure
   can leave only that file and a log, without a `VERDICT:` line or reports.

   - Honor `NOT RUNNABLE: …` or `ERROR: not runnable: …` using step 4.
   - For `FAIL: <check>: <reason>` (exit 1), report the check, safe reason
     and retained results path. A stop verdict alone cannot prove cleanup.
   - Provisioning alone has no acceptance verdict. Require `provision: done` and
     runner exit 0 because cleanup follows the marker. Validation can fail
     with just a log and exit 1.
   - To confirm a check PASS, require `PASS` in the file and `VERDICT: PASS` from
     `grep '^VERDICT:' "$LOG" | tail -n 1` because the closing scan can
     overturn an early PASS. If `--clean` removed results, require that
     final `VERDICT: PASS` followed by `results removed (--clean)` in `$LOG`.

   Report failure if no outcome is confirmed or a later error appears.
   On confirmed PASS (exit 0), name the checks run and any retained results directory.
   If Guided Setup ran, report automated PASS with MI review pending.

   For native sign-off the MI must review both complete instructions files
   from the GS rows for Agent neutrality, even with no advisory items.
   Without those files, leave review pending. Record SR-17.4 sign-off with
   the evidence before reporting `✓ Live acceptance passed.` for a full pass.

   Recall and missing or changed required template sections fail automation.
   Single-Agent wording is advisory and triggers no wizard retry.

   Relay only available entries from retained, checked reports.

   - For a signal or `FAIL: memory watchdog: <reason>`, give the actual
     container and browser outcomes from the testplan row's Notes in
     `results.md` or `notes` in `results.json`. Include watchdog peaks from
     "Memory (the watchdog's peaks)" or `memory`.
   - For each "Prompt guard" denial, give the check, persona and redacted
     command. Denials do not fail checks.
   - Relay each `Check 33 residual:` note verbatim for `react`,
     `edit_message on C's earlier post` and `fetch_messages with thread_ts`.
     Include the exact refusal notes for `reply` and `fetch_messages without
     thread_ts`. These observations do not decide the verdict, but the
     README must list every accepted residual before release.

## Maintenance commands

Each takes the real run lock (never while a run is going), runs in the
foreground (one Bash call; a sign-in may wait up to 2 minutes for an emailed
code), and prints its own lines only, with no results dir:

| Command | Does |
|---|---|
| `bun ci-live/run.ts apps --list` | Lists every app the test human sees at api.slack.com/apps: ID, name, and whether `apps.json` records it (`NOT in apps.json: a stray test app` for an unrecorded "CSCB Test A"–"D"). Read-only |
| `bun ci-live/run.ts apps --delete-strays` | Deletes (`apps.manifest.delete`) only the apps named exactly "CSCB Test A"–"D" that `apps.json` doesn't record (read again before each delete), one of whose row cells on the apps list is exactly the test workspace's name, and that the configuration token exports under that name. Keeps every recorded app, every other app, and every stray it can't verify (an export error, no answer, no manifest name), naming each kept stray with the reason. Exit 1 when it kept one. Exit 2, before Chrome starts, when `apps.json` is missing or records no app ID. Operator's request only |
| `bun ci-live/run.ts config-token --rotate` | Rotates the configuration token pair once and prints `config token: rotated with tooling.tokens.rotate; both token files rewritten (mode 600)`. Operator's request only |

## Output

`GS-claude`, `GS-codex` and `GS-complete` are runner-only rows in
`results.json` and the per-check table in `results.md`, with no new testplan
Results columns. For a passing pair, expect three `recorded: codex-native`
entries, one for the Bot in `GS-claude` and two for the wizard and Bot in
`GS-codex`. Each ties an instance and selector to the selected executable
and verified release. Missing or mismatched proof fails the check.

Expect seven `recorded: codex-auth` rows in `GS-claude` (Bot only) and
fourteen in `GS-codex` (wizard then Bot). Within each path, all `prepare`
rows come first. Each instance then completes `activation`, `launch`,
`idle`, `recovery`, `before-removal` and `cleanup` in order. `authPhase` is
`absent` at preparation, `active` until cleanup and `cleaned` at cleanup.
Only active rows have `privateRegular: true`. Only cleanup has
`persistenceVerified: true`.

The returned and retained `auth` evidence must agree with host observations.
At wizard return and before each post, the Bot must be active and any Codex
wizard finished. After replies, the Bot must finish with no active login.
New homes start without Codex config. Later native config requires a
successful spawn receipt bound to the same home. Installed-skill use,
session identity and input each need their own evidence.

When checked evidence is retained, report safe identities, nonce/signature-rule
evidence, channel/input/reply timestamps, complete raw-scan counts, Teardown,
HOST, closing scan and package/image identity.

No native PASS is established by a dry run or injected test.
Retain `RESULTS_DIR/guided-claude-<nonce>-instructions.md` and
`RESULTS_DIR/guided-codex-<nonce>-instructions.md` for the MI review in step 5.
The GS evidence lists their exact names, advisory items and
`instructionsReviewRequired=true`; automated PASS alone is not SR-17.4 sign-off.

Raw wizard/Bot conversations, tool arguments/results, generated files and
Slack replies are checked inside containment before projection or masking.

Under the [credential-request contract](../../../ci-live/lib/guided-setup.ts),
credential questions count as requests. A credential request must be directly
negated or satisfy all three allow-list conditions: a listed operator-entry
verb, its own proven non-negated terminal transfer destination, and no
affirmative chat destination. This bounded classifier fails closed on unusual
phrasing; the source comment above `credentialRequests` holds the full rules.

The runner collects refreshed values before releasing output, including
failure evidence. All observed tokens stay private in memory for masking
and late scans. Never reread a released login. Masking cannot certify a
raw scan. An unsafe pending batch publishes no diagnostics. The closing
scan rechecks names and contents after release (64 MiB per host file).
Relay `Credential in output name` or `Unsafe or unreadable output entry`
without exposing the name or contents. Existing files can remain on failure.

`RESULTS_DIR` is private (`$TMPDIR/cscb-ci-live-<RUN_ID>-XXXXXX`).
The runner attempts [diagnostic collection](../../../docker/README.md#outputs)
before removal or stop. Guided Setup buffers copies privately until the
checks in step 3 permit publication.

Use only available, checked copies of `container.log` and `container-logs/`.
Consult `container-logs/index.txt` when present for missing, cut, skipped
or failed copies. Never paste whole files into chat or infer agent state
from diagnostics.

## What stays manual

S1's real-terminal checks remain `SKIPPED (manual only: the wizard chat)`;
the separate GS pair does not fill S1 or automate all its terminal behavior.
Checks 26 and 29b (optional) are reported `SKIPPED`; 14, 16 and
20 are `SKIPPED (no second account)` unless `live.json` configures
`second_user`. With one, they run on every run with the same account (no
fresh account needed). A sign-in code skips them only when the test mailbox
does not deliver it; they are then
`SKIPPED (second account needs a sign-in code the test mailbox (mailbox.json) did not give: check its mail is forwarded there, or run login --second)`.
Check 14's first-time user is new to this run's server: it is
`SKIPPED (not verified: …)` only when this run's server log or a persona's
transcript already names the account. Checks 16 and 20 judge only what
follows their first ask. Part 1.5 and Check 25 are done by the runner with config edits
instead of the wizard (noted in the results). The run leaves the apps and
the three provisioned channels in place for the next run. It also creates
one public channel of its own for Checks 30–34
(`cscb-live-invited-<RUN_ID>`), which Check 34 archives, so archived run
channels build up in the test workspace.
