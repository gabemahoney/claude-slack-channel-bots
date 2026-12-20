---
name: ci-live
description: Run the live Slack acceptance checks documented in ci-live/README.md against the test workspace in a throwaway docker container. Returns PASS or FAIL per check.
user-invocable: true
allowed-tools: [Bash]
---

# /ci-live

Use this skill for the live pre-deploy checks in `testplans/live-acceptance.md`
against the **test workspace** only. A fresh container installs the package
as a customer would. It uses the `/ci` base `cscb-ci-base:v20` with the new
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
- Never read or relay a Codex login, copy a host Codex home/config into the
  container, forward another host's login, or export a scratch Agent Folder
  or raw native transcript. Let the runner admit the one local login file.
  Credential entry and sign-in/recovery belong in the operator's terminal,
  never either Guided Setup chat or a tool run by its wizard.
- Never bypass a login lease or survivor refusal, keep a login-mounted
  container, substitute a skill root, interpret a TUI, override pending
  readiness or resend uncertain input. Missing installed-skill evidence,
  unknown dialogs and incomplete raw scans fail the check.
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

Step-by-step setup (the files, the Claude credentials, the one-time `login`,
the `hgx` secrets for a new VM) is in `ci-live/README.md`; what a run does
and what it checks is in `docker/README.md` under "/ci-live".

A full run or either `GS-claude`/`GS-codex` selection also needs the host's
own existing Codex login and selected top-level model, matching runner and
image `testuser` UIDs, and no surviving `cscb.codex-login=true` container.
Follow [Guided Setup prerequisites](../../../ci-live/README.md#guided-setup-prerequisites)
and the shared login contract because Codex sign-in stays on its host.
Exclude Codex from new-VM secret replication. App D must be usable in
both test channels and unused by other sessions. The two paths run
sequentially and restore D's credentials.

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
| `live.json` | `{"workspace_domain": "<domain>", "test_email": "<TEST_EMAIL>"}`, optional `second_user` for Checks 14, 16, 20: an `email`, and optionally a password (`password_file` or `password_env`); without one the account signs in by an emailed code read from the test mailbox. Env overrides: `CSCB_LIVE_WORKSPACE`, `CSCB_LIVE_TEST_EMAIL` | operator |
| `slack_config_token` (+ optional `slack_config_refresh_token`) | the workspace's app configuration token (manifest API only). Optional once `apps.json` records all four apps: a missing or refused token, or `no_permission` (the token cannot manage the test apps), gives one `WARNING` and reuses the recorded apps unchecked (no further export, drift check or update); still needed to create an app, resolve an unfinished create or delete strays. `no_permission` never triggers rotation. Rotated with the refresh token when expired, both files saved mode 600 before the new token is used; `bun ci-live/run.ts config-token --rotate` rotates once on demand | operator; the runner rewrites both after a rotation |
| `test_password` (or env `CSCB_LIVE_TEST_PASSWORD`) | the test human's password (email + password login, no 2FA) | operator |
| `playwright-state.json`, `playwright-state-second.json` | the test human's and the second account's browser sessions | the runner / `login`, `login --second` |
| `apps.json` | app, bot, team, channel and user IDs and app-level token names (no secret). All four recorded app IDs permit unchecked reuse when the configuration token is unusable, including `no_permission`. A real run without it creates no app and exits 2, unless given `--create-apps`. One that doesn't parse or isn't a JSON object stops every command that reads it (exit 2); it is never read as empty. A persona entry holding only `pending_create` is an unfinished create: the next run adopts the one matching app on the apps list, creates it when there is none, and exits 2 naming them when there are several. An unrecorded app of that name it can't check, or an apps list it can't read, stops provisioning with the intent kept and nothing created: rerun | the runner |
| `credentials/`, `credentials-staged/` | the personas' credentials files (A–C mounted read-only into the container; D staged until Check 25) | the runner |
| `run.lock` | the PID of the real-mode command (a run, `--provision-only`, `login`, `config-token` or `apps`) in progress. A stale one (its PID not running, or not a runner) is removed with a `WARNING: removed the stale run lock …` line | the runner |
| `mailbox.json` (optional) | the mail.tm test mailbox (`provider`, `api`, `address`, `password`, `account_id`, `token`) that receives the test human's and the second account's forwarded mail; the run reads Slack's emailed sign-in code from it (up to 2 min), counting only mail sent exactly to the signing-in account's own address. `bun ci-live/run.ts mailbox --latest\|--forwarding [--show-body]` shows its newest message or Gmail's forwarding confirm link, and takes no lock | operator; the runner rewrites the token |

Install the runner's own dependency once (Playwright core; it drives the
installed Google Chrome, headless; no browser download):

