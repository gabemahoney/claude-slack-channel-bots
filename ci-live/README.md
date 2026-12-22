# ci-live: operator setup

This directory is the runner for `/ci-live`, the live Slack acceptance run of
`testplans/live-acceptance.md` in a throwaway docker container. What a run does, how it
keeps the production bots and the secrets safe, and what it checks are in
`docker/README.md` under "/ci-live". This page takes the operator from the
state below to a full run, then covers setting up a new VM.

Type every secret only at a hidden prompt in your own terminal. Never paste
one into a chat, an agent session, a ticket or a command line. The one
exception is `hgx`, which takes a value only as an argument (see
[A new VM](#a-new-vm)).

## Where you start

- The test workspace `cscb-ci-test`: a free Slack workspace signed up with a
  non-SSO email, never a production workspace. It has one human account, the
  test human, with email and password login and no 2FA.
- In `~/.config/cscb-test/` (mode 700; `CSCB_LIVE_CONFIG_DIR` overrides it),
  each file mode 600:
  - `slack_config_token`: the workspace's app configuration token (optional
    once `apps.json` records the four apps, as it does here: see step 1);
  - `live.json`: the workspace and the test human's email;
  - `test_password`: the test human's password;
  - `apps.json`: the IDs of the four apps "CSCB Test A" to "CSCB Test D",
    which already exist in the workspace;
  - `mailbox.json`: the test mailbox, a mail.tm account for the test human's
    forwarded mail (see [The test mailbox](#the-test-mailbox)). It was
    created on the current VM through mail.tm's API, and its address is also
    in `/tmp/cscb-test-mailbox-address.txt`.
- Keep [Slack inputs](../docker/README.md#secrets) outside `$HOME/.codex`,
  any `CODEX_HOME` override and their aliases. For password sign-in, give
  each account a dedicated source. Fix any [refusal](../docker/README.md#refusals-and-recovery)
  before retrying.
- On the VM, install Docker, Google Chrome (`google-chrome --version`) and
  Bun >=1.4.1 (tested on 1.4.4). Set `CSCB_AD_SRC_DIR` to an agent-director
  checkout holding the base's release tag (`ARG AD_VERSION` in
  `docker/Dockerfile.test.base`, `v0.22.0-rc.3`).

  Check the base with
  `bun scripts/safe-docker-inspect.ts docker image inspect cscb-ci-base:v21`.
  If confirmed missing, run `/ci` once with `CSCB_AD_SRC_DIR` set (see
  [the base build procedure](../docker/README.md#how-the-base-gets-the-release)).
  Stop on an inspection error without falling back to raw inspection.

  [Stage the release binary](#stage-the-release-binary) from agent-director's
  GitHub release in a scratch directory and check `agent-director-linux-amd64`
  against the base's pinned SHA-256. Steps 5 and 6 pass it with
  `--agent-director-binary`. The runner stages it in the live image without
  running it on the host.

  The build checks the version, commit and SHA-256 against the runtime
  record and proves the independently pinned `0.22.0-rc.3` client accepts it.
  Without the option the runner stages the host's own agent-director binary,
  which the build refuses unless it matches [that release](../docker/README.md#the-live-images-agent-director).

- For a full run or either Guided Setup check, use the host's own existing
  Codex login and a top-level model in its selected `config.toml`. Complete
  sign-in in your terminal before running. Never transfer a login from
  another host.

  The runner rebuilds `cscb-ci-live:v2` from `cscb-ci-base:v21`. As `testuser`,
  the build requires the launch PATH to select `/usr/local/bin/codex` and
  [verifies the native 0.179.0 package](../docker/README.md#what-the-base-holds),
  including the resolved `/opt/codex/0.179.0/bin/codex` and its companions.
  See [Guided Setup prerequisites](#guided-setup-prerequisites).

Not there yet: the refresh token (step 1), the Claude credentials if your
shell lacks them (step 2), the test human's browser session (step 4), and the
Gmail filter that forwards the test human's mail to the test mailbox, if you
have not set it up (step 4). The
first run installs the four apps, generates their app-level tokens, writes the
personas' credentials files, and creates the public channels `a-home`,
`coordination` and `d-home` (the plan's A-home and D-home: Slack channel names
are lowercase). You create no app, token or channel by hand.

See what is there (mode, size and name, never the contents), the personas'
credentials files included:

```sh
stat -c '%a %s %n' ~/.config/cscb-test ~/.config/cscb-test/* ~/.config/cscb-test/credentials*/*
```

The runner stops (exit 2) when the directory, a secret file or a persona's
credentials file is open to group or others. Its message names each such
path, its mode, and the `chmod` command(s) that fix them all (`chmod 700` for
a directory, `chmod 600` for a file): run them, then rerun. The runner never
changes a mode itself.

A VM reboot can loosen these modes: at boot the pod's `fsGroup` re-applies
its group to the files. After a reboot, check the modes with the `stat`
above before a run.

The base pins Bun to `1.4.4` and the agent-director runtime and bundled client
to `0.22.0-rc.3`. The runtime's peeled release commit is `AD_COMMIT` in that block.

These pins are independent of the [host CLI checks](../docs/agent-director.md#checking-your-agent-director-install).
The Codex Bots check sets the serving minimum at `0.20.0` (release candidates
included), even on Claude-only hosts. CSCB retains the Phase 1 check at
`0.12.0` (also the client's CLI minimum) and the Agent Delivery check at `0.19.0`.

A `/ci` admission must pass the
[pinned-release and cached-base check](../docker/README.md#pinned-agent-director-release-check):
unpublished pins, digest mismatch, lookup failure and mismatched provenance FAIL
without an offline path or override. Update pins and rebuild for drift, or
restore lookup access and retry later; the live runner's binary check remains
separate. See [the base's provenance record](../docker/README.md#what-the-base-holds).

## Membership readiness in a run

For verified setup results, supply a usable app configuration token so the runner can export C’s manifest and check both `member_joined_channel` and `channel_left`. Keep `apps.json` and provisioning outcomes available: a manifest update/adopted drift needs one reinstall, a newly created app one install, and unchanged reuse no redundant reinstall. Tokenless reuse can run other checks but leaves setup uninspectable, recorded as `SKIPPED (not run: …)` with its limit.

The runner’s `setup-ready` check runs after channel checks with C up, before Check 24. It matches the authenticated installation, records subscription/reinstall evidence, rejects another app’s installation, reads back the record and checks C’s saved choices stayed unchanged. `setup-restart` runs after Check 28, before Part 11, and requires the same record and installation under a different server PID with no further reinstall. Missing subscriptions or incomplete reinstall fails; missing prior evidence, unknown setup or the same process cannot pass. Neither check fills a Results column, and inventory status is separate from setup readiness.

Checks 30–34 use `channel_mode` strict/open and one shared list: the live join gives C `mentions` with verified membership, strict mode preserves its proven `all` assignment, and the kick removes its choice while recording membership false and the leave. Ordinary live events do not verify app subscriptions. The runner cannot inspect subscriptions without a usable manifest export, and it does not exercise or reconstruct a leave and rejoin wholly during downtime with no authoritative absence or observed leave. See [the live plan](../testplans/live-acceptance.md#runner-only-membership-readiness) for the evidence steps.

## 1. The files

Each snippet reads the value at a prompt and writes it with the shell's
built-in `printf`, so the value is never on a command line, in the history or
in a process list. `umask 077` makes each new file mode 600; a file that
already existed keeps its old mode.

The configuration token and its refresh token. A run uses the configuration
token to check the apps against `slack-app-manifest.yml` through the manifest
API, and to update a drifted app or create a missing one. Once `apps.json`
records all four apps, the token is optional: a missing or refused token, or
`no_permission` (the token cannot manage the test apps), gives one `WARNING`
and reuses the recorded apps unchecked, with no further export, drift check
or update. `no_permission` never triggers rotation; creating an app or
resolving an unfinished create still needs a usable token (exit 2 without it).
A configuration token lasts 12 hours. With the refresh token, the runner rotates the pair
when the token has expired and saves both files (mode 600). Write the
refresh token issued with the token in `slack_config_token` (the same
**Generate Token** click shows both). If you no longer have it, generate a
new pair at <https://api.slack.com/apps> under **Your App Configuration
Tokens**, for the workspace `cscb-ci-test`, and write both:

```sh
( umask 077; IFS= read -rs -p 'App configuration token (not shown): ' v \
  && printf '%s\n' "$v" > ~/.config/cscb-test/slack_config_token; echo )
( umask 077; IFS= read -rs -p 'Refresh token (not shown): ' v \
  && printf '%s\n' "$v" > ~/.config/cscb-test/slack_config_refresh_token; echo )
```

When a run exits 2 naming `slack_config_token`, write a fresh pair the same
way.

To check that the pair rotates, rotate it once:

```sh
bun ci-live/run.ts config-token --rotate
```

It prints
`config token: rotated with tooling.tokens.rotate; both token files rewritten (mode 600)`.
It exits 2 when there is no refresh token or Slack refuses it: write a fresh
pair. It takes the run lock (see step 6), so it doesn't run beside a run.
Each rotation replaces both tokens, so the `hgx` copies go stale (see
[A new VM](#a-new-vm)).

To replace `live.json` (the workspace and the test human's email):

```sh
( umask 077; IFS= read -r -p 'Test human email: ' e \
  && printf '{"workspace_domain": "cscb-ci-test", "test_email": "%s"}\n' "$e" > ~/.config/cscb-test/live.json )
```

A nonempty `CSCB_LIVE_TEST_PASSWORD` takes precedence over the file.
To replace the test human's password file, run

```sh
( umask 077; IFS= read -rs -p 'Test human password (not shown): ' v \
  && printf '%s\n' "$v" > ~/.config/cscb-test/test_password; echo )
```

## 2. Claude credentials

The bot Claudes in the container need an API key. The runner takes it only
from `CI_ANTHROPIC_API_KEY`, `CI_ANTHROPIC_BASE_URL` and `CI_ANTHROPIC_MODEL`,
never from the host's own `ANTHROPIC_*`. A raw `sk-ant-` key needs only
`CI_ANTHROPIC_API_KEY`; a gateway key needs all three. Check which are set
(names only):

```sh
env | cut -d= -f1 | grep '^CI_ANTHROPIC_'
```

If they are missing, set them in the shell that will run `/ci-live`:

```sh
IFS= read -rs -p 'Claude API key (not shown): ' CI_ANTHROPIC_API_KEY && export CI_ANTHROPIC_API_KEY; echo
export CI_ANTHROPIC_BASE_URL='<GATEWAY_BASE_URL>' CI_ANTHROPIC_MODEL='<GATEWAY_MODEL>'   # gateway key only
```

## 3. Install the runner's dependency (once per checkout)

From the repo root:

```sh
(cd ci-live && bun install --ignore-scripts)
```

This installs `playwright-core` only. It drives the installed Google Chrome
and downloads no browser. Always pass `--ignore-scripts`.

## 4. Sign the test human in (once)

Run this in your own interactive terminal, from the repo root. It asks on the
terminal, which an agent's shell doesn't have:

```sh
bun ci-live/run.ts login
```

It signs the test human in to `cscb-ci-test.slack.com` with the email and
password, in headless Chrome. The first time Slack sees a new device, it
emails the test human a sign-in code, and the command asks:
`Slack emailed the test human a sign-in code. Type it (not shown):`. Type the
code from the test human's inbox (with the test mailbox below, another
terminal's `bun ci-live/run.ts mailbox --latest --show-body` shows it too). It saves the
session to
`~/.config/cscb-test/playwright-state.json` (mode 600) and prints
`login: the test human signed in; session saved to <path> (mode 600)`.

Later runs reuse that session and read the password only when Slack needs a
fresh sign-in. When Slack emails a new-device code during a run, the run reads
it from the test mailbox (below) and types it. With no mailbox, or no code
within 2 minutes, it exits 2 with "Slack asked for an emailed sign-in code":
run `login` again. `login` itself reads the mailbox the same way first, then
asks on the terminal. It takes the same lock as a run (see step 6): while a run is going,
it exits 2.

### The test mailbox

The test mailbox is a [mail.tm](https://mail.tm) account that receives the
test human's mail through a Gmail filter, so a run can read Slack's sign-in
code itself. `~/.config/cscb-test/mailbox.json` (mode 600) holds its
`provider`, `api`, `address`, `password`, `account_id` and `token`. The runner
rewrites the file when mail.tm wants a fresh token. Print the address
(`<MAILBOX_ADDRESS>` below; it is not a secret):

```sh
jq -r .address ~/.config/cscb-test/mailbox.json
```

The test human's email, `<TEST_EMAIL>`, is a `+cscbtest` address of your
Gmail account. In that account's Gmail settings, once:

1. Under **Forwarding and POP/IMAP**, **Add a forwarding address**:
   `<MAILBOX_ADDRESS>`. Gmail emails the mailbox a confirmation, with a link
   and no code.
2. Print its confirm link, then open the link in a browser and confirm:

   ```sh
   bun ci-live/run.ts mailbox --forwarding
   ```

   It prints `confirm link: https://mail-settings.google.com/…` on a line of
   its own, on purpose, and never the cancel link.
3. Keep **Disable forwarding** selected on that page, so only the filter
   forwards.
4. Under **Filters and Blocked Addresses**, **Create a new filter** with
   **To** `<TEST_EMAIL>`, then tick **Forward it to** `<MAILBOX_ADDRESS>` and
   **Create filter**.
5. Check it: email `<TEST_EMAIL>` from another account, then run
   `bun ci-live/run.ts mailbox --latest`. It shows the newest message's
   time, sender (as `an address at <domain>`) and subject.

With the forwarding in place, a run that meets Slack's code prompt for the
test human waits up to 2 minutes for the code in the mailbox, types it and
goes on; otherwise it exits 2 and you run `login`. `docker/README.md` under
"The test mailbox" has the run's log lines and the `mailbox` command's
output.

If the mailbox is lost (no `mailbox.json`, or `mailbox` exits 2 because
mail.tm refuses its password), remove any old `mailbox.json` and create a new
one. This creates a mail.tm account with a random address and password
through mail.tm's API and writes `mailbox.json` (mode 600), with no value on a
command line. The runner fetches the token itself:

```sh
( umask 077; set -eo pipefail; cd ~/.config/cscb-test
  [ ! -e mailbox.json ] || { echo 'mailbox.json exists: remove it first'; exit 1; }
  api=https://api.mail.tm
  domain=$(curl -fsS "$api/domains" | jq -r '(."hydra:member"? // .) | map(select(.isActive)) | .[0].domain')
  A="cscb-$(openssl rand -hex 6)@$domain"; P=$(openssl rand -hex 24); export A P
  id=$(jq -n '{address: env.A, password: env.P}' \
    | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$api/accounts" | jq -r .id)
  jq -n --arg api "$api" --arg id "$id" \
    '{provider: "mail.tm", api: $api, address: env.A, password: env.P, account_id: $id}' > mailbox.json
  echo "new mailbox: $A" )
```

Then repeat the Gmail steps with the new address: add it as a forwarding
address, confirm it with `mailbox --forwarding`, and point the filter's
**Forward it to** at it.

## 5. Check the harness (optional)

### Stage the release binary

Before the dry run or step 6, run this in Bash from the repo root with a
temporary root outside the checkout, login homes and `PATH`. The
[pin reader](../scripts/lib/ad-latest.ts) checks the base recipe, package
manifest and lockfile. Git reads the repository name from the local release tag.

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
  exit 2
fi
: "${CSCB_AD_SRC_DIR:?Set CSCB_AD_SRC_DIR to the agent-director checkout}"
AD_REPO="$(git -C "$CSCB_AD_SRC_DIR" show "v$AD_VERSION:skills/install-agent-director/install.sh" | sed -n 's/^readonly RELEASE_REPO_SLUG="\(.*\)"$/\1/p')"
[ -n "$AD_REPO" ] || exit 2
AD_BIN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cscb-ci-live-ad-release-XXXXXX")" || exit 2
AD_BIN="$AD_BIN_DIR/agent-director-linux-amd64"
curl -fsSL -o "$AD_BIN" "https://github.com/$AD_REPO/releases/download/v$AD_VERSION/agent-director-linux-amd64" || exit 2
[ "$(sha256sum "$AD_BIN" | cut -d' ' -f1)" = "$AD_SHA256" ] || exit 2
chmod 0755 "$AD_BIN" && printf '%s\n' "$AD_BIN"
```

Stop unless the verified path prints, then carry it into new shells as
`AD_BIN`. Stage the binary only, keeping it off the host's `PATH` and out
of `~/.config/agent-director`, `~/.local/bin` and `node_modules`. Never run
it on the host and remove the download directory after the last run.

### The dry run

```sh
bun ci-live/run.ts --dry-run --agent-director-binary "$AD_BIN"
```

It reads no real Codex login or config, takes no Codex lease and makes no
model call. Its Guided Setup rows are skipped; a dry-run PASS establishes no
native setup acceptance. It reads no secret, needs no Claude credentials,
takes about a minute (a few when the image is rebuilt) and must end with
`VERDICT: PASS`. It builds the
live image with the given binary, which the runner checks by reading only
(it must be an executable regular file, else the run exits 2 naming the
option) and never runs on the host. A binary that is not the release's
fails the image build, and the `container` row says to give that release's
`agent-director-linux-amd64` with `--agent-director-binary`. Among its rows,
`prompt-guard` shows the prompt guard denying a fixture prompt no check
expects. It has a lock of its own, so it can run beside a real run.

## 6. Run

From the repo root of the checkout you want to test, in a tmux session. Allow
the existing 2–3 hours plus an estimated 30–60 minutes for the Guided Setup
pair with warm images and a saved Slack session; this is not a measured
full-run duration:

```sh
bun ci-live/run.ts --agent-director-binary "$AD_BIN"
```

`--agent-director-binary` takes the binary to stage in the live image, the
one staged in step 5 (a new shell has no `$AD_BIN`: use the path the staging
printed). It combines with the other run flags (`--only`, `--keep-container`,
`--clean`, `--create-apps`), never with `--provision-only` or `--stage`,
which build no image.

`--keep-container` is refused before Codex admission when either Guided
Setup path is selected, including a full run. Omit `--clean` when retaining
acceptance evidence. An unrelated `--only` selection does not read the
Codex login/config, take its lease or run a native Guided Setup conversation.

The first line is `RESULTS_DIR=<dir>`, the run's results directory. The
runner provisions the workspace and packs the working tree as it is on
disk (the Build column marks uncommitted changes with `+uncommitted`).

Every start rechecks the [package](../docker/README.md#codex-admission-login-and-scratch-lifecycle)
and [Slack files](../docker/README.md#secrets). The read-only credentials
mount starts with A–C, temporarily gains D for each selected Guided path
before Check 1 and gains D separately at Check 25. Restarts allow D if present.

Use the [detached launch in `/ci-live` steps 3–5](../.claude/skills/ci-live/SKILL.md#procedure)
only for check runs. Wait for the runner session to end and, after a hang-up,
follow `run.log` through cleanup. The closing scan can reverse an early PASS.

To install the four apps and generate their app-level tokens separately,
run `bun ci-live/run.ts --provision-only` in the foreground and check its
exit status. If you must detach, have the inner shell save `$?` in the private
launch directory immediately after the runner returns. Read that file when
the session ends because polling reports only its own status.

| Outcome | What to report |
|---|---|
| Passing checks | Confirm `PASS` in `verdict.txt` against the final `VERDICT: PASS` in the runner log. If `--clean` removed results, require that line followed by `results removed (--clean)` in the private launch log. Missing confirmation or a later failure means FAIL. |
| Refusal or failure | Honor `NOT RUNNABLE: …` or `ERROR: not runnable: …` (exit 2) and `FAIL: …` (exit 1) even without a `VERDICT:` line or reports. Relay only the safe reason and follow the [recovery instructions](../docker/README.md#refusals-and-recovery) if it omits the name. |
| `--provision-only` or `--stage` | Require `provision: done` and runner exit 0 to confirm provisioning alone. The marker precedes cleanup. Validation can fail with just a log and exit 1. |

Use the testplan row and notes in `results.md` only when retained and checked.
See [Outputs](../docker/README.md#outputs) for diagnostic limits and Guided
Setup publication checks. Use agent-director alone for agent state.

Retained reports list `GS-claude`, `GS-codex` and `GS-complete` in the
per-check table and `results.json` without adding a testplan column.
Retain their wizard/Bot identities, run
nonce, generated-instructions rule, channel/input/reply timestamps and
complete raw-scan counts with the package commit/version and image
qualification.

Check for three `recorded: codex-native <launch JSON>` records across a
passing pair. Each names the AD instance, private selector, selected native
path and verified release. `GS-claude` records its Codex Bot, and `GS-codex`
records the Codex wizard first, then its Bot.

Check the [ordered login checkpoints](../docker/README.md#guided-setup-native-pair)
against `auth` in the returned and retained state. Expect seven
`recorded: codex-auth` rows for `GS-claude` and fourteen for `GS-codex`.

The passing pair lists advisory review items and both redacted files,
`RESULTS_DIR/guided-claude-<nonce>-instructions.md` and
`RESULTS_DIR/guided-codex-<nonce>-instructions.md`. Retain them for MI review.

At [checked state export](../docker/README.md#guided-setup-native-pair),
look in GS evidence or failure notes for `guided-<agent>-<nonce>-state.json`
or a withholding notice. An earlier safety failure can leave neither.
A partial snapshot cannot certify completion.

Retain only checked projections and sanitized diagnostics. Never export
Agent Folders, raw native transcripts or credentials.

The [credential-request contract](lib/guided-setup.ts) counts credential
questions as requests. It permits a credential request only through direct
negation or the positive allow-list: a listed operator-entry verb, a proven
non-negated terminal transfer destination in that request, and no affirmative
chat destination. This bounded classifier fails closed on unusual phrasing;
the source comment above `credentialRequests` contains the full rules.

While a run is going:

- **One at a time.** A run, `--provision-only`, `login`,
  `config-token --rotate` and `apps` share one lock, `run.lock` in
  `~/.config/cscb-test/`. A second one exits 2 and names the PID that holds
  the lock. A lock left by a command that died (its PID not running, or
  reused after a VM reboot) is removed with a
  `WARNING: removed the stale run lock …` line, and the new command goes on.
- **Stopping it.** On SIGINT, SIGTERM or SIGHUP the runner stops new work,
  attempts cleanup and reports `FAIL: runner: interrupted by <signal>`
  (exit 1). Check the [cleanup notes](../docker/README.md#one-run-at-a-time)
  when available. If retirement is uncertain, stop login use, keep unverified
  output private and verify removal on the owning host.
- **Codex retirement.** The runner seals the pair before Check 28 clears
  tmpfs. A timeout cannot prove the writer stopped. Certification and
  [diagnostic collection](../docker/README.md#outputs) share 15 seconds
  on a watchdog stop or 60 seconds otherwise.

  Uncertainty permanently fails certification and withholds pending logs.
  Release requires verified removal, a host login postcheck and clean scans
  before and after publication. Failed closure holds the lease until exit,
  and even a stopped container blocks reuse.

  The closing scan checks late output against credentials from every accepted
  generation in memory without rereading the login. Generic Slack masking
  and known-value scans skip strings shorter than four UTF-16 code units,
  even if retained. Published files may remain on failure.

  Cancellation prevents additional Slack or native work. Late results
  cannot reverse a failure or delay retirement. The runner still attempts
  to restage D as the run unwinds.
- **Memory.** The container is capped at 8 GiB with no swap and 2048
  processes, and the run keeps one Chrome with a page per account, idle on
  `about:blank` between flows. Every 30 s a `watchdog:` line in `run.log`
  gives the host's non-reclaimable memory, the container's memory, Chrome's
  (PSS) and the runner's (RSS). The host measure, shared with `/ci`, is
  `max(anon + shmem, active_anon + inactive_anon + unevictable)`; reclaimable
  page cache is excluded.

  Above 40 GiB on the host or 4 GiB for Chrome, the [watchdog](../docker/README.md#memory-bounds)
  stops the run and immediately attempts to close Chrome. Check cleanup as
  above and report `FAIL: memory watchdog: <what, its value and the limit>`.
  Retained `results.md` lists the peaks.
- **Leave the production install alone.** The HOST check fails on any change
  to the host's CSCB (its config, its tmux sessions, its agent-director rows,
  its port 3100), including one you make.
- **Prompts no check expects.** When a bot Claude runs a command no check
  asked for, the runner's prompt guard denies its permission prompt after
  15 s, so the persona isn't left blocked for the rest of the run: it clicks
  Deny in Slack, or, when that fails, denies the request through
  agent-director in the container. A prompt a check leaves open when it ends
  is denied too, except Check 27's, left open on purpose. Each denial is a
  note in the results row and a line under "Prompt guard" in `results.md`,
  never a failure. `docker/README.md` under "The prompt guard" has the
  details.

Retry transient Slack failures later. Provisioning preserves working tokens.
An unanswered app create stops the run (exit 2), and the next run looks for
the [unfinished app](#stray-and-unfinished-apps).

Full runs record ordinary provisioning, session, build or start failures
as FAIL rows and continue through HOST, reporting and the closing scan.
Direct refusals and runner exceptions can bypass those steps.

### Guided Setup prerequisites

Use [local Linux Docker](../docker/README.md#codex-admission-login-and-scratch-lifecycle)
with same-user procfs access and matching runner and `testuser` IDs.
Keep the selected login home outside build inputs and output. Separate
other mounts and password files from both login homes on every run.

The runner projects only the model and bounded key names and binds only
the leased file read-write at `/run/codex-login/auth.json`. Never mount or
copy a host home or config.

Every Codex credential needs at least 16 characters after trimming, including
those in saved sessions and backup or nested token maps. A shorter value
on refresh leaves the host login unchanged and blocks further use and
publication. After cleanup, only the Operator may recover the login with
`codex login --device-auth` in that host's terminal.

Use the committed combined runner/image tree on the authorized Docker host;
the current native acceptance host is `gmahoney-test2`, with its own login.
The normal Slack/browser and Claude prerequisites above still apply. App D
must be usable in both `d-home` and `coordination`, with no other session
consuming it.

Each path validates and moves D's file into the mount before preparation
and attempts to restore it on exit. After interruption here or at Check 25,
the next real run restores D before provisioning. A surviving login container
or an unverifiable survivor check blocks admission.

### Run the Guided Setup pair

After staging the release binary in step 5, run both paths in one invocation:

```sh
bun ci-live/run.ts --only GS-claude,GS-codex --agent-director-binary "$AD_BIN"
```

Each path installs the packed package in a fresh contained HOME and invokes
its installed `setup-slack-channel-bots` skill, once from Claude and once
from Codex. Codex must discover and invoke the postinstall
`~/.agents/skills/` symlink. Missing discovery fails with the Epic 5 design-risk
reason; never copy the skill into the prompt or substitute another root.

Before launch the driver checks the image verifier against the checkout
digest, the PATH selection and the private selector. Each Codex launch
verifies its actual executable. The selector verifies AD's lone `--version`
probe too, leaving the launch record available for the real invocation.

The wizard writes the new Codex Bot's configuration and
instructions. A separate terminal process runs the installed credentials
command. Neither chat receives tokens or performs sign-in.

Prepared Agent Folders have no login. One consumer at a time gets a
regular, singly linked 0600 `auth.json` in its 0700 home on verified tmpfs.
Symlinks fail even at cleanup.

Each Guided Setup path allows one launch per role per run. Codex helper
and guard calls reuse the role's current login without reseeding it.

The Claude wizard needs no Codex login. Verify Codex wizard retirement, collect
refreshed secrets, persist the login even after test failure and remove
private auth before Bot activation. A failed path or unsafe handoff blocks reuse.

The host must observe the Bot active at wizard return and before each
post, then finished after replies. The new Bot must reply in each of D's
two channels, in the input's thread, following the
wizard-written signature rule. The runner checks its own session/input
evidence and preserves the baseline configuration and instructions.

Both paths must pass in the same run. Missing, stale or misattributed
0.179.0 proof in the wizard response, finish projection or retained state
fails that path and `GS-complete`. Require PASS for `GS-complete`, Teardown,
HOST and the closing scan, with exit 0.

The instruction checks reject Recall and missing or changed
required template sections; single-Agent sentences are advisory review items under
[the pair contract](../docker/README.md#guided-setup-native-pair).

Then have the MI review both complete retained instructions files for Agent
neutrality, even when no advisory items are listed, and record SR-17.4
sign-off alongside this run's native evidence. `GS-complete` explicitly
requires instruction review. Automated PASS alone does not establish SR-17.4.

Native qualification requires the [native gate prerequisites](../tests/README.md#pinned-ad-release-and-uncertain-input-coverage)
and the pair and MI review above. No native PASS is recorded here.

For a path diagnostic, select `--only GS-claude` or `--only GS-codex` with
the same binary option. Even if that path passes, `GS-complete` fails because
the other path did not run, so exit 1 is expected. Use the
[step codes](../docker/README.md#guided-setup-native-pair) to interpret
any phase, turn/limit, wizard AD state and readiness flags reported.

A safety failure alone may replace those details and the state-file notice.
Even when state is withheld, check the failed row's notes and `run.log` for
the optional [`first-failure` detail](../docker/README.md#guided-setup-native-pair).

Allow 15 minutes per wizard and 180 seconds per Slack reply (two per path).
Provisioning, image builds and login add to the pair's 30–60-minute estimate.

## Optional: a second account (Checks 14, 16 and 20)

Without a second account, Checks 14, 16 and 20 report
`SKIPPED (no second account)`. To run them:

1. Invite a second account to `cscb-ci-test` (another non-SSO email, no
   2FA). It plays both the plan's first-time user (Check 14) and its second
   test user (Checks 16 and 20), on every run: its Slack history (posts in
   `a-home`, DMs with the "CSCB Test" apps from earlier runs) does not matter.
   It can have a password, or none (it then signs in by emailed code, below).

   For a code-only account, use another `+tag` address of the test human's
   Gmail (not `<TEST_EMAIL>` itself: Slack allows one account per email),
   and forward its mail to the test mailbox with a second Gmail filter (as
   in "The test mailbox" above, with **To** that address). Skip step 2 and
   leave the password keys out in step 3:

   ```sh
   ( umask 077; IFS= read -r -p 'Second account email: ' e2 \
     && jq --arg e2 "$e2" '.second_user = {email: $e2}' ~/.config/cscb-test/live.json > ~/.config/cscb-test/live.json.new \
     && mv ~/.config/cscb-test/live.json.new ~/.config/cscb-test/live.json )
   ```

2. Write its password to a file:

   ```sh
   ( umask 077; IFS= read -rs -p 'Second account password (not shown): ' v \
     && printf '%s\n' "$v" > ~/.config/cscb-test/second_password; echo )
   ```

3. Rewrite `live.json` with a `second_user` block:

   ```sh
   ( umask 077; IFS= read -r -p 'Test human email: ' e && IFS= read -r -p 'Second account email: ' e2 \
     && printf '{"workspace_domain": "cscb-ci-test", "test_email": "%s", "second_user": {"email": "%s", "password_env": "CSCB_LIVE_SECOND_PASSWORD", "password_file": "%s/.config/cscb-test/second_password"}}\n' \
       "$e" "$e2" "$HOME" > ~/.config/cscb-test/live.json )
   ```

   Use a dedicated `password_env` or an absolute mode-600 `password_file`
   path without `~` expansion. A nonempty variable wins even if the runner
   [refuses it](../docker/README.md#codex-admission-login-and-scratch-lifecycle).
   Omit both keys for email sign-in.

   Slack can answer that request with a reCAPTCHA ("I'm not a robot") in
   place of the email; it did for headless Chrome when this was written. The
   runner never answers a captcha: it exits 2 with `Slack showed a captcha
   ("I'm not a robot") instead of emailing a sign-in code`. Give the account
   a password then (steps 2 and 3). A password sign-in shows no captcha, and
   a new-device code for the account is still read from the test mailbox.

4. Sign it in once:

   ```sh
   bun ci-live/run.ts login --second
   ```

   It works like `login`, for the second account, and saves its session to
   `~/.config/cscb-test/playwright-state-second.json`. When Slack emails the
   account a code, `login` (and `login --second`) first waits up to 2 minutes
   for it in the test mailbox, sent to that account's own email, and types
   it; only then does it ask on the terminal. With the account's mail
   forwarded, it needs no terminal.

When Slack asks the second account for an emailed code during a run, the run
reads it from the test mailbox in the same way. With no forwarded mail, or no
code within 2 minutes, the run goes on and reports Checks 14, 16 and 20 as
`SKIPPED (second account needs a sign-in code the test mailbox (mailbox.json) did not give: check its mail is forwarded there, or run login --second)`.

The same account serves every run. Check 14's first-time user is new to that
run's server: each run starts the server in a fresh container with an empty
state directory. If that server's log or a persona's transcript already names
the account's user ID when Check 14 starts, it reports
`SKIPPED (not verified: this run's server has already seen the second account …)`.
Checks 16 and 20 judge the account's DM with A only by what arrives after the
check's first ask, so a DM left by an earlier run does not count.

## A new VM

`hgx` injects each stored secret into every VM created afterwards, as an
environment variable named after its key in upper case. Store the values once,
from the files of step 1 and the key of step 2. Run these where `hgx` is
installed and those files exist:

```sh
hgx secrets add --key cscb_live_workspace --value cscb-ci-test --type generic
hgx secrets add --key cscb_live_test_email --value "$(jq -r .test_email ~/.config/cscb-test/live.json)" --type generic
hgx secrets add --key cscb_live_test_password --value "$(< ~/.config/cscb-test/test_password)" --type generic
hgx secrets add --key cscb_live_slack_config_token --value "$(< ~/.config/cscb-test/slack_config_token)" --type generic
hgx secrets add --key cscb_live_slack_config_refresh_token --value "$(< ~/.config/cscb-test/slack_config_refresh_token)" --type generic
hgx secrets add --key cscb_live_second_password --value "$(< ~/.config/cscb-test/second_password)" --type generic   # a second account with a password only
hgx secrets add --key ci_anthropic_api_key --value "$CI_ANTHROPIC_API_KEY" --type generic
hgx secrets add --key ci_anthropic_base_url --value "$CI_ANTHROPIC_BASE_URL" --type generic   # gateway key only
hgx secrets add --key ci_anthropic_model --value "$CI_ANTHROPIC_MODEL" --type generic         # gateway key only
```

The values come from the files and the variable, so none is typed and the
shell history keeps only the `$(< …)` text. `hgx` takes a value only as an
argument, though, so each value is in `hgx`'s process arguments while it
runs.

| hgx key | Variable on a new VM | The runner |
|---|---|---|
| `cscb_live_workspace` | `CSCB_LIVE_WORKSPACE` | reads it (overrides `live.json`'s `workspace_domain`) |
| `cscb_live_test_email` | `CSCB_LIVE_TEST_EMAIL` | reads it (overrides `live.json`'s `test_email`) |
| `cscb_live_test_password` | `CSCB_LIVE_TEST_PASSWORD` | reads it (instead of the `test_password` file) |
| `cscb_live_slack_config_token` | `CSCB_LIVE_SLACK_CONFIG_TOKEN` | doesn't read it: copy it into `slack_config_token` (below) |
| `cscb_live_slack_config_refresh_token` | `CSCB_LIVE_SLACK_CONFIG_REFRESH_TOKEN` | doesn't read it: copy it into `slack_config_refresh_token` (below) |
| `cscb_live_second_password` | `CSCB_LIVE_SECOND_PASSWORD` | reads it when `live.json`'s `second_user` names it as `password_env` |
| `ci_anthropic_api_key`, `ci_anthropic_base_url`, `ci_anthropic_model` | `CI_ANTHROPIC_API_KEY`, `CI_ANTHROPIC_BASE_URL`, `CI_ANTHROPIC_MODEL` | reads them (step 2) |

On the new VM:

1. Check that the variables arrived (names only):
   `env | cut -d= -f1 | grep -E '^(CSCB_LIVE_|CI_ANTHROPIC_)'`.
2. Copy the two token variables into their files:

   ```sh
   ( umask 077; mkdir -p ~/.config/cscb-test && chmod 700 ~/.config/cscb-test && cd ~/.config/cscb-test || exit
     [ -n "${CSCB_LIVE_SLACK_CONFIG_TOKEN:-}" ] && printenv CSCB_LIVE_SLACK_CONFIG_TOKEN > slack_config_token
     [ -n "${CSCB_LIVE_SLACK_CONFIG_REFRESH_TOKEN:-}" ] && printenv CSCB_LIVE_SLACK_CONFIG_REFRESH_TOKEN > slack_config_refresh_token )
   ```

3. Copy `~/.config/cscb-test/apps.json` from the VM that has it to the same
   path (mode 600; it holds IDs, no secret). Without it, a real run creates
   no app and stops (exit 2): the four apps already exist in the workspace,
   and creating them again would make four more with the same names. Pass
   `--create-apps` only when the apps are really gone (see
   [Retiring the test apps](#retiring-the-test-apps)). A copy that doesn't
   parse, or isn't a JSON object, stops every command that reads it (exit
   2): copy it again.
4. Copy `~/.config/cscb-test/mailbox.json` the same way, mode 600 (it holds
   the mailbox's password). The Gmail filter forwards to that mailbox
   whichever VM reads it.
5. For a second account, write `live.json` with its `second_user` block
   (step 3 of the second account's steps). For a code-only account, write
   `live.json` with the test human's email first (as in
   [1. The files](#1-the-files)), then add the block with the `jq` command of the second
   account's step 1. A code-only account needs no `cscb_live_second_password`,
   and its address is never stored in `hgx`.
6. Go on with steps 3 to 6 above. Sign in on the new VM too (step 4, and
   `login --second` for a second account): the browser sessions stay on the
   VM that saved them.

Each rotation of the configuration token also replaces the refresh token, so
the `hgx` copies are stale after the first one. After writing a fresh pair,
replace both copies (`hgx secrets delete --key …`, then their `add` lines
above again).

## Stray and unfinished apps

A stray is an app named exactly "CSCB Test A" to "CSCB Test D" whose ID
`apps.json` doesn't record: left by a create whose answer was lost, or by an
older `apps.json`. See every app the test human has at
<https://api.slack.com/apps>:

```sh
bun ci-live/run.ts apps --list
```

It prints one line per app: its ID, its name, and `in apps.json (persona A)`,
`NOT in apps.json: a stray test app` or `not in apps.json`, with whether its
row shows the test workspace. It also names any unfinished create in
`apps.json` (below), and ends with the number of strays. To delete the
strays:

```sh
bun ci-live/run.ts apps --delete-strays
```

It deletes an app (with `apps.manifest.delete` and the configuration token)
only when all of these hold:

- its name is exactly "CSCB Test A", "CSCB Test B", "CSCB Test C" or "CSCB
  Test D";
- `apps.json`, read again just before the delete, doesn't record its ID;
- one cell of its row on the apps list, less the app's name, is exactly the
  test workspace's name;
- the configuration token exports it under that name, which proves it is the
  test workspace's.

It keeps every app `apps.json` records, every app of another name, and any
stray that fails a condition or whose delete Slack refuses, and prints each
kept stray with the reason. A stray whose export fails, gets no answer or
gives no manifest name is kept too: nothing proves it is the test
workspace's. It ends with
`apps: deleted <n> stray test app(s), kept <m>`, and exits 1 when it kept a
stray. Both commands take the run lock and read the page in headless Chrome
with the test human's session.

`apps --delete-strays` deletes nothing, and stops (exit 2) before it starts
Chrome, when `apps.json` is missing or records no app ID: every test app,
the ones another VM records included, would then look like a stray. Copy
`apps.json` from the VM that made the apps first. If `apps.json`, read again
before a delete, no longer records an app ID, it stops there (exit 2).

An unfinished create: before each app create, a run records the intent
(`pending_create`, with the time) in the persona's `apps.json` entry, and
replaces it with the app ID the moment Slack returns it. If a run stops
between the two, or the create got no answer, the next run looks on the
apps list for an app of that exact name that `apps.json` doesn't record and
that the configuration token exports under that name:

| Candidates | The run |
|---|---|
| One | Adopts it: records its ID in `apps.json` and checks it like any recorded app |
| None | Creates the app: the create made none |
| More than one | Stops (exit 2), naming their IDs. Run `apps --delete-strays`, then rerun: it creates the app anew |

An unrecorded app of that name whose export proves nothing (a Slack error
other than "no such app", no answer, no manifest name) may be the one the
create made. Such an app, or an apps list the run can't read, stops
provisioning: `apps.json` keeps the intent and nothing is created. Rerun.

## Retiring the test apps

Runs leave the four apps and the three provisioned channels in place for the
next run. Each run also creates one public channel for Checks 30–34,
`cscb-live-invited-<RUN_ID>`, which Check 34 archives, so archived run
channels build up in the test workspace. To retire the apps, delete each app
(its **Basic Information** page, **Delete App**) and archive the three
provisioned channels. Then remove `~/.config/cscb-test/apps.json`,
`~/.config/cscb-test/credentials/` and
`~/.config/cscb-test/credentials-staged/`. The next run creates everything
again when given `--create-apps` (`bun ci-live/run.ts --create-apps`).