```bash
(cd ci-live && bun install --ignore-scripts)
```

## Procedure

1. Check docker (`docker info`) and the `/ci` base image with
   `bun scripts/safe-docker-inspect.ts docker image inspect cscb-ci-base:v20`.
   If inspection fails, stop and relay the failure; never fall back to
   raw Docker inspection. If the base is confirmed missing, `/ci` builds
   it when its prerequisites pass; inspect it again through the wrapper
   before continuing. A later `/ci` gate failure is still a failure.
   `/ci` admission FAILs unpublished runtime/client pins, digest or cached-base
   mismatch and any failed pinned-release lookup; there is no warning, offline path
   or override. Follow [the strict-check failure codes and recovery](../../../docker/README.md#pinned-agent-director-release-check):
   update/commit pins and rebuild the base, or restore lookup access and retry
   later. This live run's staged-binary check does not replace that gate.
   Then fetch the binary both
   runs below stage in the live image: the `agent-director-linux-amd64` asset
   of the agent-director release the base pins (`ARG AD_VERSION` in
   `docker/Dockerfile.test.base`), downloaded from agent-director's GitHub
   release into a fresh scratch directory outside the worktree (never
   `~/.config/agent-director`, `~/.local/bin`, anything on `PATH` or
   `node_modules`) and checked against the base's pinned `ARG AD_SHA256`.
   The release's repository is read from that release's own `install.sh`
   (`RELEASE_REPO_SLUG`) in agent-director's source tree in
   `CSCB_AD_SRC_DIR` (the same variable as `/ci`; nothing is fetched into
   it). The file only gets its execute bit, which the runner requires; it
   is never run:

   ```bash
   AD_VERSION="$(sed -n 's/^ARG AD_VERSION=//p' docker/Dockerfile.test.base)"
   AD_SHA256="$(sed -n 's/^ARG AD_SHA256=//p' docker/Dockerfile.test.base)"
   if [ -z "${AD_VERSION}" ] || [ -z "${AD_SHA256}" ]; then
     echo "non-runnable: docker/Dockerfile.test.base sets no ARG AD_VERSION or ARG AD_SHA256: run /ci-live from the repo root"
   elif [ -z "${CSCB_AD_SRC_DIR:-}" ]; then
     echo "non-runnable: CSCB_AD_SRC_DIR is unset: set it to a checkout of agent-director's source tree holding the tag v${AD_VERSION}"
   else
     AD_REPO="$(git -C "${CSCB_AD_SRC_DIR}" show "v${AD_VERSION}:skills/install-agent-director/install.sh" 2>/dev/null | sed -n 's/^readonly RELEASE_REPO_SLUG="\(.*\)"$/\1/p')"
     AD_BIN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cscb-ci-live-ad-release-XXXXXX")"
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
     else
       chmod 0755 "${AD_BIN}"
       echo "release binary: ${AD_BIN}"
     fi
   fi
   ```

   On a `non-runnable:` line, stop and relay it. Otherwise note the path the
   `release binary:` line prints and write it literally as `<AD_BIN>` in the
   commands below (shell variables don't survive from one Bash call to the
   next). Without `--agent-director-binary` the runner stages the host's own
   agent-director binary, which the image build refuses unless it is that
   release's, so both runs below always pass the option. When the last run
   has its verdict, remove the scratch directory (`rm -rf` the directory
   holding `<AD_BIN>`).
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
   plan's order in a fresh container, then removes it. The run is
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
   - `--provision-only [--stage apps|install|tokens|channels]`: provisioning only.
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

     Require both paths and completeness to PASS in the same run, then obtain
     the MI instruction review in step 5. Selecting only
     `GS-claude` or only `GS-codex` is diagnostic: completeness fails, exit 1.
     An unrelated selection skips completeness and admits no Codex login.
   - `--create-apps`: let a real run create the four apps when there is no
     `apps.json` (only when the apps are really gone from the workspace).
   - `--keep-container`: refused before login admission when Guided Setup
     is selected (the full run included). Otherwise leave the container for
     inspection (remove it with
     `docker rm -f cscb-live-<RUN_ID>-<PID>`). A memory watchdog stop still
     stops it (`docker stop`, freeing its memory) and keeps it.
   - `--clean`: remove the results dir on PASS.

   A Bash call ends after 10 minutes, so never run a real run in the
   foreground, and never wait for it with a background timer or a background
   process: you would go idle with nothing to wake you. Start it in a
   detached tmux session on its own tmux server (`-L cscb-live`, so nothing
   touches the tmux server that holds the production `slack_bot_*` sessions;
   never name a session `slack_bot_*` or `cscb_*`), with its output tee'd to
   a log. Shell variables don't survive from one Bash call to the next: note
   the session name, the log path and the results dir these commands print,
   and write them literally into the later calls.

   ```bash
   ID=$(date +%s); LOG="/tmp/cscb-live-run-$ID.log"
   tmux -L cscb-live new-session -d -s "cscb-live-run-$ID" \
     "cd '$PWD' && bun ci-live/run.ts --agent-director-binary '<AD_BIN>' 2>&1 | tee '$LOG'"
   echo "session cscb-live-run-$ID, log $LOG"
   ```

   Take the results dir from the runner's first line, `RESULTS_DIR=<dir>`
   (wait for it with a bounded loop; it appears within seconds):

   ```bash
   timeout 60 bash -c 'until grep -q "^RESULTS_DIR=" "$0" 2>/dev/null; do sleep 2; done' "$LOG"
   RESULTS_DIR=$(sed -n 's/^RESULTS_DIR=//p' "$LOG" | head -n 1); echo "$RESULTS_DIR"
   ```

   Then poll `verdict.txt` with bounded foreground loops, each one Bash call
   of at most 9 minutes (timeout 600000). Repeat the call until the verdict
   is there; between calls, report progress from the log's last lines
   (`tail -n 5 "$LOG"`) and, for memory, the last watchdog sample
   (`grep 'watchdog: host' "$RESULTS_DIR/run.log" | tail -n 1`):

   ```bash
   timeout 540 bash -c 'until [ -s "$0/verdict.txt" ]; do sleep 20; done' "$RESULTS_DIR"; \
     echo "exit=$? (124: not yet; poll again)"; \
     tmux -L cscb-live has-session -t "cscb-live-run-$ID" 2>/dev/null && echo "run: still going" || echo "run: ended"
   ```

   If the session has ended and `verdict.txt` is still missing, report the
   last lines of `$LOG` as the failure. To stop a run early, kill its session
   (`tmux -L cscb-live kill-session -t cscb-live-run-$ID`): the runner
   handles the hang-up (and SIGINT and SIGTERM) like an interrupt, removes
   the test container, writes the results so far with
   `FAIL: runner: interrupted by SIGHUP` and exits 1 (`$LOG` stops there;
   `$RESULTS_DIR/run.log` has every line). Only one real-mode
   command (a run, `--provision-only`, `login`, `config-token` or `apps`) and
   one dry run can run at a time: a second one exits 2 naming the PID that
   holds the lock. A stale lock is removed with a `WARNING` and the run goes
   on.

   For Guided Setup, cleanup retains the shared Codex lease through contained
   scans, verified container retirement, login postchecks and retained-output
   scans, on normal exit, timeout, interruption and watchdog stops. A stopped
   container with the login mount is not retired. A failure retains the
   lease until runner exit; survivor refusal still guards the next run.

   Raw certification and diagnostic collection share one 15-second urgent
   or 60-second ordinary allowance. Timeout withholds diagnostics and
   permanently fails certification, while container retirement proceeds
   promptly with the lease held.

   Cancellation fences continuations from
   pending operations and helper returns, preventing further Slack/native
   work, additional cleanup operations and late success. Staged credentials
   are still restored when the run unwinds.
   Report incomplete cleanup or scans as failures, never as native PASS.
4. If it exits 2, relay the reason, which names the fix:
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
     operator gives the account a password in `live.json`, then runs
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
5. Read the first line of `<RESULTS_DIR>/verdict.txt`:
   - `PASS` → exit 0, report `✓ Live acceptance passed.` and the results dir;
     when Guided Setup ran, report automated PASS with MI instruction review
     pending until the review below is recorded.
   - `FAIL: <check>: <reason>` → relay it verbatim with the results dir path.
   - `FAIL: memory watchdog: <reason>` → the watchdog stopped the run: it
     closed Chrome at once and removed the container (with
     `--keep-container` on a non-Guided selection, stopped it with `docker stop`
     and kept it). Relay it
     verbatim with the peaks from `results.md`'s "Memory (the watchdog's
     peaks)" section and the results row's Notes, which say what the cleanup
     actually did.
   - `NOT RUNNABLE: …` → relay the reason (it names the file or variable to fix).

   For the native pair, have the MI review both complete retained instructions
   files listed in the GS rows for Agent neutrality, using the advisory items,
   then record SR-17.4 sign-off alongside the native evidence. Review is
   required even with zero items: `GS-complete` and automated PASS leave it
   pending. Recall and missing or changed required template sections fail the
   automated check; single-Agent wording is advisory, with no failure or
   wizard retry.

   After a PASS or a FAIL, also relay each denial listed in `results.md`'s
   "Prompt guard" section (its check, persona and command): a denial fails
   nothing, but it shows a bot Claude's detour.

   After a PASS or a FAIL, also relay Check 33's recorded outcomes from
   `results.md`: each note in Check 33's row that starts `Check 33 residual:`
   (one each for `react`, `edit_message on C's earlier post` and
   `fetch_messages with thread_ts`, saying `accepted`, `refused by Slack
   (<code>)`, `refused with no Slack code`, `made, with no result` or `not
   made`), word for word. They are recorded, never judged: every call Slack
   accepted is a residual the README must state before the release. Relay
   Check 33's two refusal-code notes from the same row word for word too:
   `reply: refused by Slack (<code>)` and `fetch_messages without thread_ts:
   refused by Slack (<code>)`.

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
Report the safe identities, nonce/signature-rule evidence,
channel/input/reply timestamps, complete raw-scan counts, Teardown, HOST,
closing scan and package/image identity. Omit `--clean` to retain the evidence.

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

Uncertified raw scans withhold copied diagnostics and fail cleanup. Keep
only safe projections and sanitized diagnostics; a clean redacted artifact
cannot establish a clean raw conversation. Late output is scanned again
using the original and refreshed secret values retained privately in memory.

`RESULTS_DIR` (`$TMPDIR/cscb-ci-live-<RUN_ID>-XXXXXX`, outside the repo):
`verdict.txt`, `results.json`, `results.md` (per-check status, reason and
evidence — message timestamps, conversation IDs and redacted log lines, never
a token — plus one row in the testplan's Results-table format, ready to
paste, the prompt guard's denials (check, persona, command) and the memory
watchdog's peaks; `results.json` has them under `promptGuard` and
`memory`), `run.log` (redacted, with the `watchdog:` samples),
`container.log`, and `container-logs/`: copied before the container is
removed or stopped on every run (a signal, a memory watchdog stop and
`--keep-container` included), each redacted, whole lines only (an
unterminated last line left out): first, for each persona A–D with a tmux
session, `pane-persona_<x>.txt` (`tmux capture-pane -p -J -S -200`, at most
its last 2 MiB); then the container's own logs, each at most its last
20 MiB: CSCB's `server.log` (with `server.log.1` …), `startup-errors.log`,
`cron.log` and `permission-trail.jsonl`, Check 28's `boot-start.log`,
agent-director's `agent-director-errors.log` and
`agent-director-ad-trail.jsonl`; then for each persona
`transcript-persona_<x>.jsonl` (the last 200 lines of its newest Claude
transcript, at most its last 2 MiB); and `index.txt`, which says which were
copied, cut, not there, skipped or not copied (a pane tmux didn't capture
within 5 s included). A pane and a transcript are also masked across
Claude Code's own hard wraps (every piece of a split secret or token, every
10-character fragment of a secret), at the price of some over-masking. To
trace a failed check, read them there (`grep`, never `cat` a whole file into
the chat). A permission prompt on a persona's pane, with no tool result after
the last tool call in its transcript, is a prompt nobody answered; with no
prompt on the pane, the call was let through and never finished. Kept on FAIL; on PASS kept unless `--clean`.

Exit codes: 0 PASS, 1 FAIL, 2 not runnable.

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
