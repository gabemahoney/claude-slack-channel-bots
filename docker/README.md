# CSCB docker test images

The `/ci` integration-test image is split into two stages so the slow,
source-independent layers (apt deps, bun, nodejs, cozempic, agent-director)
cache as a separate image and don't get invalidated on every CSCB source edit.

## Images

- **`cscb-ci-base:v23`** (`docker/Dockerfile.test.base`) caches the slow
  layers once per host, including tmux, pinned Bun 1.4.4, Node.js, cozempic,
  agent-director and native Claude and Codex. Its only checkout inputs are
  `docker/ubuntu-apt-install.sh`, `docker/ad-client-check.sh`,
  `docker/install-real-agents.sh` and `docker/install-real-codex.sh`.
  Published CSCB tarballs are fixtures (see [What the base holds](#what-the-base-holds)).

- **The run's test image** (`docker/Dockerfile.test`, `FROM cscb-ci-base:v23`)
  adds `docker/entrypoint.sh`, `tests/`, `testplans/`, the `testuser` account
  and the `ENTRYPOINT`. Even on a cached base, the build refreshes
  `/opt/agent-director/check/ad-client-check.sh` from
  `docker/ad-client-check.sh` with mode `0755`.

  Each `/ci` run builds it once with owner label `cscb-ci-owner=<RUN_ID>-<PID>`,
  tags it only `cscb-ci-run:<RUN_ID>-<PID>-test` and removes it at the
  [end of the run](#the-runs-images-and-tags). A warm build should take
  under 10 s.

- **`cscb-ci-live:v2`** (`docker/Dockerfile.live`, `FROM cscb-ci-base:v23`)
  builds on every [/ci-live run](#ci-live-the-live-slack-acceptance-run).
  It adds pinned Claude Code with auto-update off and checks the
  [staged agent-director binary](#the-live-images-agent-director) against
  the base's independently pinned npm client. It also adds `testuser` with
  the host's UID and GID and the entrypoint, helpers and preflight in
  `docker/live/`.

  The build exposes native Codex `0.179.0` on the live launch PATH and
  verifies the selection as `testuser` without credentials. The runner
  mounts the package tarball at run time.

- **The candidate test image** (`docker/Dockerfile.test.candidate`,
  `FROM cscb-ci-base:v23`) — the explicit `/ci --ad-candidate-dist` overlay.
  Its base passes the same pinned-release/provenance gate before the candidate
  is installed; its verdict remains selective and cannot satisfy a release gate.

- **The heavy run's image** (`docker/Dockerfile.real-agent`,
  `FROM cscb-ci-base:v23`) includes `package.tgz`, tests,
  `docker/real-agent-job.sh` and `docker/real-agent-codex-job.sh`.
  `scripts/real-agent-matrix.ts` tags it `cscb-real-agent:<run-id>` and
  removes it after the sequential jobs. Credentials enter only at run time.

  Claude jobs select native Claude through agent-director and install
  runtime latest in the container when needed. Claude gate and non-AI jobs
  use `CI_ANTHROPIC_MODEL`. Claude AI uses `CI_ANTHROPIC_AI_MODEL` if set,
  defaulting to that model, with native fallback disabled and the classifier
  enabled.

  The separate local Codex job uses the host-selected model and single-file
  login lease described below. It never goes to the scheduler (see
  [the heavy invocation](../tests/README.md#heavy-inventory-and-invocation)).

- **The AD release gate's job image** (`scripts/ad-gate/template/Dockerfile`,
  `FROM ubuntu:22.04`) — pinned Bun 1.4.4 and a shipped CSCB release's tests and package against
  an agent-director release candidate, built by the job scheduler from each
  gate context. See [The AD release gate](#the-ad-release-gate).

`/ci` builds the base only when the tag that `docker/Dockerfile.test`'s `FROM`
line names is missing locally, through the base-build step
`scripts/ci-base-build.sh`; then it builds the run's own test image. The base
build is a one-time per-host cost per version tag. `/ci` builds no
`cscb-ci:latest`, and leaves one that already exists alone. `/ci-live` does
not build the base: it stops (exit 2) and asks for one `/ci` run when the base
is missing.

The images run agent-director `0.22.0` (identity in the base release pin block), pinned in
`docker/Dockerfile.test.base` by `AD_VERSION` and `AD_COMMIT`. The npm client
is independently pinned by `AD_CLIENT_VERSION` to `0.22.0`, matching CSCB's
exact package and lockfile dependency.

These pins are independent of the [host CLI checks](../docs/agent-director.md#checking-your-agent-director-install).
The Codex Bots check sets the serving minimum at `0.20.0` (release candidates
included), even on Claude-only hosts. CSCB retains the Phase 1 check at
`0.12.0` (also the client's CLI minimum) and the Agent Delivery check at `0.19.0`.

A separate off-PATH `0.17.0` fixture exercises
legacy displayed states, alongside the retained `0.10.0` migration fixtures.

To build the base directly from a local agent-director kit, set
`CSCB_AD_KIT_DIR` to its absolute UTF-8 path. The kit and the Codex login
home must be distinct directories. Neither may contain the other, even
through an alias.

```sh
CSCB_AD_KIT_DIR=/absolute/path/to/verified-ad-kit bash scripts/ci-base-build.sh
```

The kit holds `SHA256SUMS`, `agent-director-linux-amd64`,
`agent-director-admin-linux-amd64`, `install.sh` and the client tarball named
by `AD_CLIENT_VERSION`. All five must be regular files with exactly one
hard link each. The builder rejects symlinks.

The direct kit build ignores `CSCB_AD_SRC_DIR`. When the base is
missing, `/ci` still checks the release checkout, its tag and `install.sh`.

Keep all release identities and digests in the contiguous `AD_*` pin block
in `docker/Dockerfile.test.base` so helpers can read them. The script stages
only the four assets and the manifest. Both staging and the image check
the assets against the same pins.

The image also checks the installed version, commit and client content.
The checked installer uses `--binary` and `--admin-binary`, and Bun installs
the checked client tarball. Direct builds use the same named context with
`--build-arg AD_SOURCE=kit`.

Kit records carry `candidate_overlay: true` for the existing candidate
version/source checks, so this is SELECTIVE/non-gate evidence. Final release
gating uses the default GitHub/npm path with kit mode unset.

A malformed kit fails without falling back to a download. Credentials enter
only through the existing BuildKit secret, never the kit or a build argument.

The runtime binaries come from agent-director's GitHub release. The build
installs and runs them only inside the image. Its install script reaches the
base build through a named build context, and the build checks the
release inside the image (see
[How the base gets the release](#how-the-base-gets-the-release)). The
release binary given to `/ci-live` with `--agent-director-binary` is
downloaded into a scratch directory, never run on the host, and reaches only
the live image build, where it is checked (see
[The live image's agent-director](#the-live-images-agent-director)).

The base build fetches Bun, the native Codex release archive, agent-director
0.10.0's binary and both binaries for each of the current and legacy
displayed-state releases from GitHub. Native Claude releases come from their
distribution service. The pinned client, two 0.10.0 fixtures and the 0.18.0
downgrade fixture come from npm.

For a manual build, follow the [checked base procedure](#the-base-builds-github-token).
It supplies the private context, token secret and `--network=host` to
avoid intermittent Docker bridge fetch failures.

## Bounded Ubuntu apt builds

`docker/ubuntu-apt-install.sh` is the shared build helper, copied to
`/opt/cscb-ci/ubuntu-apt-install.sh`. Invoke it with Bash:

```sh
bash /opt/cscb-ci/ubuntu-apt-install.sh install [--no-install-recommends] PACKAGE...
bash /opt/cscb-ci/ubuntu-apt-install.sh nodesource-20
```

Each `install` attempt runs update (`apt-get --error-on=any update`),
configure (`dpkg --configure -a`), install (download-only), then install-local
(`--no-download`). Both install steps receive the same package arguments.
Each `nodesource-20` attempt first runs a separate configure phase and the
whole upstream NodeSource 20 setup pipeline, then runs that same
update/configure/download/local sequence for `nodejs`. Successful setup's
indexes remain available to the helper's mandatory strict update.

The helper accepts Ubuntu's `VERSION_CODENAME`, writes
`mirror+file:/etc/apt/mirrors/ubuntu.list` sources for the base, updates and
security suites, and replaces stock Ubuntu sources while preserving other
third-party source files.

The default mirror order is `http://mirrors.mit.edu/ubuntu`,
`http://mirrors.edge.kernel.org/ubuntu`, then `http://archive.ubuntu.com/ubuntu`.

Each attempt lists all mirrors with priorities 1 through N, lowest first.
APT falls through per file on errors or inactivity.

A failed or stalled phase, an explicit phase cap, an unextended network share
or a reserved-turn limit moves to the next attempt, rotating priority.
When multiple mirrors remain in a rotation, each network phase's soft share
is the remaining invocation budget divided by those mirrors. A single or
last mirror has no soft share. A progressing `update` or download-only
`install` phase can extend its share once when an apt acquisition forecast
fits within its hard time left. The hard edge is the
earliest of the invocation deadline, the reserved-turn work deadline below,
and any explicit phase cap; it never moves.

The helper reads apt's acquisition status on a private regular-file fd 3,
separate from stdout/stderr and the watched apt trees, with `LC_ALL=C` for
these two commands. It removes the status percentage's completed-item credit
to estimate byte progress, and uses the slower of the rate since the first
usable observation and the rolling-window rate. Both rates require positive
growth over at least a full stall window; cached initial percentages confer
no rate.
The remaining-time estimate rounds up to centiseconds, and equality with the
hard time left qualifies. Unknown/discovering work, absent or unsupported
records, acquisition resets and changing item counts discard the estimate
until a usable history exists again. No estimate means the ordinary share.
The whole NodeSource setup pipeline has unknown later work, so a nested apt
acquisition cannot extend its share. Local phases have no acquisition forecast.

An admitted extension emits exactly one line:

```text
CSCB-APT attempt=<n> phase=<update|install> result=share-extended source=apt-status eta=<s.cc> remaining=<s.cc>
```

`eta` is the forecast time left; `remaining` is time to the immutable hard
edge at admission. Both have two decimal places. The same apt process keeps
running, with the existing stall watchdog and hard timeout still enforced;
a later slowdown can still exhaust that allowance. Every switch retains
`CSCB-APT switch attempt=<n> mirror=<old> next=<new> reason=<reason>`.

The first rotation also reserves turns across the entire attempt, so successive
network phases, local work and termination cannot starve later mirrors when
the reserves fit. Let T be the configured total seconds, W the stall window,
N the configured mirror count, and G = 11 s (5 s TERM/KILL, 5 s exit verification,
1 s boundary-clock allowance). Compute once, rounding down to centiseconds:

```text
useful turn M = min(W, max(0.01 s, (T - (N - 1) * G) / N))
reserve per later mirror R = G + M
```

At an attempt's start, with r later untried mirrors, keep the reserve only
if the remaining budget is greater than r * R. That decision stays fixed for
all phases of that attempt. Network and local work stop by the invocation
deadline minus r * R; the existing cleanup then consumes at most G of that
allocation, leaving a useful turn for the next mirror. Unextended network
shares and explicit/local caps still apply. Baseline sampling and each new phase
recheck that work deadline; a phase with no time left starts no command and
ends the attempt as share-ended.

With T = 540 s and W = 30 s, M = 30 s and R = 41 s for two or three mirrors.
With two mirrors, mirror 1's work stops by elapsed 499 s; allowing G leaves
mirror 2 at least 30 s. With three, mirror 1 stops by 458 s; after cleanup,
mirror 2 can work through 499 s and clean up before mirror 3's final 30 s.
These reserve limits also bind share extensions; a progressing
325 s first attempt can still succeed without a whole-attempt equal-share cut.

For a 12 s total and two mirrors, M = 0.5 s and R = 11.5 s, so mirror 1's
work stops by 0.5 s, allowing cleanup before mirror 2. If the reserves cannot
fit, the existing total-budget rule takes precedence and may exhaust before
every mirror is tried. For example, a 1 s total cannot hold a two-mirror
reserve. The last untried mirror and deferred retries keep no reserve.

After the rotation, mirrors stopped only for their share or reserve are retried with
the remaining budget. Failed or stalled mirrors are not retried. The first
success ends the loop; budget expiry ends it without starting further work.

APT retries are zero, HTTP and HTTPS inactivity limits are 10 s, and
`Dpkg::Use-Pty` is zero. Update, download-only install and the setup pipeline
are watched about once a second.

A phase stalls when its rolling 30 s window shows less than 262144 bytes
(256 KiB) of progress and no new or changed completed file under
`/var/lib/apt/lists` or `/var/cache/apt/archives`. Progress sums positive
changes between consecutive samples of the regular-file byte total in both
trees, including `partial/`; decreases never subtract earlier progress.
Completed-file activity excludes `partial/` and includes same-size rewrites.
Equality meets the floor; unchanged cached files and an old burst do not
keep a silent phase alive, and a sub-floor partial-file trickle still stalls.

This measures apt-file growth, including decompressed indexes, rather than
wire throughput. Setup script/key downloads outside those trees are not
counted, and setup's internal local work shares its watched window.

Configure and install-local have separate 240 s limits and no progress test.
Every phase also respects the remaining invocation budget and any reserved-turn work deadline.

Each phase runs in its own process group under `timeout -k 5s` at its hard
edge. The watcher enforces an earlier soft share and explicitly sends TERM
when it cannot extend that share. On abort,
the helper supervises the group through TERM, KILL after at most 5 s, and up
to 5 s to verify exit before starting another mirror. Verification ends as
soon as no live group member remains.

The helper clears lists before the first attempt and before any attempt
following a failure, stall or explicit cap. Across an attempt boundary it
retains completed and partial indexes only after a `share-ended` result,
including a reserved-turn ending. Successful NodeSource setup also keeps its
indexes for that attempt's strict update. The stable `mirror+file:`
source URI keeps Ubuntu index identities unchanged when mirror priorities
rotate; third-party files retain their own source identities. Every attempt
still runs `apt-get --error-on=any update` before installation. Apt validates
retained data against release/index integrity checks and can refetch changed
files. A failed strict refresh starts no install and restores clean-list
behavior for the next mirror. Retention does not promise HTTP Range resume.

Completed and partial archives remain available across all attempts; apt's
own hooks or changed package versions/sources can still prevent their reuse.
Dockerfiles retain responsibility for final index cleanup.

| Override | Default | Meaning |
|---|---|---|
| `CSCB_APT_MIRRORS` | The three URLs above | Single line of HTTP(S) mirrors separated by spaces/tabs, in initial priority order |
| `CSCB_APT_STALL_SECONDS` | `30` | Rolling progress window in seconds for update, download and setup |
| `CSCB_APT_STALL_BYTES` | `262144` | Minimum sum of positive apt-file byte deltas over that window, unless a completed file changed |
| `CSCB_APT_TOTAL_SECONDS` | `540` | Total per invocation, shared across all phases and mirrors |
| `CSCB_APT_LOCAL_SECONDS` | `240` | Wall limit for each configure and install-local phase |
| `CSCB_APT_HTTP_SECONDS` | `10` | HTTP/HTTPS inactivity limit |
| `CSCB_APT_UPDATE_SECONDS` | Unset | Optional update wall cap |
| `CSCB_APT_INSTALL_SECONDS` | Unset | Optional download-only install wall cap |
| `CSCB_APT_SETUP_SECONDS` | Unset | Optional whole NodeSource setup pipeline wall cap, including its apt work |
| `CSCB_APT_ROOT` | `/` | Absolute source/config/list/archive root for isolated fixtures; does not chroot apt |

All eight numeric bounds, when supplied, must be canonical decimal integers
from `1` through `2147483647`, without leading zeros or a suffix (for example,
`30`, not `030`, `30s`, `0` or `1.5`). An explicitly empty optional cap is
invalid. Invalid bounds exit 2 before filesystem changes.

The monotonic clock samples a freshly forked subshell's start time from
`/proc/self/stat` field 22, converting ticks to centiseconds with
`getconf CLK_TCK`. It reads neither `/proc/uptime` nor inherited stdin.

Startup takes one sample and refuses immediately on failure, before changing
sources or running a phase. Later samples try at most four times, pausing
0.01, 0.04 and 0.1 s between failures (0.15 s total requested delay per sample).
A recovered sample emits no extra diagnostic and never resets a deadline.

The total budget starts at helper entry and never resets between
phases or mirrors. Budget expiry takes precedence over phase failure, cap
or stall and starts no further phase or mirror. Each invocation has a 540 s
ceiling plus at most 5 s termination grace and 5 s exit verification.

Retries consume those same deadlines; reserve another 1 s for samples at
their boundaries, including the post-KILL sample that starts verification
and a final budget check. The retry delays in those four boundary samples
total at most 0.6 s; the 1 s reserve rounds up that allowance. These are
requested-delay allowances, not bounds on OS scheduling or filesystem I/O.

Every current kit calls the helper at most twice. Successful builds since
2026-12-14T20:20Z took at most 572 s in total, apt included; using that whole
build as a conservative allowance for other work gives
`2 × (540 + 5 + 5 + 1) + 572 = 1674 s`, **126 s below the 1800 s build cap**.

Overrides change this allocation. The scheduler's per-job image cleanup
usually removes the apt layer, so this budget assumes no cache reuse.

Good-mirror measurement job `j20261214185902-31ee67` recorded updates at most
6.4 s, base installs at most 19 s, NodeSource setup at most 19.3 s and nodejs
download at most 40.2 s. These are sizing context, not network phase caps;
local work has its own limit and network soft shares use the remaining
invocation budget. The helper retains the job-scheduler README's “Bounded apt in job
builds” mirror and recovery mechanism.

The ordinary base build reads the helper from the repository context.
Sched-lanes stages the archived helper into lane/heavy and Collab1 base
contexts only when that archived Dockerfile has its canonical COPY; a missing
or linked requested helper fails preparation. Historical commits without that
COPY keep their original recipe.

The AD gate stages the current kit's helper at the context root and includes
it in stale-context and kit-provenance checks; all generated Dockerfiles
remain compatible with the classic builder. The TLA job image still uses its
existing apt recipe (follow-up b.4ix).

`CSCB-APT` diagnostics name `attempt`, its priority-1 `mirror`, and `phase`
(`setup`, `update`, `configure`, `install`, `install-local`); each attempt's
first phase line adds `order=` (configure in NodeSource mode, update otherwise)
and, when a reserve fits, `reserve=` with the total reserved seconds to two
decimal places. An absent `reserve` means no reserve is kept for that attempt.
The mirror field is the attempt's first choice, not proof of which host served
a file.

Phase starts, failures, stalls, share endings and extensions, mirror switches
and success go to stdout; terminal exhaustion and invalid results go to stderr:

```text
CSCB-APT attempt=N phase=P result=failed exit=RC
CSCB-APT attempt=N phase=P result=stalled bytes_window=B seconds=S
CSCB-APT attempt=N phase=P result=share-ended share=S.ss elapsed=E.ee
CSCB-APT switch attempt=N mirror=M next=M2 reason=REASON
CSCB-APT attempt=N mirror=M result=success
CSCB-APT result=exhausted attempts=N
CSCB-APT result=exhausted reason=budget elapsed=E
CSCB-APT clock-read-failed step=STEP status=RC attempts=N
CSCB-APT result=invalid reason=CAUSE
```

Each supervising wait withholds its own diagnostics individually. Phase
stdout/stderr and the `CSCB-APT` lines remain visible on their usual streams.

Success exits 0; exhaustion or budget expiry exits 1. A stall emits no
duplicate failed record; budget expiry emits no `attempts=` terminal record.
`elapsed` is integer seconds at expiry observation, before group cleanup.
On a share ending, `share` and `elapsed` are seconds with two decimal places;
elapsed is measured before cleanup. Every mirror switch names the previous
attempt and its reason (`failed`, `stalled` or `share`), including second-pass
switches. A share ending emits no duplicate failed record. `attempts=N`
counts all attempts, including retries of share-ended mirrors.
The `share` field is the effective network or reserve allowance. A reserved
phase that cannot start logs `share=0.00 elapsed=0.00`; its mirror is eligible
for a deferred retry, and the following switch uses `reason=share`.

Only the original helper process runs EXIT cleanup. Excluding forked tick and
phase children, which can receive TERM before exec, prevents child-side stale
waits and cleanup of the parent's phase group or status storage.

A finished result keeps its exit status through EXIT cleanup, which needs no
clock once its phase has stopped. Terminal cleanup discards outstanding shell
job notifications while retaining the phase's process-group identity for real
group-exit verification.

An unfinished phase's cleanup retries its
clock too; if that still fails, it sends group KILL without another wait or
terminal result. Its fixed step diagnostic remains on stderr, the original
exit status is kept, and no next mirror starts. GNU timeout's original
deadline and `-k 5s` escalation remain an independent termination backstop
while that supervisor is alive; this clockless fallback does not verify exit.

Invalid arguments/configuration or local setup exits 2. Supervisor refusal
causes are `clock-read-failed` (a failed or invalid clock stat read or
`getconf CLK_TCK` result), `progress-read-failed` (byte sampling),
`phase-stop-failed` (group-exit verification) and `phase-wait-failed` (a raw
127 from a phase wait or an unaccountable completion).

These refusals exit 2
without starting another phase or mirror; resolve the cause before retrying.
A live group surviving verification refuses the next mirror.

A raw phase-wait
127 is never reported as a failed mirror or masked as a timeout; it can mean
either a command exited 127 or its status was unavailable.

Clock refusal adds the `clock-read-failed step=...` stderr line before the
unchanged invalid result. `status` is the child's step code (11 through 16
for `stat-read` through `clock-output`), the observed command/substitution
status, or 1 for invalid clock-rate values. `attempts` is the number of
samples tried (one at startup, at most four later).

The closed step names are `getconf-clk-tck`, `clk-tck-format`,
`clk-tck-overflow`, `stat-read`, `stat-delimiter`, `stat-fields`, `stat-ticks`,
`stat-overflow`, `clock-output`, `command-substitution` and `retry-sleep`.

The stat steps distinguish the read, comm delimiter, array parse, tick
validation and conversion-overflow guard; `clock-output` is the numeric
output step. An unrecognized substitution status is `command-substitution`,
without attributing it to a particular child step.

`retry-sleep` names a
failed pause and reports the number of samples already attempted. Cleanup
can add its own step diagnostic, but never a second terminal result.

See [the opt-in live fixture](../tests/README.md#live-apt-fail-over-probe)
for runtime evidence and its limits.

## What the base holds

Every path is readable by every user, `testuser` included, except the global client under `/root`, which is root-only.

| Path | What it is |
|---|---|
| `/opt/agent-director/bin/agent-director` | The current release's binary (agent-director `0.22.0`, commit `AD_COMMIT`), the image's default agent-director. Its directory holds nothing else and is first on the default `PATH` (`/opt/agent-director/bin:/usr/local/sbin:/usr/local/bin:…`). An fmk script (test-0, and every script whose name carries `-fmk-`) drops this directory from its `PATH` and installs its selected runtime into its own HOME; bun stays available. `/usr/local/bin` holds no agent-director. In the live image the runner's staged binary takes this path (see [The live image's agent-director](#the-live-images-agent-director)), and `docker/live/`'s scripts put this directory first on their `PATH` |
| `/opt/agent-director/admin/agent-director-admin` | The release's operator tool (`delete`, `kill-finished`), from the same install. It and its directory are mode 0755, so a scenario harness running as `testuser` can run it by this path; `install.sh --binary` takes it as `--admin-binary`, as the fmk harness's install does (`install_ad_release` in `tests/integration/lib/scenario.sh`). Never on `PATH`: the build fails if `command -v agent-director-admin` finds one |
| `/opt/agent-director/install/install.sh` | The runtime release's install script (mode 0755), from agent-director's source tree at `v0.22.0`, checked against `AD_INSTALL_SH_SHA256`. Off `PATH`; its directory holds nothing else |
| `/opt/agent-director/client/agent-director-0.22.0.tgz` | The independently pinned TypeScript client tarball (`AD_CLIENT_VERSION`), from npm, checked against `AD_CLIENT_TGZ_SHA256` |
| `/opt/agent-director/client/release.json` | Runtime provenance: `version`, `commit`, `binary_sha256`, `admin_sha256`, `installer_sha256`; independent client provenance: `client_version`, `client_tarball` (the path above), `client_tarball_sha256` |
| `/opt/agent-director/check/ad-client-check.sh` | The client-under-test check (`docker/ad-client-check.sh`, mode 0755; `ci-live/lib/ad-client-check.ts` exports the path as `AD_CLIENT_CHECK`). Off `PATH`, outside the binary's directory. See [The client under test](#the-client-under-test) |
| `/root/.bun/install/global/node_modules/agent-director` | The global agent-director client: installed with `bun add -g --ignore-scripts agent-director@0.22.0` from npm at `AD_CLIENT_VERSION` (it has no dependencies), then checked against the current runtime with `ad-client-check.sh --client`. Root-only (`/root` is 0700): this base build and `docker/Dockerfile.live` read it, both as root; `testuser` cannot |
| `/opt/agent-director-0.17.0/` | Separate legacy displayed-state fixture: `bin/agent-director`, `admin/agent-director-admin`, `install/install.sh` and `release.json`. All off `PATH`. Its record holds `version`, `commit`, `binary_sha256`, `admin_sha256` and `installer_sha256`; no separate npm client. Test 43 installs it only into a fresh scenario HOME/store/socket |
| `/opt/agent-director-0.10.0/bin/agent-director` | agent-director 0.10.0's binary, off `PATH` |
| `/opt/agent-director-0.10.0/agent-director-0.10.0.tgz` | The published agent-director 0.10.0 client, from npm |
| `/opt/claude-slack-channel-bots-0.10.0/claude-slack-channel-bots-0.10.0.tgz` | The published pre-persona claude-slack-channel-bots 0.10.0 package, from npm |
| `/opt/claude-code/2.1.280/claude`, `/opt/claude-code/2.1.296/claude` | Native Linux x64 Claude programs, off PATH; manifests supply SHA-256 checks, and each `--version` must match. `DISABLE_AUTOUPDATER=1` is set in the base |
| `/opt/codex/0.179.0/` | In the complete Linux x86_64 release, the stable `codex` link points to `bin/codex` beside `bin/codex-code-mode-host` and `bin/codex-exec-server`. Keep `codex-package.json`, `codex-path/rg` and all of `codex-resources/`, including `bwrap` and voice resources. Code Mode needs the host for MCP tools such as `reply` in [Test 78](../tests/README.md#serving-codex-bot-test-78). |
| `/opt/cscb-ci/install-real-agents.sh`, `/opt/cscb-ci/install-real-codex.sh` | Marked-image-only native installers; the Claude installer also supports the heavy job's resolved latest |
| `/opt/claude-slack-channel-bots-0.18.0/claude-slack-channel-bots-0.18.0.tgz` and `release.json` | Published downgrade fixture, separate from the retained 0.10.0 fixture. Publication: `2026-10-21T08:49:18.397Z`; SHA-256: `16d102793cc62395b771c431078b4124267b3d11cb8b56e84c48e8910d096b62`. Build checks the hash/version; record includes registry provenance |
| `/opt/cscb-ci/ubuntu-apt-install.sh` | Shared bounded Ubuntu apt build helper (`docker/ubuntu-apt-install.sh`); see [bounds and interface](#bounded-ubuntu-apt-builds) |
| `/etc/cscb-ci-image` | The image marker (see [Image marker](#image-marker)) |

**Native Codex install and proof.** CI and real-agent tests require exactly
Codex CLI `0.179.0`. Keep the boxes on the tested version.

In the marked Linux x86_64 base, [docker/install-real-codex.sh](install-real-codex.sh)
runs with `--install`. It fetches `codex-package-x86_64-unknown-linux-musl.tar.gz`
from OpenAI's GitHub release `rust-v0.179.0` and checks the published
asset SHA-256 against the script's `archive_sha256` **before extraction**.
It runs no downloaded code.

The installer verifies the extracted package. Test, candidate, heavy and
live builds copy the checkout's verifier over the cached one and check the
inherited install again. For the stable entry point the read-only check is

```sh
/bin/bash /opt/cscb-ci/install-real-codex.sh --verify /opt/codex/0.179.0/codex
```

Pass the actual absolute selection. The verifier checks the stable link,
the selected executable's file identity and resolved path, `release.json`
and the manifest's version, target and entry point.

Its independent
`package_sha256`, derived from the verified archive, covers paths, types,
permissions and file contents throughout the package. A copy elsewhere,
a missing or altered companion, a stale tree or a substituted CLI fails
even if the banner looks right.

Require exit 0 and this single compact line with its final newline. In the
gate and heavy records below, `<release>` means this JSON object.

```json
{"version":"0.179.0","target":"x86_64-unknown-linux-musl","archiveSha256":"415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf","executable":"/opt/codex/0.179.0/bin/codex"}
```

The base also installs `sqlite3` (the harness's store reads and edits) and `file`
(the install script's pre-flight) with apt. Native agent directories stay off
PATH. Ordinary scenarios retain their stub
`claude`; real scenarios select `[launch].claude_path` explicitly and check
the native version again. No login or API credential is baked into an image.

The 0.10.0 legs are unchanged:
the 0.10.0 tarballs are fetched by exact version with
`npm pack --ignore-scripts`, and nothing in the base installs them. The
release's install leaves no store behind: `install.sh` runs with a throwaway
`HOME`, which the build removes, so the image has no `~/.config/agent-director`.

## The client under test

Every package under test in the images resolves agent-director's released
client, from npm at the package's exact pin, and a check proves it. The
check is `docker/ad-client-check.sh`, at
`/opt/agent-director/check/ad-client-check.sh` in the image, off `PATH`. It
only reads: it replaces no file. It runs an agent-director binary, so it
refuses to run (exit 3) without the [image marker](#image-marker); it never
runs on the host.

It has two uses:

- **`--package <dir>`**: `<dir>` is an installed package. The check finds the
  agent-director client the package resolves (bun's resolver, as the package's
  own imports resolve it) and checks it as the install left it.
- **`--client <dir>`**: `<dir>` is an agent-director client. It is checked
  as it is.

The check, in order, stopping at the first failure (`release.json` is the
release record in [What the base holds](#what-the-base-holds)):

1. **tarball**: the npm client tarball has `release.json`'s pinned SHA-256;
2. **version**: the client's package version is `release.json`'s
   `client_version`; both it and the runtime `version` must be exact
   `X.Y.Z` or strict `X.Y.Z-rc.N` releases. Only a record with boolean
   `candidate_overlay: true` may carry another prerelease or build suffix and
   skips the `--package` pin; a string `"true"` is no overlay. With
   `--package`, the package's `agent-director` dependency is exactly that
   version. Its three runtime-floor exports from `src/ad-version-gate.ts` are read
   in ordinary and candidate modes: `PHASE1_FLOOR_VERSION` (0.12.0),
   `AGENT_DELIVERY_FLOOR_VERSION` (0.19.0) and `CODEX_BOTS_FLOOR_VERSION` (0.20.0);
   a missing or malformed export fails;
3. **content**: the client's files equal a fresh unpack of that tarball,
   except entries with the exact basename `.bun-tag` (Bun install metadata),
   excluded recursively. Changed, missing or extra substantive files,
   including other hidden files, still fail; symlinks are not dereferenced;
4. **exports**: the client exports `ErrTmuxKillFailed`, `ErrTmuxUnresponsive`
   and `ErrTmuxSessionConflict`, plus `ErrExperimentalAgentDisabled`,
   `ErrAgentCapabilityUnsupported`, `ErrModelMissing`, `ErrHostCredentialMissing`,
   `ErrSubmissionUnconfirmed` and `ErrTooManyIds`, each an `AgentDirectorError` subclass;
5. **binary**: the first agent-director on `PATH` matches `release.json`'s
   runtime `version`, `commit` and `binary_sha256`, independently of the
   client's version;
6. **floor**: that version is at or above the client's
   `dist/version-floor.json` minimum and, with `--package`, CSCB's
   three floors in that order. Candidate mode skips neither the native
   minimum nor these runtime floors; `--client` reads no package source;
7. **client-create**: `Client.create()`, imported from the client's entry
   point, reports a `binaryVersion` equal to that version.

On success it prints one line on stdout:
`ad-client check passed: <dir> is agent-director <client-version> from npm (tarball sha256 <sha>); agent-director <runtime-version> (<commit>) at <binary> (binary sha256 <sha>); client floor <floor>`.
A failed check prints one line on stderr,
`ERROR: ad-client check <step>: <what differs>`, and exits 1; a usage error
exits 2.

Its callers include:

| Where | What it checks | On failure |
|---|---|---|
| The base build (`docker/Dockerfile.test.base`) | `--client` on the global client, right after `bun add -g` at `AD_CLIENT_VERSION` from npm | The build stops |
| `/ci`'s test-1 (`tests/integration/test-1-install-startup.sh`) | `--package /test-repo/node_modules/claude-slack-channel-bots`, right after the install. Tests 2 onward use this install | One `FAIL:` line carrying the check's `ERROR:` line |
| `/ci`'s test-13 (`tests/integration/test-13-fmk-switch-over.sh`), step 7 | `--package` on the newly installed staged build, after its separate package-content comparison (excluding `node_modules` and `.bun-tag`) | The switch-over scenario fails |
| `/ci-live`'s install check (`ci-live/checks/setup-checks.ts`, Part 1.4) | `--package "$PKG"` after the install and the package layout check, before the state check and the checksums Check S2 compares against. The success line is recorded as a finding | A blocking FAIL, reason `the client check on the installed package failed: <ERROR line>` |
| The live image build (`docker/Dockerfile.live`) | `--client` on the base's global client, against the binary the runner staged | The build stops (see [The live image's agent-director](#the-live-images-agent-director)) |

## How the base gets the release

The base reads the release's install script only through the named build
context `agent-director-install`, never from the repo context. A fallback
stage of the same name in `docker/Dockerfile.test.base` makes a build without
it stop with an `ERROR:` line naming the missing context.

- **The install script.** `/ci` extracts `install.sh`, read-only, from the
  agent-director source checkout the operator names in `CSCB_AD_SRC_DIR`, at
  the release tag
  (`git -C "$CSCB_AD_SRC_DIR" show v<AD_VERSION>:skills/install-agent-director/install.sh`),
  into a fresh temp directory outside the repo, passes that directory as the
  context, and removes it after the build. It fetches nothing into the
  checkout. The script's SHA-256 must equal the pinned `AD_INSTALL_SH_SHA256`.
- **The binaries.** The build runs that script with
  `--from-release v<AD_VERSION> --sha256 <AD_SHA256> --admin-sha256 <AD_ADMIN_SHA256> --no-hooks --no-symlink`,
  with a throwaway `HOME` and, for that one command, a stand-in `claude` on
  `PATH` (the script's pre-flight only prints `claude --version`, and the
  native agents are not on PATH). The script downloads `agent-director-linux-amd64`
  and `agent-director-admin-linux-amd64` from agent-director's GitHub release
  (no token) and checks them against the two pins. The build copies the
  binary to `/opt/agent-director/bin` and the admin binary to
  `/opt/agent-director/admin`, then checks again: both SHA-256 pins, the
  binary's `version` reporting `AD_VERSION` and `AD_COMMIT`, the binary first
  and only agent-director on `PATH`, and no `agent-director-admin` on `PATH`.
- **The client.** The independently pinned client tarball comes from npm
  and must match `AD_CLIENT_TGZ_SHA256`; the global client is
  `bun add -g --ignore-scripts agent-director@<AD_CLIENT_VERSION>`, checked with
  `ad-client-check.sh --client`.
- **The legacy displayed-state fixture.** The build fetches both `0.17.0`
  binaries from its GitHub release, checks `AD_LEGACY_SHA256` and
  `AD_LEGACY_ADMIN_SHA256`, and verifies both report `AD_LEGACY_VERSION` and
  `AD_LEGACY_COMMIT`. It downloads `install.sh` from that fixture's own
  `v0.17.0` source tag into `/opt/agent-director-0.17.0/install/install.sh`
  and checks that file against `AD_LEGACY_INSTALL_SH_SHA256`. It never copies
  the current runtime's installer; its release record and hashes are independent.

`CSCB_AD_SRC_DIR` is not read when the base already exists. `/ci` stops as
not runnable when it must build the base and `docker/Dockerfile.test.base`
sets no `ARG AD_VERSION`, the variable is unset, the checkout has no tag
`v<AD_VERSION>`, the script cannot be extracted at
that tag, or the base-build token, when one is found, is shorter than 8
characters. The checkout's HEAD never selects the runtime; the Dockerfile's
release pin does. Nothing from the checkout is copied into the repo.

Each fmk release install verifies the image binary's version, commit and
SHA-256, checks the admin and installer hashes, and verifies the installed
binary and admin again. `check_ad_runtime` prints passing observations and
retains them in `SCENARIO_ROOT/ad-runtime.jsonl`; a missing or malformed input
fails setup, and an identity mismatch is a rejection. The release record's
`version` must be an exact `X.Y.Z` or strict `X.Y.Z-rc.N` release, the same
form `ad-client-check.sh` accepts at build time; only a record with boolean
`candidate_overlay: true` may carry another prerelease or build suffix. Tests 42 and 43 also
verify that the default image runtime remains current; see
[version-specific displayed-state coverage](../tests/README.md#version-specific-displayed-state-coverage-biy3).

## The base build's GitHub token

Only the agent-director 0.10.0 binary download (`AD_PREV_VERSION`, tag
`v0.10.0`) needs GitHub API authentication. With `CSCB_AD_SRC_DIR` set,
run the [shared base builder](../scripts/ci-base-build.sh) from the repo
root to supply the BuildKit secret `gh_token`.

```sh
bash scripts/ci-base-build.sh
```

The builder checks the input roots and requires one canonical numeric
`ARG AD_VERSION=x.y.z` in the single-link base recipe. Even indented or
case-varied duplicates make the pin unavailable. A missing tag or allocation
failure stops extraction of `install.sh` into the private build context.

- **One command's environment.** The builder reads the operator's gh CLI
  token (`~/.config/gh-personal` first) and sets `GH_TOKEN` only for
  `docker build`. Never export it, echo it or pass it with `--build-arg`.
- **In no image.** The secret is mounted (at `/run/secrets/gh_token`) only
  while the step that downloads the binary runs, and reaches `curl` only on its
  standard input. It is in no layer, no image history and no build log. A
  build-arg's value, by contrast, is recorded in the history of the image and
  of every image built on it, and the build log prints it.
- **BuildKit only.** It is docker's default builder since 23.0 (check with
  `docker buildx version`); the legacy builder refuses the secret mount and
  the named build contexts.
- **A missing token** fails the step with
  `ERROR: the gh_token build secret is required`. `--progress=quiet` hides
  that error. For diagnosis, use the [checked base build](#the-base-builds-github-token)
  in a disposable checkout with only Docker's progress mode changed to
  `--progress=plain`.
- **Check for build secrets by count only.** The inspection wrapper does
  not support `docker history`, so agents must skip this operator-only check.
  For `cscb-ci-base:v23`, require a successful read of the full history and
  zero matches for `GH_TOKEN=` without displaying or logging the history.
- **Earlier tags are retired.** Nothing names `v4` or an earlier tag. Tags
  before `v4` took the token as a build-arg, so their image history held its
  value, as did every image built on them; they are removed from the hosts
  that had them. Never push, `docker save` or share an image built from a
  build-arg token.

## Image marker

Only the `cscb-ci` images carry `/etc/cscb-ci-image`, written by the base
build (so the run's test image and `cscb-ci-live` have it too), and the AD
release gate's job image, which writes its own (see
[The job image](#the-job-image)).
`tests/runner.sh` checks for it first and, when it is absent, prints one line
on stderr and exits 2,
so the runner never runs outside a `cscb-ci` image. `ad-client-check.sh`
checks for it the same way and exits 3. Every integration script, the fmk
driver and stub-session fixtures, `fixtures/phase1-client-check.ts`, and every
harness step that installs or swaps an agent-director binary or shim or reads
or edits a store with `sqlite3` refuse without it too (see `tests/README.md`,
Image marker).

## Credential env vars passed to the container

Credential validation (stage 8) requires the selected Claude API key only
when the run's scripts, including prerequisites, contain a `-fmk-real-`
script outside the Codex filename classification. Full runs therefore
still require it; test-1 plus either or both Codex gates and no-model selections admit with
no key. Supplied API keys still reject empty, malformed or short values;
in keyless selections both supplied families are checked. A nonempty
`GH_TOKEN` shorter than eight characters also refuses any selection.
With no selected API key, the Docker child and shard arguments omit every
Claude variable, including model/base-URL inputs.

`/ci` reads `CI_ANTHROPIC_API_KEY`, `CI_ANTHROPIC_BASE_URL` and
`CI_ANTHROPIC_MODEL` directly on the host and forwards only defined variables through bare
`--env VAR` names. Only the disposable container's `docker/entrypoint.sh`
translates them to native `ANTHROPIC_*` for the tools inside it. Never remap
or export native credential variables on the host. The verdict reader needs
the same CI environment to redact its report.

Any explicit CI input selects the whole CI family, including empty inputs;
missing CI values never borrow personal credentials or routing. The Docker
child omits the unused native family. Source compatibility for callers with
only native inputs remains, but this project's host route uses CI names.
Every full `/ci` run uses the key for real model calls in the ten
`-fmk-real-` Claude scripts; ordinary scripts keep the stub. Claude uses no OAuth or
subscription fallback. The Codex gate uses only its separately admitted existing
login file and selected model (see [Codex admission](#codex-admission-login-and-scratch-lifecycle)). A raw `sk-ant-api…` key needs only `CI_ANTHROPIC_API_KEY` — Claude Code
defaults to `api.anthropic.com` when `CI_ANTHROPIC_BASE_URL` is absent. An API gateway key
additionally requires `CI_ANTHROPIC_BASE_URL`;
provide `CI_ANTHROPIC_MODEL` to select its test model. The bot Claudes hit the gateway rather than
`api.anthropic.com`; if only the key were forwarded, the gateway key would 401
against Anthropic's direct endpoint.

`/ci-live` never reads the host's `ANTHROPIC_*`: its container gets them from
`CI_ANTHROPIC_*` (see [Secrets](#secrets) below).

## Pinned agent-director release check

Every `/ci` admission validates the tree's literal runtime and client pins,
even with a cached base, for full, selective, injected and candidate runs. It verifies
the GitHub release by tag `v<AD_VERSION>` and npm's
`agent-director/<AD_CLIENT_VERSION>` version metadata. The GitHub release must
be non-draft and have the exact tag; its `prerelease` flag may be either `true`
or `false`. The committed final release must be verified against its public tag and asset metadata.
The npm dist-tag does not matter, and a newer
AD release does not invalidate a published pin. The check
peels the release tag to `AD_COMMIT`, compares the binary/admin asset digests,
hashes the installer at that commit, and verifies the npm tarball's registry
and lockfile integrity and pinned SHA-256.

The seven Docker ARGs, exact
`package.json` dependency and `bun.lock` must agree. No warning, offline
path or override can turn unresolved failure into PASS.

Each check starts anonymous. Only an anonymous GitHub HTTP 403/429 triggers
the sign-in fallback: one credential lookup, then one retry of that request
with a usable credential. Later GitHub requests stay signed in.

Other anonymous failures do not trigger lookup; signed-in failures get no further
retry and never revert to anonymous. npm requests always remain anonymous.

Successful anonymous checks need no new setup. At the anonymous limit, use
the same GitHub `gh` sign-in as the base build: the check tries
`~/.config/gh-personal` first, then plain `gh` only if the first lookup fails
or returns nothing. Both run from the checkout being tested or released.
From that checkout, check status without displaying a credential:

```sh
GH_CONFIG_DIR="$HOME/.config/gh-personal" gh auth status --hostname github.com
gh auth status --hostname github.com
```

To sign in or sign in again, run `GH_CONFIG_DIR="$HOME/.config/gh-personal" gh auth login --hostname github.com`
for the preferred configuration, or `gh auth login --hostname github.com`
for the default fallback, then repeat its status check. Complete sign-in in
your own terminal; do not display, copy or paste a token into chat.

Each successful check requests the pinned release by tag, npm version metadata, tag ref,
each annotated-tag level, installer and npm tarball. Fallback adds at most
one repeated GitHub request and one provider invocation (which may try both
`gh` configurations); anonymous success makes only the original requests.

Requests and lookup share the original overall deadline; each lookup
process gets only the remaining time, no second lookup process starts after
expiry, and late results are ignored. Every request sends
`Cache-Control: no-cache`; no answer, confirmation or credential is reused
across runs, including between `/ci` and release preparation.

The check holds its looked-up credential only in memory and sends it only
in GitHub request headers to `https://api.github.com` and
`https://raw.githubusercontent.com`. It does not print or store that value,
or forward it into child environments, Docker arguments/secrets, run
records, logs, workers or containers. The base build's separate `gh_token`
BuildKit path, inherited host environment and `gh` credential store are
unchanged.

A present base must also match every identity field in
`/opt/agent-director/client/release.json`. The runner reads it in an isolated,
network-disabled container by the safely inspected immutable image ID. A base
that appears during admission or has just been built is checked before the
test image builds. A mismatched existing base FAILs; it is not silently rebuilt.

`/publish prepare` runs the fresh lookup and requires the pinned
`cscb-ci-base:vN` image and its matching provenance **before Phase 1 preflight**
(including install and the unit suite) and before any version change, pack,
commit, tag or manifest. Run prepare from an **unsandboxed shell with Docker
daemon access**: a sandboxed worker cannot reach Docker, and no sandbox
exception is provided. An absent base fails prepare with "base image absent;
build it"; `/ci` may instead build an absent base through its normal build path.
`SR-2.8 (pinned agent-director release)`, exit **16**, is fatal even after a passing
`/ci`. It does not change the host compatibility floor or install AD on the host.

| Failure code | Meaning | Operator recovery |
|---|---|---|
| `PINS_UNREADABLE`, `PINS_INVALID` | Missing, unreadable or malformed pin sources. | Restore the Dockerfile, package and lockfile; use exact released versions and complete digests. |
| `PACKAGE_PIN_MISMATCH`, `LOCK_PIN_MISMATCH` | Docker, package or lockfile client identity disagrees. | Update and commit the exact client dependency, lock entry/integrity and Docker client pins together. |
| `RUNTIME_NOT_PUBLISHED` | GitHub release-by-tag returned 404: the pinned tag has no published release, or only a draft. | Publish the pinned AD release, then retry; a pre-release is sufficient. |
| `CLIENT_NOT_PUBLISHED` | npm returned 404 for the pinned client version. | Publish that client version under any dist-tag, then retry. |
| `COMMIT_MISMATCH` | The peeled release tag differs from `AD_COMMIT`. | Verify the release tag's commit and update the complete pin set before rebuilding. |
| `RELEASE_DIGEST_MISMATCH`, `INSTALLER_DIGEST_MISMATCH` | Release asset metadata or installer bytes disagree with a runtime pin. | Verify provenance and update the affected pins together; rebuild the base. |
| `CLIENT_INTEGRITY_MISMATCH`, `CLIENT_DIGEST_MISMATCH` | npm tarball bytes disagree with registry/lock integrity or the client SHA-256 pin. | Verify the published client and update the exact package, lock and Docker pins; rebuild. |
| `GITHUB_CREDENTIAL_MISSING` | GitHub refused anonymous access and no `gh` sign-in was found, including a failed, empty or deadline-expired lookup. | Sign `gh` in to GitHub as above and check `gh auth status`, or retry after the anonymous allowance resets. |
| `GITHUB_CREDENTIAL_INVALID` | The `gh` sign-in gave an unusable credential. | Sign `gh` in to GitHub again. |
| `GITHUB_CREDENTIAL_REJECTED` | GitHub refused the `gh` sign-in with HTTP 401. | Sign `gh` in to GitHub again and check `gh auth status`. |
| `METADATA_INVALID` | A release or npm record is malformed, names another version (`tag_name` / `version`), or identifies a draft. | Verify the pinned version's published metadata; retry only once it is valid. |
| `HTTP_FAILED`, `HTTP_STATUS`, `HTTP_TIMEOUT`, `HTTP_BODY_TOO_LARGE` | A required lookup failed; signed-in HTTP 403/429 remains `HTTP_STATUS`. | Restore GitHub/npm access or wait for service/rate-limit recovery, then retry. Do not bypass validation or accept unverified bytes. |
| `BASE_RECORD_READ_FAILED` | The diagnostic names the base image (or an unresolved-image placeholder), failing operation and bounded underlying cause, with an exit code when available. | Follow the matching recovery below. |
| `BASE_RECORD_INVALID`, `BASE_RECORD_MISMATCH` | The cached, appearing or just-built base has malformed or mismatched provenance. | Rebuild the pinned base through `scripts/ci-base-build.sh`; rerun only once it matches the tree. |

`BASE_RECORD_READ_FAILED` recovery depends on the cause and operation. Record
read and cleanup diagnostics name `/opt/agent-director/client/release.json`.
These are the shared `/ci`/prepare recovery sentences; the driving publish
skill relays them verbatim and leaves the action to the operator.

| Cause or operation | Operator recovery |
|---|---|
| Docker daemon connection failure | Docker daemon unreachable (a sandboxed worker can't reach it); run prepare from an unsandboxed shell with Docker access and rerun the entire /ci/prepare path |
| Image inspection succeeded with no image | base image absent; build it with scripts/ci-base-build.sh, then rerun the entire /ci/prepare path |
| Dockerfile read or base-image name resolution | restore docker/Dockerfile.test with a FROM cscb-ci-base:vN line, then rerun the entire /ci/prepare path |
| Other image-inspection failure | restore Docker access, verify the pinned base image, and rerun the entire /ci/prepare path |
| Record read | restore the pinned base record, rebuild the base when appropriate, and rerun the entire /ci/prepare path |
| Record-read container cleanup | restore Docker access and remove the temporary record-read container if needed, then rerun the entire /ci/prepare path |

The `signed-in` diagnostic marker means the pinned-release check had entered signed-in
access; it can also accompany a later validation or npm failure and does not
mean npm received the credential. All existing provenance and pin checks
remain strict under either access mode.

When changing the AD pins, verify the published release and follow
[the base bump procedure](#when-to-bump-the-base-image-version);
retry lookup failures after their cause clears. The driving publish skill
relays the diagnostic verbatim and leaves recovery to the operator.

## When to bump the base image version

Use `cscb-ci-base:v23` for the combined base with the verified native
release. The Codex branch skipped v19 without building or publishing it.
Never reuse a tag for different bytes.

The v16 base used Codex 0.159.2. Two different v17 images added either
Codex 0.166.0 or pinned Bun 1.4.4. One v18 build included the full Codex
vendor tree and host check, while another updated the apt helper.

Bump `cscb-ci-base`'s version tag (next, `v23` → `v24`) whenever you change
`docker/Dockerfile.test.base`, its pins included: the release's
`AD_VERSION`, `AD_COMMIT`, `AD_SHA256`, `AD_ADMIN_SHA256`,
`AD_INSTALL_SH_SHA256`, independent `AD_CLIENT_VERSION` and
`AD_CLIENT_TGZ_SHA256`, the legacy fixture's `AD_LEGACY_*` pins, and the 0.10.0 legs'
`AD_PREV_VERSION` and `CSCB_PREV_VERSION`, the downgrade fixture's
`CSCB_DOWNGRADE_VERSION`/`CSCB_DOWNGRADE_SHA256`, native agent versions, or
its repo inputs `docker/ubuntu-apt-install.sh`, `docker/ad-client-check.sh`, `docker/install-real-agents.sh`
and `docker/install-real-codex.sh`. This includes the Codex version, target,
archive and package digests, and verifier logic in that script. Keep the
selected paths and expected release records in the images, runners, drivers
and tests in sync.

The exception for the per-run `docker/ad-client-check.sh` overlay applies
only to ordinary `/ci`, including test-13. Delivering that checker to the
cached base for live and standalone heavy runs still requires a coordinated
bump. Refreshing the Codex verifier in derived images grants no exception.

`/ci` builds a base only when its
tag is missing. A present base must match the tree's AD provenance or the
run FAILs; it is never silently refreshed. The base reads no `package.json`,
but a change to its exact AD client dependency requires matching Docker and
lockfile pins and a base bump. There is **no** automatic version derivation — bump it manually in
every place that names it:

1. The `FROM` lines in `docker/Dockerfile.test` and `docker/Dockerfile.test.candidate`.
2. The `BASE_TAG` variable in `scripts/ci-base-build.sh`, the base-build
   step, and the tag wherever `.claude/skills/ci/SKILL.md` names it.
3. The `FROM` lines in `docker/Dockerfile.live` and `docker/Dockerfile.real-agent`,
   the stale-base error in `docker/Dockerfile.live` and its copy in
   [The live image's agent-director](#the-live-images-agent-director),
   and the base inspection tag in `scripts/real-agent-matrix.ts`.
4. `BASE_IMAGE` in `ci-live/lib/docker.ts`.
5. The tag in `.claude/skills/ci-live/SKILL.md` (twice) and in
   `ci-live/README.md`'s "Where you start".
6. The header comment and example build command in `docker/Dockerfile.test.base`.
7. This guide's image list, count-only secret check,
   both cache checks, [sweep exclusions](#the-admission-lock-reservations-and-the-sweep) and
   [live prerequisites](#ci-live-the-live-slack-acceptance-run).
8. Current references in `tests/README.md`, `CONTRIBUTING.md`,
   `docs/testing-guide.md`, test expectations and the development notes
   under [Unreleased](../CHANGELOG.md#unreleased). Preserve the version
   history here and in the changelog, provenance captures and intentional
   stale-base negative controls.

The source audit in `tests/ci-live-docker.test.ts` fails when a tag in
`docker/Dockerfile.test`, `docker/Dockerfile.test.candidate`,
`docker/Dockerfile.live`, `docker/Dockerfile.real-agent`,
`docker/Dockerfile.test.base`, `scripts/ci-base-build.sh` or either skill
differs from `BASE_IMAGE`, and when the base-build step has other than one
`BASE_TAG` or does not build `docker/Dockerfile.test.base` under it. The
`/ci` skill stays among those files only while it names a base tag.

The audit
also discovers every `FROM cscb-ci-base` in the image Dockerfiles, so a newly
added consumer with a stale tag fails. Its obsolete-`FROM` negative controls name every tag from v9 up to the one before `BASE_IMAGE`; each base bump adds the tag it retires.

The [base builder](../scripts/ci-base-build.sh) selects the installer tag from
`ARG AD_VERSION`. [Live staging](../ci-live/README.md#stage-the-release-binary)
[checks](../scripts/lib/ad-latest.ts) the base recipe, package manifest
and lockfile for the release and binary digest.

Update the canonical release `ARG` block in `docker/Dockerfile.test.base`;
`tests/test-helpers/ci-agent-director-versions.ts` derives the eight `CI_AD_*`
exports from it. Coordinate the package/lock and install-skill client pins,
image recipes and base-tag consumers listed above with that release.
`tests/test-helpers/agent-director-versions.ts` keeps fixed/floor and legacy
identities independent, as do the rc.3 public fixture, measured covered-version
fixtures and historical AC15 assets; a moving CI pin does not update them.

The source audit fails when the base-build step reads the release other than
from `ARG AD_VERSION`, extracts `install.sh` other than at the release tag,
passes a context other than `agent-director-install`, fetches into
agent-director's tree or types a commit. It fails too when the `/ci-live`
skill types a commit, and when an image file, the base-build step, a
`ci-live/lib` module or a skill pins a release candidate or uses
an obsolete candidate layout. The committed runtime and client use the
verified final release.
The client-pin check also rejects build metadata. This exact-pin policy is
independent of numeric-core feature floors; candidate overlays remain
SELECTIVE/non-gate and cannot replace ordinary release qualification.

Common reasons to bump: a new agent-director release, a change of the 0.10.0
or downgrade pins, native agent versions/installers, a change to
`docker/ubuntu-apt-install.sh` or `docker/ad-client-check.sh`, bumping the bun
installer, changing the nodejs major, adding/removing an apt package, or
changing the cozempic install.

After bumping, the next `/ci` on every host will rebuild the base. Leave the
old tag's image in place: other branches and worktrees on the same host that
still name it keep using it.

## When to bump the live image version

Bump `cscb-ci-live`'s numbered tag (e.g. `v2` → `v3`) when changing
`docker/Dockerfile.live`'s `CLAUDE_CODE_VERSION` pin. Update `LIVE_IMAGE` in
`ci-live/lib/docker.ts` and every live-image tag in this file together.
`/ci-live` builds the live image on every run; the numbered tag identifies
the pin revision. A live-only pin change leaves `cscb-ci-base`'s tag alone.

## Verifying the cold-cache path

To simulate a fresh host, remove the base tag by its name, and nothing else:

```sh
docker rmi cscb-ci-base:v23
/ci   # with CSCB_AD_SRC_DIR set; or run the hand build above
```

The first build should take minutes (apt + bun + nodejs + pip + npm pack +
the release's install and checks). Time it against the run deadline's 60 min
base allowance (`BASE_BUILD_ALLOWANCE_MINUTES` in `scripts/ci-run.ts`), the
time the deadline adds when the runner finds the base missing; if the base
build comes near it, raise an issue.

## Verifying warm-cache parity

After a `/ci` run, record the base image ID. Run this command again after
the test image build below and compare the IDs. If either inspection fails,
stop the check and follow [Safe Docker inspection](../docs/testing-guide.md#safe-docker-inspection)
without a raw fallback.

```sh
bun scripts/safe-docker-inspect.ts docker image inspect --format '{{.Id}}' cscb-ci-base:v23
```

Then edit a comment in (e.g.) `tests/integration/test-1-install-startup.sh`
and build the test image under a tag of its own, `cscb-ci-warm:<epoch seconds>`,
computed once and reused below (never `cscb-ci:latest`):

```sh
WARM_TAG="cscb-ci-warm:$(date +%s)"
docker build -f docker/Dockerfile.test -t "$WARM_TAG" .
```

The build should take seconds and needs no agent-director install context
or build token. Repeat the ID check above. Matching IDs confirm the base
tag still points to the same image.

Remove only the temporary tag by name.

```sh
docker rmi "$WARM_TAG"
```

Removing the tag deletes the image only when no other tag and no container
uses it. The procedure never removes an image by its ID.

## /ci: the sharded run

The sharded `/ci` runner is `scripts/ci-run.ts`. It runs the integration
scripts in up to 6 capped, isolated shards, normally all from one test image
it builds per run.

Track A runs scripts that need no Codex login. Track B runs login-bearing
scripts, each with its own test-1: test-41 in the implicit local full selection,
and test-78 only when explicitly selected by the operator.

After shared preparation, A starts while B waits for its exclusive login lease.
The local runner verdict requires complete passing coverage of its selection
plus integrity and cleanup checks; neither a completed track nor a selective
rerun is a full PASS. The combined Epic gate also requires the operator's
Test 78 evidence through the [scheduler lanes procedure](#the-scheduler-lanes-lane-2b-and-the-heavy-run).

Shards fail fast by default. After verified cleanup, `--keep-going` retains
failures and continues independent scripts, skipping dependents of failed
or skipped prerequisites. A [login safety failure](../tests/README.md#the-in-container-runner-and-the-in-shard-files)
stops all further login use across shards.

### Performance measurement guard

Participating `/ci` runs share `performance.lock` in the account's admission
directory. Host packing, builds and shard workloads take shared locks.
A separate open descriptor pins the mount source without holding a lock
while waiting for Codex.

A changed or unsafe source blocks shard launch. Before test-31 and test-32,
the runner removes the baseline daemon, verifies quiescence and switches
from shared to exclusive ownership for the script. Verified cleanup lets
later work resume shared ownership.

The guard coordinates these managed builds and scripts, not unrelated host
work or the heavy coordinator. It preserves native latency's 20 samples and
p95 limits (typing start 2 s, delivery 10 s). Lock controls do not establish
native latency acceptance; use actual native results.

Test-31 keeps its
3,000 ms ACK deadline and records append/fsync/ACK and host/container
`io-pressure` evidence before asserting it; unavailable pressure files are
explicit. Scheduler runs, including ad-gate, put test-31 last in the one
`--exclusive` timing batch, after test-1 and the bursts, absent from ordinary shards. Existing shard/run
deadlines bound guard waits, so contention can still fail a run.

On unsafe cleanup the shard does not unlock for subsequent work. Final
cleanup uncertainty logs `FAIL: runner.sh: unsafe-cleanup` and withholds
`done`, even after passing script ENDs. It stays alive holding the guard
until the host's existing limit or stop retires it; the shard fails. This
path can wait until that limit rather than report immediate completion.

### Codex admission, login and scratch lifecycle

A selected `-fmk-real-codex` script gets its own shard containing exactly test-1 and that script, with no other prerequisite. Test 41 and Test 78 are independently selectable: either alone may use one shard, while both require two dedicated shards. Such selections remain SELECTIVE and cannot establish a full gate result.

A mixed ordinary/Codex run also needs at least one ordinary shard. With no SCRIPT arguments, the implicit local full selection includes Test 41 and excludes only `test-78-fmk-real-codex-bot.sh`, so its isolation minimum is two shards. An explicit selection containing both Codex gates and ordinary work needs at least three; automatic admission never drops below the selection's isolation minimum.

When the checkout contains Test 78, the image must include it even for an implicit local run. The combined gate requires evidence that the operator explicitly ran Test 78 and it passed.

The exclusion leaves unrelated scripts numbered 78 in the implicit selection. Full and selective runs retain all transitive prerequisites, including dependencies on Test 78, and check them against the prerequisite and isolation rules.

Only a [gate-eligible run](../tests/README.md#selective-runs) requires
`tests/integration/test-41-fmk-real-codex.sh` at preflight. After checking
prerequisites and before checking isolation, faults or credentials, a
missing or renamed script gives exit 2 and
`NOT RUN: A full gate requires test-41-fmk-real-codex.sh`. Restore that
exact script before retrying.

**Image and result checks.** Before mounting a login, Track B and the heavy
coordinator probe the immutable image ID as `testuser`, read-only and
without networking. The probe checks the verifier's SHA-256 against the
checkout before running it.

Require the runner UID followed by the exact [release proof](#what-the-base-holds).
A failed check stops Codex work with
`Codex image testuser UID or native install verification failed`.

Both runners log `recorded: codex-image <proof>`, where `<proof>` is the
compact object `{imageId, install}` with the release object in `install`.
For `/ci`, `runner.log` and `summary.txt` carry this line and `results.json`
stores `codexNative` (null until verified).

A passing Codex script must match the admitted model, its shard assignment
and the pinned, started and inspected image ID. The runner checks unique,
complete records in each script log.

| Script | Required records |
|---|---|
| Test 41 | `recorded: codex-native <release>` and `recorded: codex-model <model>` |
| Test 78 | `recorded: codex-bot native=<release> model=<model>` |

Every full PASS needs exactly one verified Test 41 pass on one normally
ended dedicated shard with test-1 first. For a bare `PASS`, `scripts/ci-verdict.ts`
checks `results.json` against that rule, the run ID, invocation and available
PID.

Missing or contradictory results give exit 1 and
`FAIL: full PASS lacks matching verified Test 41 results`, followed by
`results: <run dir>`. The directory stays. Unreadable display timings alone
leave a verified full PASS at exit 0 or a selective PASS at exit 3 and
keep the directory.

Keep the original arguments with the run ID and PID, separate from logs.
Stop if you lose them. Use the [filtered report](../.claude/skills/ci/SKILL.md#4-report)
even by hand to suppress an unverified log tail after a missing or invalid verdict.

#### CI run cleanup

Use the same existing `$TMPDIR` (default `/tmp`) for runner and reader.
Both resolve it physically, following links before `..`, then append
`cscb-ci-<RUN_ID>`.

After printing a refusal or a full or selective PASS with readable timings,
[the reader](../scripts/ci-verdict.ts) checks the directory identity, owner,
freshness, terminal evidence and [entire inventory](../scripts/ci-run.ts)
before deletion. Legacy status without `directoryId`, overlap with either
login home or any uncertainty keeps the run. An I/O error during removal
can leave some files behind.

If someone deletes and recreates the run directory by hand and restores
its saved `status.json` before `ci-verdict report` starts, the reader can
accept and delete the replacement when the filesystem reuses the recorded
identity. The threat model excludes this as forgery.

If cleanup fails verification or stops partway, the reader warns on
standard error without changing the report or exit code.

`ci-verdict: automatic cleanup incomplete for <path>. Verify ownership, physical path and contents before deleting anything.`

#### Host login and private handoffs

These login, projection, scratch and retirement rules also apply to
[/ci-live Guided Setup](#guided-setup-native-pair), which has its own
selection, evidence and 8 GiB container cap.

**Host model and key projection.** These runners use non-empty `CODEX_HOME`, otherwise `$HOME/.codex`, and require a readable, well-formed `config.toml` with a non-empty top-level `model` string matching `[A-Za-z0-9._:/-]+`. There is no inherited override, profile-only selection or fallback model. The bounded scanner decodes only that value; other values, including native metadata values, are lexically skipped. It projects only key paths into `CODEX_HOST_CONFIG_KEYS` (plain environment metadata, at most 128 KiB), alongside plain `CODEX_TEST_MODEL`. Parsing is bounded to 1 MiB, 2,048 paths, depth 32 and 256-byte key segments; malformed or ambiguous TOML/projection refuses admission. The container validates the projection too. Never print host settings or environment values.

For `/ci`, `results.json` records `codexModel` as the admitted model or null
without admission. The `/ci` summary and heavy log report
`recorded: codex-model <name>`. Native rollout checks independently require
the selected model.

The heavy runner records the admitted model in `plan.json` and the completed
`job-codex.json`. A dry plan has no admitted Codex model. `/ci-live` uses
its own per-check results.

**One host login under lease.** Use local Linux Docker with matching runner
and image `testuser` UID and GID. The [login bridge](../ci-live/lib/codex-login-bridge.ts)
uses same-user procfs access to the bootstrap's root and mount information
to verify mounts and filesystem type before activation.

Keep the login home separate from the checkout, build inputs, staging and
results. Even builds without a login check for overlap and unsafe links
before copying. The [standalone base build](../scripts/ci-base-build.sh)
needs Bun and its regular, non-symlink [input list](Dockerfile.test.base.dockerignore).

**Standalone path encoding.** The selected login home, kit or release source,
temporary install context and all five kit paths must be valid UTF-8 that
round-trips exactly. Invalid bytes cause the same separation refusal.

The absolute path in `CSCB_AD_KIT_DIR` must neither contain the login home
nor fall within it, even through aliases. Before reading any kit content,
the builder checks that all five named files are singly linked regular
files and rejects symlinks. It repeats the checks before credential lookup
and Docker.

A direct kit build skips the unused release checkout. With a kit selected,
`/ci` checks the kit root and returns early for a valid cached base; only
the missing-base prerequisite adds the release checkout for an overlap
check before Git. The heavy matrix passes only the release checkout to the builder.

Archive preparation (scheduler and collab1 preparation and resume) ignores
both `CSCB_AD_KIT_DIR` and `CSCB_AD_SRC_DIR` and still checks its explicit inputs.

The test, candidate and real-agent images stage [the two login helpers and
credential detector](../scripts/sched-lanes/collab-proof.ts) under `/ci-live/lib/`.
Keep login data out of every context.

Keep [live and staged Slack inputs](#secrets), password files and all
other bind sources outside both `$HOME/.codex` and any selected `CODEX_HOME`,
including aliases, even without Guided Setup.

Before locking, [the shared reader](../ci-live/lib/codex-auth.ts) requires a
runner-owned, regular, single-link config file with strict UTF-8 encoding.
Parent directory aliases are allowed. A symlink at the file itself fails.

**Package binds.** For `/ci` and `/ci-live`, [the pack check](../ci-live/lib/strict-names.ts)
accepts one plain `.tgz` basename from npm, with an optional LF or CRLF.
It must name the only entry in the original private directory, a runner-owned
regular file with one link. CI sets mode 0444 and hashes the file through
the same checked descriptor.

Both runners recheck directory and file identity, file size and change time
before every shard start, live start or live restart. These checks cover
the package file. Keep credentials out of its contents and the source archive.

**Lease and login checks.** The gate, heavy job and Guided Setup take an
exclusive process-owned `flock` on the adjacent `codex-login.lock`. Its
30-minute wait counts against the build/deadline allowance, separately
from ordinary admission's 30 seconds. Never bypass the lock or survivor
check, which blocks reuse on error or any running or stopped
`cscb.codex-login=true` container.

The [reader](../ci-live/lib/codex-auth.ts) requires a regular, single-link,
runner-owned 0600 `auth.json` with at most 1 MiB of valid UTF-8 JSON.
It rejects duplicate members, nonfinite numbers, incomplete or mixed grants
and malformed claims, timestamps, saved sessions or workspaces.

Use a complete ChatGPT grant or a single API key. Refresh must preserve
login mode and established account and owner IDs and cannot restore a
superseded token.

At admission and before write-back, every credential must have at least
16 characters (Unicode code points) after trimming whitespace. This applies
to active grants, saved sessions, backups and nested `tokens` maps.

In each `tokens` map, the minimum applies to every string except its direct
`account_id`, `login_owner_id` and `token_type` fields and its
`oauth_provenance.issuer` and `oauth_provenance.client_id` fields.
The lease retains nonempty metadata. The [Slack redactor](../ci-live/lib/redact.ts)
masks and counts known values of at least four UTF-16 code units.

An empty or short credential triggers the [fixed login refusal](#refusals-and-recovery).
A refresh refused for length leaves the host login untouched and blocks
further login use and output publication. After cleanup, the Operator must
run `codex login --device-auth` on the host.

**Allowed storage.** The only Codex bind is the runner's read-write host login file
at `/run/codex-login/auth.json`. Never mount the account directory or config,
substitute a read-only bind, or make a manual copy. Each login-bearing
container adds exactly one scratch mount to its permitted binds.

| Runner | Required `--tmpfs` value |
|---|---|
| Dedicated shard or local heavy job | `/tmp:rw,exec,nosuid,nodev,mode=1777,size=2147483648` |
| Guided Setup | `/home/testuser/cscb-live/guided:rw,nosuid,nodev,exec,mode=0700,uid=<runner UID>,gid=<runner GID>` |

Only the leased file, one active private file on container-only tmpfs and
private in-memory verification, masking and scan state may hold login data.
Never print, hash, archive or export a login. Keep all generations, private
homes and masking sets out of prompts, arguments, environment, logs, results,
repositories, build contexts, images, transport and scheduler jobs.

**One writer at a time.** Apply this sequence to Test 41's observation
and gate, each heavy case and trial, both dedicated shards and the Guided
Setup roles and paths. A failed test still runs the handoff.

1. Prepare each 0700 `CODEX_HOME` empty of auth. Only the runner seeds the
   active home from the verified mount as a regular, single-link, 0600
   `auth.json` owned by `testuser`. Reject symlinks and file mounts there
   at every check, including cleanup.

   CI and heavy drivers bind script, trial and instance with a private
   `.cscb-consumer` label until handoff succeeds.
2. Observe the file at launch, idle, recovery and before removal. A safe
   refresh may replace its inode. The host acknowledges observations and
   retains every token generation before export.

   Drivers that support relaunch keep the home, native-spawn provenance
   and current login file without reseeding. Each
   [Guided Setup path](../ci-live/README.md#run-the-guided-setup-pair)
   allows one launch per role per run.
3. The activating driver requests finish only after verifying the writer
   stopped. Timeout or interruption alone is insufficient. The host validates
   the latest private file and collects fresh secrets before any export.
4. Compare the host path and original mount against the last verified or
   admitted bytes, device, inode, regular type, single link, owner and mode.
   Refuse conflicts and skip unchanged bytes without writing.

   Write changes in place through the original mount, completing short
   writes, truncating to length, syncing and reading back. Advance the
   private baseline only after exact verification through both paths.
5. Recheck the private file, remove it and verify absence before another
   activation. After the last consumer, seal the session while storage
   still exists, before normal container retirement.

These checks guard against unsafe container, agent, test and command output,
committed inputs and operator mistakes. The lease coordinates cooperating
writers. It cannot prevent a deliberate host process racing the comparison and write.

**Retirement and release.** Verify removal and absence of survivors, repeat
all host path, identity, type, link, owner, mode and byte checks, then scan
output names and contents before unlocking. CI checks complete relative
paths, including shard prefixes. Track B can release after checking retired
evidence and the runner log while Track A continues.

Keep original, intermediate and refreshed tokens in memory through the final
whole-run scan. Even when a credential is too short, the lease retains
every nonempty value it collected. Never reread a released login.

A failed or uncertain handoff, cleanup, retirement, postcheck or scan fails
the run, withholds unverified output and stops further login use even with
`--keep-going`. A failed close retains the lease until runner exit.

In `/ci`, read the first `codex-failure-site:` line in `runner.log`. A
bridge abort records its cause before the runner reports the operation
that encountered the failed login. `seal-collect` checks the login before
sealing a shard. `log-collect` checks it before certifying Docker logs.

| Bridge sites | What failed |
|---|---|
| `bridge-discovery-cancelled`, `bridge-discovery-timeout`, `bridge-discovery-error`, `bridge-start-refused` | Finding the bootstrap process and its mounts or starting the login session |
| `bridge-activate-denied`, `bridge-activate-refused`, `bridge-observe-refused` | Activation policy, activation itself or a login observation |
| `bridge-finish-missing`, `bridge-finish-not-stopped`, `bridge-finish-refused` | The activation ended without a finish request, lacked stop confirmation or failed ownership or persistence checks |
| `bridge-client-fail`, `bridge-seal-refused` | The client reported failure or the host refused to seal |
| `bridge-request-invalid`, `bridge-request-oversize`, `bridge-request-closed` | Request shape, size or timing |
| `bridge-socket-error`, `bridge-socket-timeout`, `bridge-unclean-close` | Socket transport, deadline or incomplete exchange |
| `bridge-server-error`, `bridge-server-close`, `bridge-close-repeat`, `bridge-close-unsealed`, `bridge-close-incomplete`, `bridge-volume-dispose` | Listener, shutdown, seal, outstanding traffic or mount cleanup |

After verified retirement, a withheld handoff can also leave one
`codex-failure-snapshot:` line per failed Codex script. It gives the test
number and validated mode, reason and error class. It includes the AD
state, last record kind and record count when available.
Test 78's record also names the first failed `leg` and its first fixed
`botReason`. `origin` identifies the branch that sent bridge `fail`:
`lifecycle-reject`, `observer`, `owner-handler-retention`,
`owner-handler-publication`, `finish-refused` or `publication-scan` retain their
existing meaning. Version 6 distinguishes owner-handler refusal sites:

| Origin | Refusing or throwing site |
|---|---|
| `owner-handler-inactive` | An operation arrived before activation |
| `owner-handler-closed` | An operation arrived after finish or abort |
| `owner-handler-authority` | The close/stop authority was absent or wrong |
| `owner-handler-stopped-selector` | A selector arrived after server-stopped |
| `owner-handler-lifecycle` | A lifecycle call failed, including its bridge fail |
| `owner-handler-other` | Another owner-handler site |

Version 6 also gives `ownerOp`: a fixed CLI/owner operation name, `unknown`
for an unrecognized operation, or `none` outside an owner-handler failure.
No authority, argument, path or environment value is retained. `origin=none`
means no bridge failure origin was published. A
`captureCount` from 0 to 3 counts collected receipt windows; `none` means
collection was not observed. An observed count remains visible when a later
bridge failure updates the origin. On an output-population failure, v3 through v6 also
report `outputCount` and `expectedOutputCount`, latched before failure drain.
Counts are exact from 0 to 4096, or the distinct `over-limit` token.
`matchedOutput` counts records matched once to a registered expectation. For the
first eight unmatched records, `unmatchedOutput` gives comma-separated
`method:result:poster:noticeKind:destination` entries in recorded order.
Methods are `postMessage` or `completeUploadExternal`; results are `ok` or
`failed`; poster classes are `codex-bot`, `peer`, `server` or `other`.
The stub retains the received Server Post marker and client label. Server
notice kinds are `unrecorded`: the request has no kind, and the retained
logs supply no structured kind correlated to that post. Other posters use
`none` for kind. Destinations are `expected-channel`, `expected-dm` or
`other`, compared with the registered expectation destinations. An empty
list prints `none`. `omittedOutput` counts unmatched records past the eight
retained entries, with the same bounded-count format.
`retentionFailureClass` names a closed retention boundary when that branch
sends bridge `fail`. Safety refusals remain sticky through later failures:
`credential-scan` takes priority over `credential-detector`, and either takes
priority over an ordinary retention class.
Unrelated counts and classes print `none`. A final routing count failure
outside a leg retains its counts with `leg=none`. Test 41 prints `none` for its Bot fields.
The reader accepts v1 through v6 records; the v6 owner fields do not widen legacy schemas.

At every server start, Test 78 marks the log and Slack prefixes, then waits
for exactly one tmpfs storage warning per persona. The initial empty-prefix
mark is prepared before activation, and its registration follows watch-launch
completion and the durable native receipt. Later starts retain the same receipt.
Before the first strict input it also audits the full output population. Each warning requires its `jsonl-non-persistent`
startup class and configured Agent Folder root, exact client label and
destination, Server Post marker, top-level shape and startup window. Its
body must exactly equal the product storage check and notifier builders'
output. The retained registration carries only closed identity, kind, Agent and
window/fact fields; the oracle rebuilds the historical body in memory for each
comparison, including Claude-folder starts during a switch. Windows cannot overlap.
Neither body nor root is saved in that ledger. Retention scans original admitted
raw bytes first, then projects private Agent Folder roots out of staged files. Missing, duplicate,
failed, substituted or additional notices still fail the population.

The Test 78 policy selector handles AD 0.22.0’s read-only resume goal query
separately from interactive launches. Its helper grammar is exactly:

```text
--strict-config ( --config KEY=VALUE | --enable F | --disable F )* --enable goals app-server
```

Each option/value pair is two arguments, and `F` cannot be `goals` in the
middle. The first `=` separates a nonempty KEY and VALUE; the remaining value
is opaque, including any further or trailing `=` signs. Short `-c`, joined config options, neutral TUI options, extra operands,
`resume`, `exec`, remote/profile/directory selectors and near misses refuse.
The CI image, contained HOME, exact `CODEX_HOME=$HOME/.codex`, active login
owner and verified native install remain required. The helper receives its
original arguments and no TUI policy flags. It never supplies Bot start,
selector, input, receipt or launch-count evidence.

A private `bot-goal-helper.jsonl` holds only `outcome`, integer `at` and the
fixed instance. Outcomes are `helper-accepted`, `rejected-grammar` and
`rejected-guard`. Retention validates and projects these rows into
`goal-helper.json`; arguments, environment values and paths are never included.
Prepare writes the empty startup helper/selector mark before owner activation;
each leg marks its own helper and selector journals. A successful leg
requires AD waiting and exactly one accepted helper before each actual resume
selector, with no rejection or extra helper. Clean, stop/start and death
restarts require one resume. `instructions-agent` checks its full window,
including its clean restart and later fresh spawn; its server-only restart
keeps the existing no-new-launch oracle. Server-only restart and MCP recovery,
fresh spawns and reuse require no helper. These checks run outside N3’s
measured windows. The existing readiness, strict/probe, stop and certification
rules still decide the gate.

Snapshot v6 retains the first owner-scan refusal's closed v4 locator facts:
`scanRefusal` is `known-literal`, `known-json-escaped`, `known-uri-encoded`,
`invalidated` or `unseeded`; `scanArtifact` identifies the input role.
`scanField` identifies the login key class: `access`, `refresh`, `identity`,
`account`, `api`, `login-owner`, `token-type`, `oauth-issuer`,
`oauth-client-id` or `other-sensitive`. Metadata has its own classes; an
unknown sensitive key is never assumed metadata. `scanLength` is the matched
UTF-8 spelling's byte bucket (`1-3`, `4-7`, `8-15`, `16-31`, `32-63`, `64+`).
`scanLine` is 1 through 4096, or `none` past the bound. Invalidated/unseeded
scans have no field, length or line. Absent facts and Test 41 print `none`.
No value, hash, fingerprint, prefix or surrounding bytes enter these fields.
The first scan facts stay fixed independently of the first assertion failure.

Every harness rollout read passes through `readCodexCapture`. After checking
file identity, that reader masks only `payload.creator_account_id` and
`payload.creator_user_id` values in each `session_meta` line. Each value must
be a plain printable ASCII string, without escapes, in a compact and unique
exact key/value sequence. Only its value bytes become `~`, with the same byte
length; the filler is used only when absent from every retained known spelling.
Every other byte, receipt EOF, record offset and projection boundary stays the
same. Structural keys are checked before selecting parsed values: duplicate or
escaped top-level `type`/`payload` keys, or duplicate/escaped creator keys in any
payload object of a header, make both header facts unmaskable. Unrelated nested
metadata may reuse `type`, `payload` or creator names with different values;
those names do not affect direct payload-key uniqueness. A repeated exact
creator key/value sequence anywhere in the line still refuses the read.
A discarded payload cannot be treated as an absent creator. The original file is untouched;
no raw creator value is returned or cached.

Before masking, the run scan classifies the creator values. A known non-account
class refuses with its own field class. An unmaskable present, non-null creator
field returns no buffer: the unchanged exact matcher checks the original bytes
first, and any exact match wins. Otherwise the probe fails with
`credential-probe-unavailable`. Null or absent fields remain absent. A malformed
or partial line containing either literal quoted creator key refuses likewise;
ordinary partial tails retain their bounded behavior. No known value is exempt
from scanning elsewhere, including another header field or another artifact.

V5 publishes `headerAccount=known-account|unknown|absent|unmaskable` and
`headerUser=known-<scanField>|unknown|absent|unmaskable`, using the closed field
classes above. The facts retain the strongest observation across headers and
reads: unmaskable, known non-account class, known account, unknown, then absent;
a known non-account class remains fixed until unmaskable. They reveal no value,
hash or length. Test 41 prints `none` for both facts. A clean strict probe also
publishes both header facts, with zero matches.

Both failure retention and the strict probe finish a diagnostic scan before any
staging. Refusal remains sticky and fatal while the diagnostic scan examines the
remaining admitted inputs using the same selected values and exact spellings.
`scanMatchCount` is the total number of distinct closed
`(artifact, field, refusal, length bucket)` tuples, including those beyond the
first 16 retained in `scanMatchSet`; repeated reads and projections do not
inflate it. The closed tuple product bounds the total at 2340. The set prints
comma-separated `artifact:field:refusal:length` entries in first-observed order,
or `none`. Only `known-literal`, `known-json-escaped` and `known-uri-encoded` occur
in this set. A known header class requires a visible matching rollout tuple
when the exported set is complete (count at most 16); a larger count can place
that tuple beyond the exported prefix. The first v4 locator facts remain fixed
as the cumulative set grows. Both snapshot and clean events must preserve or
strengthen earlier header facts and cumulative tuples; a clean event cannot
reset an earlier unmaskable or known header to absent.
No artifact, value or surrounding text is staged after a match. Test 41 prints
`none` for the count and set.

After the strict verdict, including PASS, the persistent login owner probes
the same raw retention inputs: reasons, Slack records, queue journals,
bindings, server/shim/send-exit logs, Bot files and launch records, AD get
results, rollouts and admitted artifact names. It stages and publishes no
artifacts. Clean requires separate positive raw-scan coverage, independently
of best-effort projection completeness. Required inputs are the leg reasons,
Slack records, selected own journal source, bindings, launch records, server,
shim and send-exit logs, both AD get answers, bound rollouts and the admitted
Bot tree. Failure-only journal observations and scenario-dependent extra Bot
files may be absent; present admitted files must be readable and scanned.
Derived rollout tails may be absent. Existing bounded log windows and summary
truncation remain normal; a missing, unreadable or unsafe required input, failed
AD get, or incomplete admitted-tree traversal makes the probe unavailable.
A successful probe emits `scanProbe=clean` without inventing a
failure. Any match fails closed at `delivery-strict` with
`botReason=credential-probe-match` and the locator facts; an unavailable
probe fails with `credential-probe-unavailable`. The existing scanner,
detector, refusal, retirement and certification rules still apply.
The host checks the closed fields, first-failure consistency and boundary
order, refusing duplicate or malformed records. These diagnostics do not
change the test verdict or certify richer output.
`missing` means the script published no snapshot.
`invalid` means the host could not verify the record. Neither status
identifies the underlying test failure.

In `/ci` and the local matrix, a completed protected scan can remove
matches and keep checked diagnostics. The run still fails.

If a scan cannot finish or removal fails, the runner withholds the affected
batch and recreates its directory at mode 0700. Failed deletion can leave
a private `.cscb-withheld-*` sibling outside the retained run. Never publish
or reuse it.

A late failure to certify `/ci` output can leave only `verdict.txt` with
the host recovery instruction below.

#### Credential checks

The [shared detector](../ci-live/lib/credential-text.ts) checks literal and
normalized text for credential fields, known values and token shapes.
When scanning logs and artifacts, the scheduler collector joins parts of a
credential field name only within one line.

Even an empty assignment such as `api_key=` can trigger refusal.
An unknown opaque value with no credential vocabulary or token shape escapes detection.

The detector mixes JSON, Unicode, percent and URL form decoding in any order.
It refuses unfinished escapes or work beyond 16 decoding steps or 64 distinct
views including the original. Scheduler collection also refuses a raw run
of possible token or escape characters over 1 MiB, even across reads.

[Failure diagnostics](../tests/real-agent/ai-failure-diagnostics.ts) mask
isolated literals and token shapes inline. Credential fields, unresolved
encodings or residual matches can replace the entire record with
`{"redacted":"[REDACTED]"}`. Fail-closed handling assumes the shipped
`containsCredential` returns a boolean synchronously, since diagnostics
reject other results but cannot always suppress a rejected promise's reason
on stderr.

#### Refusals and recovery

Interruption can lose a refresh or damage the host file. Only the Operator
recovers the login in a terminal on that host after cleanup. CSCB never
signs in, changes permissions or relinks the file.

| Refusal | Action |
|---|---|
| `test runner did not write a valid verdict.txt` | Report failure with exit 1. Keep the unverified tail private. |
| `Codex login home must be separate from all build inputs.` | The runner's working directory is checked too. Separate the trees and check for aliases, links and nonregular login files. If the trees are already separate, check the selected home, source and temporary root against the [standalone path encoding rule](#host-login-and-private-handoffs). |
| `non-runnable: docker/Dockerfile.test.base sets no ARG AD_VERSION: run /ci from the repo root` | Check the base recipe's location, ownership and single version pin. |
| `non-runnable: check the base pins and file ownership and links from the repo root` | Verify the live release inputs before downloading anything. |
| `non-runnable: base build input inventory unavailable` | Restore the regular ignore file for the standalone base build. |
| `non-runnable: local AD kit pins unavailable` | The pin reader failed or returned unexpected output and the build exited 1. Verify Bun can run and the checkout's base recipe is readable and stable, then retry the [documented kit command](#images). |
| `non-runnable: local AD kit manifest differs from <pin>` | A missing, duplicate or malformed declaration can trigger this before the manifest is read. Check for exactly one `ARG <pin>=<digest>` line in `docker/Dockerfile.test.base` with 64 lowercase hex digits. Then check `SHA256SUMS` for that digest, two spaces and the exact asset name. |
| `non-runnable: sourcing is unsupported. Run bash scripts/ci-base-build.sh.` | The caller sourced the script; it returns status 1. From the repository root, run `bash scripts/ci-base-build.sh` with the selected input exported or assigned on the command, as in the [kit example](#images). |
| `Codex home missing; set CODEX_HOME or HOME` | Select the runner's own login home. |
| `Codex config key projection is unavailable` | Privately check config ownership, type, size and encoding. |
| `Codex login admission refused. The model, key projection or mount path contains a credential.` | Keep suspect values private and remove credentials from those inputs. |
| `Codex login admission interrupted` | Wait for cleanup before retrying. |
| `Could not take the Codex login lock` or `Another run holds the Codex login; lock stayed busy for 30 minutes` | Check lock access and wait for the holder. Never remove the lock. |
| `Could not verify retirement of Codex login containers; admission refused` or `An earlier Codex login container remains; retire it before starting another run` | Verify Docker access and ownership. Have the owning runner finish cleanup before reuse. |
| `Codex image testuser UID does not match the runner UID` | Match the live image user to the runner. |
| `Codex UID probe cleanup failed` | Verify probe removal before retrying. |
| `Codex container retirement unresolved; login lease held until runner exit; subsequent admission refuses surviving login containers` | Stop login use and verify removal on the owning host. |
| `Codex login home must be separate from live credentials, password files and other mount sources.` | Check aliases and keep both homes separate. Never select a file named `auth.json` for a password. |
| `Use a dedicated Slack password source, never a login or another credential.` | Check the [password selector and contents](#secrets). An unsafe variable stops sign-in without trying the file. |
| `Live credentials must contain only private Slack persona files.` | Check the [persona inventory](#secrets) and file permissions. |
| `npm pack failed: run npm install in the repo and rerun` | Check live dependencies and the single package output. |
| `The live package is missing, unsafe or changed since npm pack.` | Stop and rerun from a stable checkout with fresh staging. |
| `Live build source is not a regular single-link file` | Check the [image and driver inventory](../ci-live/lib/docker.ts) before staging. |
| `Unsafe or unreadable host file` | Check the live runner's input path, type, owner and size. |
| `Credential in output name`, `Credential in Guided Setup evidence name` or `credential in evidence name` | Withhold the name and contents. Treat the run as failed. |
| `Unsafe or unreadable output entry` or `Unsafe or unwritable output entry` | For a lock failure, check the [lock file](#the-admission-lock-reservations-and-the-sweep) without removing it. Withhold an incompletely scanned batch. Live scans require valid UTF-8 names and regular, single-link, runner-owned files up to 64 MiB each. |
| `Incomplete or unsafe Codex trial output` or `unsafe failure record` | Withhold uncertified diagnostics. Require both trial streams and safe evidence files. |
| `Matrix output must be a new private directory` | Choose a fresh output name, including for a plan. |
| `Invalid matrix model identifier` | Check both [model IDs](#matrix-inputs) before retrying. The CLI reports a generic preflight failure before creating output. |
| `Conflicting matrix credentials` | Remove credential values from the [gateway and model inputs](#matrix-inputs) and keep Codex values out of the Claude key. |
| `Codex login proof incomplete or invalid` | Check [ordered driver evidence](../tests/README.md#codex-gate-and-heavy-ai) and host-confirmed handoffs. |
| `Recorded tree/context changed` | Use freshly recorded [lane and heavy contexts](#resume-and-combined-verdict). |
| `Evidence collection failed` or `Malformed failure diagnostic` | Check the recorded scheduler job, standard result paths and private output directory. Never redirect diagnostic writes through links. |
| `collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume` | Check Bun and the required staged files on the sender. For a missing or incompatible kit, preserve the attempt and use the sibling-directory procedure for an approved retry. |
| `Codex login verification failed. A runner-owned regular file with mode 0600 is required. Withhold output and run codex login --device-auth on the host.` | Relay this to the Operator only. |
| <a name="collab1-login-recovery"></a>`Codex evidence withheld. Check the runner and run codex login --device-auth on the host if refresh is uncertain.` | Only the remote Operator recovers an uncertain refresh on that host after cleanup. |

Inspect containers/images only through
`bun scripts/safe-docker-inspect.ts docker container inspect NAME` or its
supported image form. Stop if the wrapper fails. Never fall back to raw
inspection.

Login, model, survivor, UID and install errors fail the run even if ordinary
shards started. A verified install alone cannot establish
[native 0.179.0 qualification](../tests/README.md#pinned-ad-release-and-uncertain-input-coverage),
which remains pending.

#### Native-written scratch config

Require `config.toml` absent before first spawn, with no harness-created file or
copied settings. In CI only the first `postspawn` check may see new native
config before the durable successful-spawn receipt. Later checks require
that receipt bound to the private home's device and inode.

Allow only native-written `tui.screen_reader_detection_done` and genuine
parent tables containing exclusively allowed descendants. These names may
overlap host keys without reading or copying their host values. Reject all
other host keys, model, reasoning, profile/profiles, provider, auth and
unknown keys, including scalar or array substitutes for tables.

Record only key names and unknown-key counts. New allowlist entries need
native-source or observed-run evidence. Native CLI `tui.show_tooltips=false`
avoids the optional startup counter without broadening the allowlist.

#### Resources and heavy execution

Login-bearing containers set `--ulimit core=0`. Each Codex shard adds 2 GiB
to the ordinary cap and reservation for 4 GiB memory and memory-swap,
2 CPUs and 2,048 PIDs. Admission, concurrent commitments, cap reports and
OOM accounting include the extra memory.

The local heavy job uses the same limits, a three-hour timeout, exact login
mount and verified final stop, exit and cap readings. Each of its [five AI
criteria](../tests/README.md#codex-gate-and-heavy-ai) runs three independent
trials. Nothing carrying the login goes to a scheduler.

For runs with Codex, the heavy build saves its immutable ID through
`--iidfile` in `codex-image.id`. The job runs by that ID and checks the
install again as `testuser` against the host's release object before the 15
trial specifications run. It emits one `recorded: native Codex <release>`
for the job and requires the Test 41 records above for each trial.

Every Codex `real-agent-result:` row and the completed `job-codex.json`
carry the same `codexNative` and derive `version` from
`codexNative.install.version`. The final safe inspection in
`codex-final.json` must identify that image and the exact `codexTmpfs`.
Keep the verified `run.log` and `codex-docker.log` with the results.

For each trial the host checks the ordered [driver proof](../scripts/codex-auth-evidence.ts)
against the expected consumers, collects fresh secrets and checks both
streams before acknowledging the trial. An unsafe prepublication scan
withholds the Codex logs. Loss of the pinned log or incomplete closing
checks can discard the matrix output even after files were written.

##### Matrix failure diagnostics

On failure, the standalone CLI prints
`FAIL: real-agent-matrix: site=<site> withhold=<withhold>` on stderr,
outside the output directory. It creates no diagnostic artifact there.

When Codex login reports a failure site, the line appends ` login=<site>`;
otherwise that suffix is absent. The optional `login` is the first reported
label from the 14-entry `CODEX_LOGIN_FAILURE_SITES` list in
[`ci-live/lib/codex-auth.ts`](../ci-live/lib/codex-auth.ts).
It is tracked independently of the matrix site and withholding path,
so cleanup can supply it without replacing an earlier matrix failure.

For `site=trials`, the line appends ` trial=<trial> outcome=<outcome>`
after any login label. For example, `trial=ac15:2 outcome=approve-refused`
means the host refused the second planned trial of criterion 15.

The host uses the next invocation awaiting approval in its own plan.
Only criteria 11, 12, 15, 20 and 106 and trials 1 through 3 are valid.
Container output cannot supply the label.

| Outcome | What the host observed |
|---|---|
| `frame-refused` | The trial output or end marker was invalid, or a stream ended early. |
| `approve-refused` | The host rejected a complete frame during its per-trial checks. |
| `timeout` | The Codex attachment reached the matrix time limit. |
| `fail` | Another trial-stage operation failed, such as a bridge or final collection check. |
| `turn-failed` | The driver observed `native-turn-failed` or `native-turn-invalid`. |
| `bound` | A driver observation, rollout-size or crash-barrier bound was exceeded. |
| `oracle` | A native answer, usage, tool, model, duplicate or multipart oracle rejected evidence. |
| `cscb` | A queue, wrapper, submission or delivery-audit assertion failed. |
| `ad` | An AD call, client contract or row identity check failed. |
| `lifecycle` | Another recognized driver preparation, input, rollout or lifecycle check failed. |
| `cleanup` | The first failure occurred during engine stop, native retirement, transport close or auth cleanup. |

The seven driver words come from one closed `recorded: codex-stop` marker.
The job emits only a fixed stop/end fence for that trial and exits nonzero;
it exports no failed-trial output or successful result. Missing, malformed,
unknown or multiple markers keep the generic refusal. The host never approves
or acknowledges a stop frame, and applies the usual mask-collision checks.
A forged marker can mislabel a failure, but cannot establish success.

These words identify rejected evidence or a stage, not root cause.
`turn-failed` proves neither `invalid_prompt` nor multipart part 3: both native
failure reasons share that word, and `trial=ac15:3` means trial 3, not part 3.
A `bound` can reflect the harness, product, AD or service; an `oracle` mismatch
alone does not prove a product defect. Diagnosing either needs separate evidence.

`trial=none` means the host could not assign the failure to a trial.
Examples include a bridge abort before the first frame and a close failure
after the last approval. A completed job with failing results still uses
`site=job-results` without trial fields.

The site is the first failing operation observed by the coordinator;
later cleanup failures do not replace it. It identifies neither the root
cause nor whether evidence is safe to retain or transfer.

Before publication, labels and their rendered forms are checked against
retained masks and known values. An unsafe optional `login` is omitted.
An unsafe required field, including either trial field when present,
suppresses the callback.

The final CLI diagnostic line then becomes `FAIL: real-agent-matrix` without
fields. Existing preflight refusal and verdict lines remain.

A retained mask containing a boundary separator (braces, brackets, double
quote, comma, colon, space, newline, equals sign, parentheses, slash or
semicolon), after percent decoding and whitespace folding, suppresses the
record and omits `heavySite`. A match against `heavySite`, an unsafe null
fallback or a detector error also omits the key; other required-word
collisions use `heavySite: null` when safe.

The closed site vocabulary, in declaration order, is:

| Site | Operation |
|---|---|
| `options` | Selection, required settings, model syntax and CLI options |
| `output-claim` | Validate and exclusively create output; pin the directory and log |
| `stage` | Create, populate or remove staging |
| `stage-changed` | Check staging identity |
| `lease-acquire` | Admit login, acquire the lock and require a lease |
| `inputs` | Separate inputs, validate child arguments/environment and report the model |
| `runtime-latest` | Fetch and read the latest runtime |
| `plan` | Inventory, selection and plan writing |
| `survivors` | Initial login-container check |
| `base-build` | Check the base and build it if needed |
| `pack` | Pack the package, compute and report its digest |
| `build` | Build the heavy image |
| `image-proof` | Verify immutable image ID, native install and UID |
| `claude-job` | Set up, dispatch and stream a Claude job |
| `container-create` | Create the Codex container and check its ID |
| `container-start` | Attach, start, inspect and establish the bridge |
| `trials` | Handle trial consumers, frames, approvals, collection and bridge close |
| `final-reading` | Check the stopped container, exit, OOM and caps |
| `container-cleanup` | Remove Claude, UID-probe or Codex containers; check Codex survivors |
| `lease-postcheck` | Check login before creation and after removal |
| `job-results` | Validate and write completed job evidence |
| `image-cleanup` | Remove the heavy image |
| `lease-retire` | Retire containers and check survivors during lease close |
| `lease-close` | Close the lease, including host verification and release |
| `lease-scan` | Run the lease's protected closing scan |
| `final-scan` | Check prepublication masks/output or scan without a lease |
| `log-ownership` | Refuse lost or uncertain output/log identity |
| `interrupted` | Observe SIGINT or SIGTERM |
| `report` | Write final totals/verdict or plan marker, close the log or write the Claude debug-copy fallback notice |

The first withholding path is tracked independently, in this closed vocabulary's
declaration order:

| Withhold | Meaning |
|---|---|
| `discard-after-lease-close` | Lease close failed without a completed scan; discard requires the original output identity. |
| `final-scan-match` | A protected scan was non-clean, including an incomplete scan. Individual files or the batch may be withheld; this proves neither a particular secret match nor an empty directory. |
| `log-ownership` | Output/log identity was lost or uncertain; ownership refusals and discard guards still apply. |
| `none` | No withholding branch was observed; this grants no transfer authority. |

**Heavy plans and completed jobs.** Keep the direct matrix runner's
[timestamped default](../tests/README.md#heavy-inventory-and-invocation)
or name a new `--output` directory outside the checkout, `/test-results`
and the login tree, even with `--plan`. The coordinator creates it privately
and writes `plan.json` before running jobs. Both the plan and each completed
job record `selection`.

| Selection | `plan.json` | Completed job |
|---|---|---|
| `--codex-only` (`codex-only`) | `totalInvocations: 15`, empty `jobs`, one Codex job in `localAgents` and null `model`, `aiModel` and `scheduler` | `job-codex.json` has exactly `selection`, `version`, `codexNative`, `codexModel`, `packageSha256` and `results`. Collab1 rejects extra keys. |
| `--claude-versions 2.1.304,2.1.280` (`claude-only`) | Claude `jobs`, empty `localAgents` and null `codexModel` | Each `job-N.json` has `selection`, `version`, `runtimeLatest`, `packageSha256` and `results`. |

`--codex-only` skips Claude jobs, runtime-latest lookup and Claude
credential admission. It keeps all Codex lease, UID, inspection, mount,
token-scan, cleanup and interruption checks, including lease preservation
when retirement is unresolved. Its `REAL-AGENT-CODEX-VERDICT` covers only
the 15 local trials.

Adding `--plan` gives `REAL-AGENT-CODEX-PLAN` without reading Codex login
or config contents or running jobs. The default full selection uses the commit-derived
invocation count. A plan alone cannot establish acceptance.

The Claude-only compatibility gate runs ten gates, ten non-AI heavy
scenarios and seven AI criteria three times per exact version, omitting
unqualified scripts (currently Test 107 on 2.1.280). [Counts derive from
the commit](../tests/README.md#heavy-inventory-and-invocation). It skips
runtime-latest lookup and Codex login/config reads and excludes `--codex-only`.

`REAL-AGENT-CLAUDE-VERDICT` certifies only those Claude trials.
Use `--keep-going` to retain failures and execute the remaining trials.
Any failure still fails the selection.

Add `--ai-only` to `--claude-versions` to run just field-readback, command-prefix, multipart,
sender-identity, compact/resume, DM/thread and duplicate-DM, three trials each (21 per version).
This selection records `claude-ai-only` and uses
`REAL-AGENT-CLAUDE-AI-VERDICT`; it certifies only those AI trials.
For a narrower rerun, add `--ai-criteria 15` (or a comma-separated set of known
criterion numbers). This requires both `--ai-only` and explicit Claude versions,
keeps three trials per selected criterion, and records `claude-ai-selected`
with `REAL-AGENT-CLAUDE-AI-SELECTED-VERDICT`. It cannot certify omitted criteria.

#### Matrix inputs

Each Claude model ID allows up to 128 ASCII characters. Join alphanumeric
groups with a single `.`, `/` or `-`. The optional suffixes `:version` and
`@pin`, in that order, each take one or more letters, digits, dots or hyphens.

Use a valid HTTP(S) gateway URL of at most 4,096 characters with an ASCII
host or bracketed IPv6 address and optional numeric port. Start each path
segment with an ASCII letter or digit, then use ASCII letters, digits,
`.`, `_` or `-`. A trailing slash is allowed, but userinfo, escapes,
queries and fragments fail.

The [matrix](../scripts/real-agent-matrix.ts) checks ID syntax before
creating output. A gateway or credential conflict in the four inputs stops
before planning or dispatch, runs cleanup and leaves only a safe failure log.
Each child environment is checked again at launch.

Supply the same `CI_ANTHROPIC_*` environment to `/ci` and every verdict
reader call. Matrix children start with `PATH`, `HOME` and a staging
`TMPDIR`. Packing, inspection, probes, attachment and cleanup need nothing else.

| Matrix child | Additional environment |
|---|---|
| Base builder | `CSCB_AD_SRC_DIR` |
| Codex container creation | Admitted `CODEX_TEST_MODEL` and names-only `CODEX_HOST_CONFIG_KEYS` |
| Claude container launch | `CI_ANTHROPIC_API_KEY`, `CI_ANTHROPIC_BASE_URL`, `CI_ANTHROPIC_MODEL`, `CI_ANTHROPIC_AI_MODEL` by bare name |

[The Claude job](real-agent-job.sh) translates and unsets the four CI
names inside the container before trials. The scheduler entrypoint already
supplies translated inputs. Never put credential values in arguments or
diagnostics.

### Admission: memory, disk and CPU

A run is admitted only when its own files keep the run directory's volume
under `/ci`'s disk line, and its shards fit under the memory ceiling and the
CPUs set aside for CI; otherwise it gets fewer shards, when it may take fewer,
or a refusal that says why.

Admission reads the host once, under the admission lock and after the sweep
(see [The admission lock, reservations and the sweep](#the-admission-lock-reservations-and-the-sweep)).
Ordinary shards use the per-shard memory cap, 2 GiB to start; each dedicated
Codex shard adds 2 GiB to its cap and reservation (see
[The per-shard memory cap and out-of-memory kills](#the-per-shard-memory-cap-and-out-of-memory-kills)
for the current cap).

Admission reserves the whole selected workload conservatively, including
Track B while it waits. The reservation remains until whole-run cleanup;
finishing a track or releasing the login lease does not free that capacity
early. Track A's freedom from the login lease does not waive CPU, memory,
disk, ownership or performance-guard checks.

**Pod memory.** The pod figures use `/sys/fs/cgroup` when its `memory.max`
exists. Only when that file is absent, the runner selects its own cgroup
from the single v2 membership line in `/proc/self/cgroup`, contained under
`/sys/fs/cgroup`. Admission and later memory samples share that directory;
ancestors are never searched. Missing, unreadable or malformed readings
refuse the run with the path tried.

| Figure | What it is |
|---|---|
| L, the pod limit | The selected directory's `memory.max`. No limit (`max`) is a failed reading, and the run is refused |
| U, the pod non-reclaimable memory | The larger of `anon + shmem` and `active_anon + inactive_anon + unevictable` from the selected directory's `memory.stat`. Admission and the memory watchdog use this figure |
| W, the diagnostic pod working set | The selected directory's `memory.current` minus the `inactive_file` value of its `memory.stat`, never below 0. Messages split it into anon (`anon`), active page cache (`active_file`) and the rest |
| A container's memory | Its working set (`memory.current` minus `inactive_file`, never below 0) from its own cgroup, found from the container itself |

U excludes reclaimable file cache, including active page cache. The two
sums cover anonymous and shared memory and locked pages without counting
locked anonymous or shared pages twice. Required counters that are missing
or malformed refuse admission; they are not treated as zero.

W remains the run's diagnostic "before" reading and is retained in results;
it does not decide admission or a watchdog stop.

**The ceiling.** The ceiling C is 85% of L, in whole bytes rounded down. The
85% is `/ci`'s own constant; it reads no monitor setting. The sysadmin
monitor uses the working set, so its reading can differ from U.

While a `/ci-live` run is active, C is the lower of that and 40 GiB,
`/ci-live`'s non-reclaimable memory stop line (see [Memory bounds](#memory-bounds)).
Shard containers run under the root, so their anonymous, shared and locked
memory is in U. Reclaimable page cache left by removed containers can remain
charged to the pod and visible in W without consuming the gate's headroom.

**When `/ci-live` counts as active.** A `/ci-live` run is active while either
of its locks is held (see [One run at a time](#one-run-at-a-time)), or while a
container labelled `cscb-live=1` runs:

- **The real-run lock:** `run.lock` in `.config/cscb-test` under the
  account's home, whatever `CSCB_LIVE_CONFIG_DIR` holds.
- **The dry-run lock:** `cscb-ci-live-dry-run-<uid>.lock` in `/ci-live`'s temp
  directory: the first of `$TMPDIR`, `$TMP` and `$TEMP` that is set and not
  empty, else `/tmp`. This is not the rule for `/ci`'s own run directory,
  which reads `$TMPDIR` alone.

A lock is held only when its file names a PID that is a live `/ci-live`
runner, by `/ci-live`'s own rule; a dead PID, or a PID that is not a `/ci-live`
runner, is not counted. `/ci` only reads these files. It never creates,
writes, renames, removes or locks them, and their content, mode and times stay as they
were. A lock file that exists but cannot be read, is not a regular file or
holds more than 64 bytes is a failed reading.

`/ci` counts `/ci-live`, but `/ci-live` does not count `/ci`.

**What admission counts.** Besides U, the memory fit adds these commitments:

| Commitment | Counted as |
|---|---|
| Each other live `/ci` reservation | Its memory minus the current memory of its running shard containers, never below 0. A reservation whose runner is dead counts nothing |
| Each active `/ci-live` run | 13 GiB: its 8 GiB container cap, its 4 GiB Chrome limit and 1 GiB for its runner. Each held lock counts once, its own `cscb-live=1` container included. A `cscb-live=1` container that matches no held lock counts once on its own. A dry run and a real run active together count twice |
| Each running container labelled `cscb-ci=1` with no live reservation | Its memory cap |
| Each running `cscb-ci*` container without the `cscb-ci=1` label | Its memory cap |

A container of either of the last two kinds that has no memory cap blocks
every run: it fails the memory fit whatever the readings, and the refusal
names it. A `cscb-ci=1` container is picked by its label, whatever its name.

- **Unlabelled:** `blocking every run: container <name>, an uncapped cscb-ci*
  container; /ci never removes it`.
- **Labelled:** `blocking every run: container <name>, an uncapped container
  labelled cscb-ci=1 with no live reservation (owner <RUN_ID>-<PID>); a later
  /ci run's sweep removes it once its owner is dead` (see
  [The admission lock, reservations and the sweep](#the-admission-lock-reservations-and-the-sweep)).

The CPU fit counts the CPUs of every other live `/ci` reservation;
`/ci-live` adds none.

A shard holding test-44 or any strict/open membership-load group takes three
more CPUs than the 2 its server keeps (`DRIVER_CPUS`), once per shard even
with several such scripts: 0.9 for the burst load driver, 1 for the harness
and 1.1 of headroom (see [Burst-driver shards](#burst-driver-shards)).

Admission comes before scheduling places those scripts, so for N shards it
counts three more CPUs for
each of the run's burst-driver scripts, at most N; the reservation records
the same CPUs.

**The three fits.** N is the number of shards being judged:

| Fit | Passes when |
|---|---|
| Memory | U + the commitments + N × the ordinary cap + 2 GiB per Codex shard + the 1 GiB admission margin ≤ C, and no container blocks every run |
| Disk | (used + 1 GiB) ÷ (used + available) < 85% on the volume holding the run directory. The 1 GiB is an allowance for the run's own files; the 85% is `/ci`'s own disk line |
| CPU | The other live reservations' CPUs + 2 × N + 3 × the smaller of N and the run's burst-driver scripts ≤ the 12 CI CPUs |

The disk fit uses actual allocated filesystem blocks and available space;
it does not discount temporary usage. The tarball is packed under the run
directory's `package` directory before admission, and `runner.log` and
`status.json` already exist at that point. The 1 GiB allowance covers their
subsequent growth and the remaining run artifacts. There is no disk
watchdog. The disk fit does not depend on N; the memory and CPU fits do.

**Choosing N.** The effective N is the smaller of the requested N and the
run's scheduling units, at least 1. A run given neither `--shards` nor
`--inject` takes the largest N, from the effective N down to its isolation minimum, that passes
both the memory and the CPU fit. A run given `--shards` or `--inject` takes exactly the
effective N, or is refused. Either run is refused when the disk fit fails.

The run reports its count in the shard-count line, `shards: <n> of <r>`, r
being the requested N (6 when `--shards` is not given). When n is below r, the
reasons that applied follow, in this order, separated by a comma:

| Reason | Given when |
|---|---|
| `<u> scheduling unit(s)` | The run has fewer scheduling units than r |
| `memory: <f> GiB free under the <C> GiB ceiling` | One more shard fails the memory fit. f is C − U − the commitments − the 1 GiB margin, never below 0 |
| `cpu: <h> of 12 CI CPUs in use` | One more shard fails the CPU fit. h is the CPUs of the other live `/ci` reservations |

A run given `--shards` or `--inject` can show only the scheduling-unit
reason. For example:

```text
shards: 6 of 6
shards: 2 of 4 (2 scheduling unit(s))
shards: 5 of 6 (memory: 11.1 GiB free under the 54.4 GiB ceiling)
shards: 0 of 6 (ended before admission)
```

The last form is for a run that ended before admission chose its N, whatever
its arguments.

**Refusals.** A refused run's first line names the first limit that failed:

| Kind | First line |
|---|---|
| Memory | `NOT RUN: memory: <n> shard(s) need <x> GiB; <f> GiB fits under the <C> GiB ceiling` |
| Disk | `NOT RUN: disk: <volume> is <p>% used; this run's 1 GiB would take it to <q>%, at or over /ci's 85% disk line` |
| CPU | `NOT RUN: cpu: <n> shard(s) need <c> CPUs; active /ci runs hold <h> of the 12 CI CPUs` |

When several limits fail, each is given, in the order memory, disk, CPU. The
first makes the first line; each other follows in the detail lines as
`<kind>: <summary>`, with its own details. GiB figures are given to one
decimal place.

n is the effective N for a run given `--shards` or `--inject`. A run that can
choose its N is judged at its isolation minimum: one shard per Codex script
plus one for ordinary units when present, otherwise at least one shard. The memory and CPU refusals name the
largest `--shards` value, at most the effective N, that passes both of those
fits now (`largest --shards value that fits now: <k>`), or say
that no value fits at the required isolation minimum.

The memory refusal also gives the ceiling and its source (85% of L
or `/ci-live`'s 40 GiB line with the lock or container that showed the
`/ci-live` run, and its PID), U with its anonymous and shared memory and an
explanation that reclaimable page cache is excluded, W split into its parts
as a diagnostic, each counted item with its GiB, each blocking container,
the margin and the cap. The CPU refusal lists each active `/ci` run with its runner PID.

A reading that fails refuses the run before any fit is judged:
`NOT RUN: disk: could not read <what>: <error>` for the run directory's
volume, and `NOT RUN: memory: could not read <what>: <error>` for any other
reading.

**What the figures mean on the development host.** At the 2 GiB starting cap,
with a 64 GiB pod limit:

- C is 54.4 GiB, so the shards may use 53.4 GiB minus U and the commitments.
- With the implicit local full selection's one Codex shard adding 2 GiB,
  6 shards pass the memory fit while U plus the commitments is at most
  39.4 GiB, and 5 up to 41.4 GiB.
- While a `/ci-live` run is active, C is 40 GiB and that run counts 13 GiB,
  so no `/ci` run fits once U is above 24 GiB.
- The implicit local full selection includes Test 41 and excludes operator-only
  Test 78. It can auto-admit two shards, one dedicated Codex and one ordinary,
  reserving `2 × 2 + 3 × min(2, burst scripts) = 10` of the 12 CPUs under the
  unchanged conservative formula, provided the other fits pass.
  The combined Epic gate still requires Test 78 through the
  [operator procedure](#commands-and-evidence).
- Selective runs depend on their selected burst population. The two-gate
  Codex selection has no burst scripts and reserves 4 CPUs and 8 GiB for its
  two shards, before other admission allowances. A run without burst scripts takes 2 CPUs a shard, so a
  6-shard run holds all 12 CI CPUs and leaves none for another run.

**The memory watchdog** checks U every 30 s against C less 0.5 GiB
(53.9 GiB for a 64 GiB pod, or 39.5 GiB while `/ci-live` lowers C). At or
above that stop line it stops the run. Its message prints U and states that
reclaimable page cache is excluded; the sampled W remains diagnostic.

**When U is high,** do what the memory refusal's advice says:

1. Finish or kill idle agent-director workers, and confirm their tmux
   sessions are gone.
2. Stop the other CI runs or builds the refusal lists.
3. Re-run `/ci` once the printed non-reclaimable memory and commitments
   leave enough room for the shards and admission margin.

A high working set caused by reclaimable page cache alone does not block
admission or stop a run. A smaller `--shards` value, when the refusal names
one, may fit now.

**On a disk refusal,** check the size list (largest first) under `$TMPDIR`
or `/tmp` for `cscb-ci-<RUN_ID>` and legacy `cscb-ci-<digits>-<six letters or digits>`
results. Independently verify ownership, physical path and disposable contents
before deleting anything. Free space and rerun.

**Docker's storage** is on `/var/lib/docker`, a separate volume, which the
disk check does not count; the disk refusal notes it. For how a run removes
its own images, see
[The run's images and tags](#the-runs-images-and-tags); for its containers,
see [Shard containers](#shard-containers).

### The admission lock, reservations and the sweep

Runs are admitted one at a time under one lock shared by every worktree and
session of the account; each admitted run holds a reservation until its
cleanup, and a sweep removes the containers, reservations, tags and untagged
images that dead runs left behind.

- **The lock file.** Every worktree and session uses
  `<home>/.config/cscb-ci/admission.lock`, created at 0600 in a 0700 directory.
  The [runner](../scripts/ci-run.ts) refuses a linked, foreign, nonregular
  or replaced file before using it. Never move or remove it.
- **The account's home.** The home is the sixth field of the first
  `/etc/passwd` line for the runner's user ID, never `$HOME`, so a session
  launched with another HOME finds the same lock. When the password file
  cannot be read, has no line for the user ID, or that line gives no
  absolute home, the run is not runnable:
  `NOT RUN: the account's home for user ID <uid> could not be found in /etc/passwd`,
  and the next line says which of the three it was.
- **How the lock is held.** The runner process itself holds an exclusive
  `flock(2)` on the file, on a descriptor no child inherits, so the kernel
  frees it when the runner exits, however it exits. Once it holds the flock,
  the runner writes its own `<RUN_ID>-<PID>` into the file for messages
  only: the flock alone decides who holds the lock, so a file naming a dead
  run is taken at once.
- **How long it is held.** Only through admission: the sweep below, the
  readings and fits (see
  [Admission: memory, disk and CPU](#admission-memory-disk-and-cpu)) and the
  reservation write.
- **A busy lock.** While another run holds the lock, the runner tries again
  every 250 ms for at most 30 s, then refuses, naming the RUN_ID and PID the
  lock file records:

  ```text
  NOT RUN: the admission lock stayed busy for 30 s: run <RUN_ID> (PID <PID>) holds it
  another /ci run is being admitted; try again once its admission is done
  ```

  When the file names no run, the first line ends `an unknown run holds it`.
  Run `/ci` again once that run's admission is done.

Each admitted run writes a reservation, `<RUN_ID>-<PID>.json` beside the
lock, while it holds the lock. It is written whole (a temporary file, then a
rename), with these keys:

| Key | Value |
|---|---|
| `version` | `1` |
| `runId`, `pid` | the run's RUN_ID and PID |
| `shards` | N |
| `memoryBytes` | N × the ordinary per-shard memory cap + 2 GiB per dedicated Codex shard |
| `cpus` | 2 × N + 3 × the smaller of N and the run's burst-driver scripts |
| `kind` | `full` or `selective` |

- **Its lifetime.** A reservation lives until its run ends: the run removes
  it in its cleanup, whatever the outcome, or a later run's sweep removes it
  once its owner is dead. While its run is still building, admission counts
  it in full.
- **A bad reservation.** A reservation-named file that is not a regular
  file, cannot be read or parsed, is of another version or shape, or names
  an owner other than its file name's is bad. When its owner (from the file
  name) is dead, the sweep removes it; when its owner is alive, the run is
  refused as a failed reading naming the file.
- **Other files.** Files beside the lock that are not reservations are
  ignored and kept.
- **Owners.** An owner `<RUN_ID>-<PID>` is alive only when its PID is a live
  process whose command line holds an argument ending in `scripts/ci-run.ts`
  followed immediately by that RUN_ID. Every other owner is dead, a PID
  reused by another program or another `/ci` run included.

In every run that reaches admission, under the lock and before the readings,
the sweep removes what dead runs left behind, in this order:

1. containers labelled `cscb-ci=1` whose owner is dead, stopped or running
   (a running one is killed with SIGKILL first); a missing or malformed
   owner label counts as dead;
2. reservations whose owner is dead;
3. run-private tags whose owner is dead;
4. untagged images whose owner label names a dead owner, such as a pinned
   image left untagged after a `retag` fault; a malformed owner label counts
   as dead.

It removes images only the way a run's own cleanup does, never by ID or
digest and never forced. [The run's images and tags](#the-runs-images-and-tags)
gives the tag shape, the owner label and how the images are removed.

The sweep never touches:

- anything whose owner is alive;
- any `cscb-live=1` container, or any container without `cscb-ci=1`;
- any other tag shape, such as `cscb-ci:latest`, `cscb-ci-base:v23`,
  `cscb-ci-live:v2` or a lane tag like `cscb-ci-l5:m5`;
- an image that still has a tag, or an image with no owner label;
- any file beside the lock but a dead owner's reservation;
- the run directories of swept runs, which are kept.

A listing or removal that fails is written to the runner log and listed among
the run's cleanup failures; a failed listing skips only its own step. The
sweep never refuses the run, and a later run's sweep tries again. So a runner
that was killed, or lost at a VM reboot, needs no clean-up by hand: the next
`/ci` run to reach admission removes its containers, reservation, tags and
untagged images.

### The per-shard memory cap and out-of-memory kills

Every shard container runs under one memory cap, and the run records each
shard's anon peak and its out-of-memory status.

The cap changes only by hand. Every full run records a cap line, but only two
kinds of run are a source for a new cap, and after delivery only a default
full run (`/ci` with no arguments) with an out-of-memory kill is a reason to
raise it.

**The cap.** `SHARD_MEMORY_CAP_BYTES` in `scripts/ci-run.ts` is the ordinary
cap, initially 2 GiB and at least `MIN_SHARD_MEMORY_CAP_BYTES`. A dedicated
Codex shard adds `CODEX_EXTRA_MEMORY_BYTES` (2 GiB), currently giving 4 GiB.
Both memory and memory-swap limits and admission reservations use the actual
shard cap. Cap reports and OOM accounting use the source shard's actual cap;
without a source the report uses the largest scheduled cap.

**Anon peaks.** A shard's anon peak is the highest `anon` across its 30 s
samples and its final reading (see [Shard containers](#shard-containers)),
with the page cache (`file`) of the reading that gave it recorded beside it.

| Mark | When | The peak |
|---|---|---|
| none (complete) | the final reading read `memory.stat` | the highest over the samples and the final reading |
| `partial` | a sample read `anon`, but the final reading could not read `memory.stat` or the shard has no final reading | the highest sample |
| `unknown` | no reading of the shard read `anon` | none |

A shard's peak PIDs is the highest PID count across its samples.

**Page cache does not count.** Page cache normally fills a container up to
its limit, and the kernel reclaims it as the container needs memory. So a
shard that reaches the cap without an out-of-memory kill has not failed, and
page cache can never raise the cap.

**The rule.** Over a run's shards, in whole bytes:

1. Take the highest counted anon peak. A `partial` peak counts; an `unknown`
   one does not. A shard killed for out of memory counts as the higher of the
   cap the run used and its recorded peak (the cap used, when its peak is
   `unknown`).
2. Add 1 GiB (`CAP_MARGIN_BYTES`).
3. Round up to a multiple of 0.5 GiB (`CAP_ROUNDING_STEP_BYTES`); a sum
   already on a multiple stays.
4. Take at least 2 GiB.

| Highest counted peak | Cap |
|---|---|
| 0.40 GiB | 2.0 GiB |
| 0.83 GiB | 2.0 GiB |
| 1.50 GiB | 2.5 GiB |
| 1.51 GiB | 3.0 GiB |
| a kill at a 2.0 GiB cap, recorded peak 1.2 GiB (counts as 2.0 GiB) | 3.0 GiB |

The 1 GiB margin covers what the peak misses: samples are 30 s apart, so a
short spike between them is not seen, and memory that is neither anon nor
reclaimable page cache is not in the peak.

**The cap line.** Every full run's summary holds it, and so does a full
PASS's timing summary; a selective run has none. It takes one of three forms,
then its suffix:

| Form | When | Line |
|---|---|---|
| Full | the peak came from a shard not killed for out of memory | `cap from measured anon peak: <peak> GiB in shard-<k> (page cache <f> GiB) + 1 GiB margin → <cap> GiB; current cap <c> GiB` |
| Kill | the peak came from a killed shard | `cap from measured anon peak: <peak> GiB in shard-<k> (killed for out of memory at the cap) + 1 GiB margin → <cap> GiB; current cap <c> GiB` |
| Unknown | no anon memory was read and no shard was killed | `cap from measured anon peak: unknown, no shard's anon memory was read; current cap <c> GiB` |

- peak and f are rounded up to two decimal places; cap and c are given to
  one. c is the cap the run used.
- shard-k is the shard the peak came from, the lowest number on a tie.
- In the kill form, peak is the killed shard's counted value, the higher of
  the cap used and its recorded peak, not the recorded peak alone.
- When the page cache of the reading that gave the peak could not be read,
  the full form shows `(page cache unknown)` in place of
  `(page cache <f> GiB)`.

For example, a kill in shard-2 of a default full run at a 2.0 GiB cap:

```text
cap from measured anon peak: 2.00 GiB in shard-2 (killed for out of memory at the cap) + 1 GiB margin → 3.0 GiB; current cap 2.0 GiB; source after out-of-memory kill in shard-2
```

**The suffix** says whether the run is a cap source:

| Suffix | Run |
|---|---|
| none | a default full run that passed with every anon peak complete: a source |
| `; source after out-of-memory kill in <shards>` | a default full run with any kill: a source, whatever else applies |
| `; not a valid cap source: <reasons>` | every other full run: informational, never a reason to change the cap |

The reasons are each of these that applies, in this order, separated by a
comma and a space: `not a default run`, `run did not pass`,
`partial anon peak (<shards>)`, `unknown anon peak (<shards>)`. `<shards>`
lists `shard-<k>` names in shard order, separated by a comma and a space.

**The delivery verification run** is the first default full run, on a
passing tree with no other CI run active, that admission starts with 5 or 6
shards. Nobody frees memory by hand for it, and a run started with fewer
shards is not used.

**How the cap changes.** Always by hand, each time as an ordinary committed
change to `SHARD_MEMORY_CAP_BYTES`:

- **At delivery, once.** It is set to the higher of the cap the delivery
  verification run's line gives (a line with no suffix) and the highest cap a
  kill raised earlier in verification. A verification run with a kill fails;
  the cap is raised from its line and verification restarts with a new
  delivery verification run. The cap is never recomputed from a later run.
- **Afterwards,** it is raised only to the cap given by the line of a default
  full run with a kill (the `; source after out-of-memory kill in` suffix).
- **A kill in any other run,** selective, `--shards`, `--shard-timeout` or
  `--inject`, fails that run, naming the shard, and leaves the cap as it is.
  Such a full run's suffix begins
  `; not a valid cap source: not a default run, run did not pass`, and adds
  any partial or unknown anon peak reasons that apply.

**Out-of-memory kills.** A shard had a kill when any of its readings, a 30 s
sample or the final one, shows `State.OOMKilled` true or an `oom_kill` count
above 0. Docker sets `State.OOMKilled` for any process in the container, as
the kill happens, so it serves both for a running container and for one that
exited on its own, after its end marker included.

In the final reading, one readable source showing no kill clears a shard that
no earlier reading showed killed. A shard with no final reading is judged
from its samples alone, and never gets the unreadable line.

| Line | When |
|---|---|
| `FAIL: <file name>: killed for out of memory in shard-<k>` | a kill, with a script in progress at the first reading that showed it |
| `FAIL: shard-<k>: killed for out of memory` | a kill with no script in progress at that reading, even if every script in the shard passed |
| `FAIL: shard-<k>: out-of-memory status unreadable` | the final reading could read neither source and no earlier reading showed a kill, even if the shard ended normally with every script passed |

A shard gets at most one of these lines, which takes the place of any other
end cause of that shard; its scripts' own results stay as recorded. This
holds in every kind of run: full, selective, `--shards 1`, `--shard-timeout`
and `--inject`.

Only a default full run's kill makes that run a cap source
(see the rule and suffix above). How these lines rank among a run's failures
is in [Verdict file format](../tests/README.md#verdict-file-format).

### Shard containers

Each shard runs its assigned scripts in its own container, started with set
limits and mounts, normally from the run's pinned test image, and its run
removes the container only after its final reading.

**Name, labels and image.** Shard k's container is
`cscb-ci-<RUN_ID>-<PID>-s<k>`. The RUN_ID and the runner's PID together make
the name unique to its run, so the shards of concurrent runs never share a
name. Its labels are `cscb-ci=1` and `cscb-ci-owner=<RUN_ID>-<PID>`; a
container also carries its image's labels, so it holds the owner label from
its image too.

A shard starts from the run's pinned image ID, never a tag, with
`--pull never`, so Docker never pulls. The one exception is the shard an
`image-drift:<k>` fault names: it starts from the drift image when that
image's build succeeded, and from the pinned ID when it did not (see
[The run's images and tags](#the-runs-images-and-tags), and the fault in
[`tests/README.md`](../tests/README.md#fault-injection)).

**Limits.** Every shard's `docker run` sets:

| Flag | Value | Why |
|---|---|---|
| `--memory` | The per-shard memory cap, in bytes | Each shard is held to the cap admission counted it at (see [The per-shard memory cap and out-of-memory kills](#the-per-shard-memory-cap-and-out-of-memory-kills) for its value and rules) |
| `--memory-swap` | The same as `--memory` | No swap above the cap: past it the kernel kills a process inside the container instead of swapping |
| `--pids-limit` | `2048` | Stops a fork or spawn loop inside one shard long before it reaches the host |
| `--cpus` | `2`, or `5` for a burst-driver shard | The CPUs admission reserves per shard (see [Admission: memory, disk and CPU](#admission-memory-disk-and-cpu) for the CPU budget) |

**Isolation.** A shard is on the default network only. No list sets
`--network`, `--privileged`, or a PID, IPC or network namespace shared with
the host or another container. No list sets `--rm` either: a shard never
removes itself, and only the runner removes it, after its final reading.

#### Burst-driver shards

A shard holding test-44 or any strict/open membership-load group keeps the
burst load driver, the test's own load generator, off the CPU quota of the
server it measures. `BURST_DRIVER_SCRIPTS` in `scripts/ci-run.ts` recognizes
the thread-burst and membership-load filename families, including suffixed
membership groups; see the canonical [suite inventory](../tests/README.md#layout).
Recovery groups, ACK-only test-31 and model scripts do not use this driver.

Test-31 uses the exclusive performance guard and runs last in the scheduler
kit's `--exclusive` timing batch. A local burst-driver shard's `docker run` adds
four things to an ordinary shard's:

| Flag | Why |
|---|---|
| `--cpus 5` | The server alone keeps 2 CPUs; the driver takes 0.9, the harness 1 and 1.1 is headroom |
| `--cgroupns private` | The cgroup the shard sees, and may write, is its own, whatever the daemon's default namespace mode |
| `--security-opt writable-cgroups=true` | The entrypoint can make CPU groups inside the container's own cgroup, with no added capability |
| `--init` | Docker's init is PID 1, so the container's main process stays in the container's cgroup, where the runner reads its memory and PIDs |

The Docker daemon must support `writable-cgroups` (Docker 29 does); one that
does not refuses the `docker run`, and the shard fails to start. Ordinary
shards keep the read-only cgroup.

`docker/entrypoint.sh` refuses, and the shard fails, unless its cgroup view is
the container's own: the entrypoint at its namespace's root (`0::/`), listed in
the mount root's `cgroup.procs`. It then splits the container's cgroup with
the threaded `cpu` controller:

- Only the CSCB tree runs in `shard/server` at `cpu.max` 200000/100000:
  the start CLI, daemon and direct product children. The entrypoint starts
  the fixed `server-start.sh` broker there, so the server's 2-CPU quota is
  the server's alone.
- `shard/harness`, at 1 CPU, holds the runner, scripts and helpers, Slack
  stub, scenario tmux server, persona stubs and their MCP children. Before
  each brokered CSCB start, the harness starts or verifies its real tmux
  server on the scenario socket, with `exit-empty` off so it survives empty
  sessions across stop/restart. It records PID/start identity/socket for
  placement checks and cleanup, which also reaps an empty owned server;
  agent-director still owns agent rows, launches and state.
- The driver's launcher, `tests/integration/fixtures/burst-driver.sh --serve`,
  is born in `shard/driver`, at 0.9 CPU, and runs as testuser. A
  test's `burst-driver.sh` passes it each driver run, which starts there, so
  nothing migrates. A request names a record path, one of the
  `sr8-evidence.ts` commands (`burst`, `fault-burst`, `fault-recover`,
  `member-cpu`) with its arguments, and at most six environment fields:
  `SCENARIO_ROOT`, `SR8_PHASE_CPU_FILE`, `SR8_PHASE_CPU_PIDS`,
  `SR8_PROFILE_DIR`, `CSCB_TEST_DIAGNOSTICS` and `SR8_MEMBER_CPU`.

  The launcher refuses anything else with status 64 and starts nothing.
  It runs the image's root-owned `/usr/local/bin/bun` on the fixtures'
  `sr8-evidence.ts` itself, with the arguments unevaluated, from `/`, with
  its own `PATH`, `HOME=/` and no Bun options.

  No program, search path,
  preload, `bunfig.toml`, `.env` file or other loader setting comes from the
  caller. It serves only while that Bun, the fixtures directory and
  `sr8-evidence.ts` are root-owned and writable by no one else.

  Like the server, the driver imports the installed package under test,
  which test-1 installs as testuser. The launcher limits what a request can
  start, not what testuser's own files hold.

  The optional `member-cpu` sampler uses a separate
  `<OUT>/member-cpu-cgroup` record, leaving the burst's `driver-cpu` verdict
  input unchanged. With no launcher it runs in place; its summary reports
  both sampler and target cgroups (see [Optional test diagnostics](../tests/README.md#optional-test-diagnostics)).

  Each launcher request also records runner/script PIDs in the separate
  `<record>.harness` sidecar. The burst verdict uses
  `<OUT>/driver-cgroup.harness` alongside `<OUT>/driver-cgroup`.
- testuser, the server's UID, owns no cgroup file, so it cannot move any
  process into another group or change any limit. Only the entrypoint runs as
  root, and it creates the groups and places both launchers before it drops to
  testuser.
- The 1.1 CPU left is headroom above the three groups' combined 3.9 CPUs
  in the 5-CPU container. The entrypoint refuses a container quota below
  4.9 CPUs (less than 1 CPU of headroom, `SR8_CONTAINER_HEADROOM_CPUS`), and
  `driver-cpu` is `missing` for one; the server's quota stays exactly 2.

  Historically, with 0.1 CPU of headroom in the former two-group, 3-CPU
  container, the control probes recorded 5 ms and 1.1 s of container-level
  throttling under saturated loops. In b.9p6's SR-8 runs, the server's group
  sat runnable but not running for gaps of up to 313 ms: high `cpu.pressure`
  with no throttle in its own `cpu.stat`, the signature of a throttled
  ancestor; a Post Hold released 110 ms late fits that class. Throttling at
  an ancestor never shows in `shard/server/cpu.stat`.

**Server starts.** `tests/integration/fixtures/server-start.sh` is a
CI-image-only fixed-command broker, born in `shard/server` as testuser.
Its spool `/run/cscb-burst-driver-server` stays root-owned, with a
group-accessible request FIFO and testuser-owned jobs directory for IPC.

A request carries seven NUL-separated fields: `start`, scenario root, state
directory, dry-run flag, loopback Slack API URL, diagnostics flag and optional
profile directory. The broker validates canonical scenario paths, constructs
the environment and runs fixed Bun/CLI paths from `/test-repo`. Bun, the
broker, its directory and spool must pass the ownership/write-permission
trust checks.

The launcher keeps the start command, accepted inputs and environment fixed
so harness work does not enter `shard/server` by accident; callers cannot
choose the program, `PATH`, loader or environment. It grants no new privilege
and does not protect the product from a tampering caller: the CLI lives in
testuser-owned `/test-repo`, as on the direct `cscb start` path, and the
fail-closed placement check catches accidental contamination.

Existing profiling relays only the exact trusted `cpu-profile-preload.ts`
and a scenario-contained output directory. The broker relays stdout/stderr,
status and termination, and records the actual start CLI PID/start identity
in `cscb-processes`. Without its spool, ordinary shards and host starts keep
the original start path, environment and cwd, with no harness tmux pre-start.

The client traps TERM, INT and HUP during request setup, queuing signals
until the per-request signal FIFO opens and relaying them in delivery order
across that handoff and before/after CLI PID discovery. Submission continues after
an early interruption. The 6 s client deadline for interrupted submission
and output-reader cleanup starts when the client handles the first
interruption; a signal arriving during a foreground setup utility is handled
when that utility returns, so the deadline does not bound a stalled utility.

A request-setup failure removes the request and exits with the first handled
interruption's status, or 70 without an interruption; invalid profile inputs
exit 64. The broker's first relayed interruption starts its 5 s deadline
before KILL and reaping of an unresponsive CLI.

Both FIFO readers retain partial lines across read timeouts. The harness
bounds the broker client to 90 s, relays TERM on expiry and allows 10 s
before KILL; a timeout prints captured start output and a step-named FAIL.

Memory, PID and OOM figures stay the container's, as in any shard. While the
measured server runs, `driver-cpu` requires exact server/driver placement,
the server's 2-CPU quota, a finite driver quota and the harness's exact finite
1-CPU quota, plus sufficient common-ancestor headroom.

Recorded PID/start identities must match the live measured server and Slack
stub, with Slack in `shard/harness`. The collector rechecks recorded birth
identities after scanning and requires every live measured-server descendant
outside the recorded tmux/persona tree in `shard/server`.

From the harness after the burst, the script checks as the server's UID that
every guarded cgroup file on server, driver, ancestor and harness paths refuses
a write-only open; it writes nothing. The recorded live tmux PID/start/socket
must remain valid, with runner/script PIDs and all tmux descendants in
`shard/harness`.

Test 44 records its script-owned `stub-mcp-session.ts` fixtures as
`pid<TAB>start` rows in `${SCENARIO_ROOT}/harness-clients`, appending through
`_scenario_placement_identity clients`. Listed clients must stay live with
that start, but listing alone grants no out-of-tree exception.

Both the main validation and final recheck require fresh metadata proving a
live, non-zombie process with the recorded start, classified as
`stub-mcp-session.ts`, in `/shard/harness`, with current ancestry to a
still-valid recorded runner/script caller and outside the current measured
server tree. Any failed condition is `missing`, including exit, reuse or a
changed program with the same start identity.

Accepted clients still add to `harness_members`; non-qualifying clients cannot
fill a missing persona MCP. For a silent persona, a listed client may supply
MCP evidence only if both validations above also find its current ancestry
outside the owned tmux tree and its NUL-terminated argv after the interpreter
is exactly `${SCENARIO_ROOT}/bin/stub-mcp-session.ts ${SCENARIO_ROOT}/home/.claude/slack-mcp.json <dir>`,
with no extra arguments. `<dir>` must match a configured persona's
`working_directory` spelling exactly, without normalization or dependence on
client cwd; the association captured at the main scan must still match at
the final recheck.

Every configured persona still needs its stub in the tmux tree. A
tree/fixture collision or two qualifying listed clients for one directory
is `missing`; each directory requires exactly one MCP evidence source, from
the tree or a qualifying fixture. `persona_mcps` remains
tree-only, while `persona_fixture_mcps` counts qualifying fixture directories
and is 0 when the list is absent or none qualify.

`stop_clients` clears the list, and an absent file leaves other burst scripts
unchanged. Recognized live duplicates outside the tmux tree or harness fail
unless they pass the required listed-client validation above. Recorded
server/Slack/tmux and runner/script identities must remain live and unchanged
through the final check.

A non-required server child or harness/tmux helper is skipped only when it
genuinely exits between enumeration and a later read with no contradiction
already observed; a readable zombie counts as that helper's exit only with
the same recorded start identity. A helper observed in the wrong group or
with a changed start identity stays `missing` even if it then exits, in the
main loop, tmux-descendant loop and final persona-candidate revalidation.

Still-present unreadable candidates and loss of a required identity or a
persona's only stub/MCP remain `missing`. Unrelated processes may have
inaccessible cwd/command metadata when readable identity and group establish
that they are outside the measured trees.

Eleven placement fields follow the unchanged `limit=2 verdict=…` text:
`harness_cgroup`, `harness_cpus`, `runner_cgroup`, `script_cgroup`,
`tmux_cgroup`, `persona_stubs`, `persona_mcps`, `harness_members`,
`slack_cgroup`, `server_members` and `persona_fixture_mcps`.
This checks placement, quotas and permissions, not throttling or contention
outside the container (see [Thread Memory performance runs](../docs/testing-guide.md#thread-memory-performance-runs)).

**Mounts.** The runner uses `--mount type=bind,...` for host files and
directories, never `-v`, so Docker cannot create a missing source. Every
shard has these three binds from sources the runner made or validated.

| Source | Target | Mode |
|---|---|---|
| The run's tarball | `/tmp/package.tgz`, the path test-1 installs from | Read-only |
| The shard's subdirectory, `shard-<k>` in the run directory (created 0700 before any docker command) | `/test-results` | Read-write |
| The account's regular `performance.lock` file | `/run/cscb-ci-performance.lock` | Read-only; `flock` coordinates the shared inode without writing it |

`Dockerfile.test` precreates `/run/cscb-ci-performance.lock` as a regular-file
mount target. The runner still verifies the host file's read-only bind mount.

A dedicated Codex shard also requires the validated read-write login bind
at `/run/codex-login/auth.json` and the [exact scratch tmpfs](#codex-admission-login-and-scratch-lifecycle)
at `/tmp`. Ordinary shards get neither. The only other permitted extra
mount is a `leak:<k>,<j>` fault, shard k's subdirectory, read-only,
at `/leak-shard-<k>` in shard j (see
[`tests/README.md`](../tests/README.md#fault-injection)).

**Credentials.** The list includes only allowlisted names defined in the
final Docker child environment, by bare name only (`--env <NAME>`).
Unset names are omitted; explicitly empty values are retained when a key is
present. Without a selected key, all Claude variables are omitted. With CI
inputs, both the child environment and the argument list omit the unused
native Anthropic family; native translation happens inside the entrypoint.
The list also names bare
`CODEX_TEST_MODEL` and `CODEX_HOST_CONFIG_KEYS`. The model is replaced with
the run's admitted model (or empty without a lease); the names-only projection
is populated only for Codex shards and empty for ordinary shards. Neither
is a secret or an inherited override. No other variable reaches a shard,
and `GH_TOKEN` never does (see
[Credential env vars passed to the container](#credential-env-vars-passed-to-the-container)).

Each list is checked for secrets first, then written to the runner log as one
`docker run: <JSON>` line, then spawned. A list that passes `CI_ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY`
or `GH_TOKEN` as `NAME=value`, or holds a secret value anywhere, is never
logged or spawned, and its shard fails to start; the refusal names the
argument's place and the credential's name, never its value.

**Inspection.** Right after a shard starts, the runner reads its inspection
data: name, image ID, mounts, network, PID and IPC modes, the privileged
flag, the limits, the labels and the self-removal setting, never its
environment. A failed read is tried once more 1 s later; when that fails
too, the shard has no inspection data and keeps the error. A shard that never
started is not inspected and records `container never started`.

**The final reading.** Before the runner stops or removes a shard's
container, it takes one final reading of it:

| Part | Read from |
|---|---|
| `State.OOMKilled` | Docker's container state |
| The kill count | `oom_kill` in the container cgroup's `memory.events` |
| `anon` and `file` | The container cgroup's `memory.stat` |

A part that cannot be read is recorded `unreadable`, with one runner-log line
`shard-<k>: final reading: <what> unreadable: <error>`. The reading feeds the
shard's anon peak and out-of-memory status (see
[The per-shard memory cap and out-of-memory kills](#the-per-shard-memory-cap-and-out-of-memory-kills)).

**Retirement.** An end marker, wall-time limit, `kill:` fault, run stop
(watchdog, deadline or interrupt) or container exit ends a shard.
An **ordinary shard** follows this order.

1. Take one final reading.
2. Send SIGKILL if running, or if status is unreadable without a known exit.
3. Attempt to save Docker logs as `docker.log` in the shard directory.
4. Request removal without force, even after a logged kill or save failure.

The runner ignores SIGTERM, so the host skips it even with Docker's init
as PID 1. An end marker in `result.txt` at the limit takes precedence over
a timeout.

A **dedicated Codex shard** needs both `done` and a running container at
the final reading. The host [seals the login session](../scripts/ci-run.ts)
before SIGKILL. An exit before sealing fails the handoff even after `done`,
can suppress `docker.log` and may leave only checked script status.

[Release](#codex-admission-login-and-scratch-lifecycle) requires successful
retirement, the host postcheck and clean scans. For cleanup the runner may
retry forced removal only on a verified survivor it owns, then checks absence.
That retry cannot turn a failed retirement into a pass.

**Why shards stay running after their end marker.** A container's cgroup,
and with it the kill count and `anon`, exists only while the container runs;
`State.OOMKilled` lasts until it is removed. So a shard that wrote its end
marker is left running until its final reading: at the run's next 30 s
sample at the latest, sooner when a 1 s fault poll or its limit timer finds
the marker. The cost is up to 30 s of wall time per shard.

**Ordinary shard edge cases.**

- **Exited on its own.** Its cgroup is gone, so its reading takes what can
  still be read, normally `State.OOMKilled`; the cgroup parts are
  `unreadable`. It gets no SIGKILL.
- **Never created.** A shard whose container was never created, or not yet
  created when a run-level stop came, has no final reading and no docker
  operation; its `container failed to start` line, or the stop, stands.
- **Name in use.** Docker refuses the `docker run` because another container
  holds the name. The shard fails to start, this run created no container
  for it, and the collision is recorded.
- **Created but never started.** A failed `docker run` that left a container
  of this run (found by one inspect by name, through the owner label) is
  retired like any other: its reading has `State.OOMKilled` and unreadable
  cgroup parts, then no SIGKILL, `docker.log`, removal. When Docker knows no
  such container at its reading, the runner logs
  `shard-<k>: its container failed to start and Docker knows no container <name>: no final reading and nothing to retire`.
- **Gone at retirement.** A started shard whose container Docker no longer
  knows keeps an all-`unreadable` reading; its log save and removal count as
  already done.
- **Removal fails.** The runner logs
  `removing container <name> (<id>) failed: <error>`, where ` (<id>)` appears
  only when the container has an ID (a created-but-never-started container
  may have none), and the line is listed among the run's cleanup failures.

The only removal without a final reading is a later run's sweep, which
removes the containers of a run whose runner died (see
[The admission lock, reservations and the sweep](#the-admission-lock-reservations-and-the-sweep)).

### The run's images and tags

Each admitted run builds its own test image, marks it with its owner label and
a run-private tag, and at its end removes the tags it made and its own untagged
images.

- **Run-private tags.** A run's tags have the shape
  `cscb-ci-run:<RUN_ID>-<PID>-<role>`, and no other tag shape is run-private:

  | Role | Tag | Image | Built for |
  |---|---|---|---|
  | `test` | `cscb-ci-run:<RUN_ID>-<PID>-test` | The run's test image, the pinned image | Every run that reaches the build |
  | `drift` | `cscb-ci-run:<RUN_ID>-<PID>-drift` | The drift image | A run with the `image-drift` fault |
  | `retag` | `cscb-ci-run:<RUN_ID>-<PID>-retag` | The retag image | A run with the `retag` fault |

  The test image is tagged only `-test`. The `retag` fault moves `-test` onto
  the retag image once every shard's start has been tried, which leaves the
  pinned image untagged.
- **The owner label.** Each of the run's images carries
  `cscb-ci-owner=<RUN_ID>-<PID>`. It is a label, not a tag: it changes no
  layer and no file, but it gives the run's build an image ID of its own, so
  no build without that exact label (a lane's image of the same tree, another
  run's test image) has the pinned ID. The drift and retag images keep the
  owner label and add the fault label, `cscb-ci-fault=drift` or
  `cscb-ci-fault=retag`.
- **Pinning.** After admission, the runner builds the test image once, from
  `docker/Dockerfile.test` with the worktree as context, its output in the
  runner log, and pins it by the ID that build printed, never by a tag
  lookup. It uses the classic `writing image` ID when present; otherwise the
  exported manifest-list digest, or the ordinary manifest digest when no list
  is exported. Config and attestation export lines are ignored. Shards start
  from the pinned ID (the `image-drift` fault's shard
  from the drift image), so a build or retag from any worktree meanwhile
  cannot change their image. The drift and retag images are built `FROM`
  the run's `-test` tag, since BuildKit does not accept an
  image ID there; the runner checks that the tag names the pinned ID before
  and after each of those builds.
- **Read-back.** Before any shard starts, the runner reads the script list,
  each script's prerequisite line and the duration table back from the pinned
  image without starting a container. It creates one container,
  `cscb-ci-<RUN_ID>-<PID>-read`, labelled `cscb-ci=1` and with the owner
  label, never starts it, copies `/tests` out of it into memory and removes it
  by name. A script list or prerequisite line that differs from the
  worktree's refuses the run, naming each difference; a read-back that fails
  outright is `NOT RUN: test image read-back failed: <error>`. A missing
  duration table is no failure.

#### Image cleanup

After the run's containers are gone, whatever the outcome, a refusal
included, cleanup:

1. removes the tags the run made, each by its name, in the order `-drift`,
   `-retag`, `-test`; a tag already gone is no failure;
2. lists the run's own untagged images, those with its exact owner label:

   ```sh
   docker image ls --no-trunc --quiet --filter dangling=true --filter "label=cscb-ci-owner=<RUN_ID>-<PID>"
   ```

3. only when that listing found one, prunes them:

   ```sh
   docker image prune --force --filter "label=cscb-ci-owner=<RUN_ID>-<PID>"
   ```

Removing the tags normally deletes the run's images, so the listing finds
nothing and no prune is made. Normally only after `retag` fired does it find
the pinned image that the moved tag left untagged. The prune's `--force` only
skips its confirmation prompt.

- **The prune retry.** Docker runs one image prune at a time. A prune refused
  with `a prune operation is already running` is tried 3 times more, 1 s
  apart (`PRUNE_RETRIES`, `PRUNE_RETRY_INTERVAL_MS` in `scripts/ci-run.ts`),
  and fails only when its last try is refused too.
- **No build, no removal.** A run that started no test, drift or retag build
  lists nothing and prunes nothing, so it removes no image. Every refusal
  before the build is such a run; the base build does not count.
- **Failures.** A removal or listing that fails is written to the runner log
  and listed among the run's cleanup failures (`cleanupFailures` in
  `results.json`, and the summary); a failed listing makes no prune. A
  failure never changes the verdict or a refusal. A later run's sweep removes
  the leftovers once their owner is dead.

The sweep removes dead runs' run-private tags and owner-labelled untagged
images the same way: tags by their names, untagged images only through a
prune filtered on one dead owner's exact label, after a listing that found
one. Its order and scope are in
[The admission lock, reservations and the sweep](#the-admission-lock-reservations-and-the-sweep).

#### What is never removed

No image is ever removed by its ID or digest, and no removal is forced. The
only image removals are a tag removal naming one run-private tag and a prune
filtered on one exact owner label. Docker deletes an image only when its last
tag goes and no container, even a stopped one, uses it.

Cleanup and the sweep never touch:

- `cscb-ci:latest`, the base tag (the one `docker/Dockerfile.test`'s `FROM`
  line names) or `cscb-ci-live:v2`;
- lane tags, such as `cscb-ci-l5:m5`, or the `cscb-ci-warm:*` tags of
  [Verifying warm-cache parity](#verifying-warm-cache-parity);
- any image that still has a tag, any image without an owner label, a live
  owner's tags, and, for cleanup, any other owner's;
- an image that a foreign tag or a container holds, even one that shares the
  pinned ID: removing the run's tag leaves the image and the foreign tag in
  place.

#### When an image build fails

| Line | Means |
|---|---|
| `FAIL: image build: base image build failed (exit <code>)` | `scripts/ci-base-build.sh` exited non-zero: 1 after one of its own `non-runnable:` lines, otherwise the base build's own status |
| `FAIL: image build: test image build failed (exit <code>)` | The test image's build failed; its output is in the runner log |

A build that a stop ended gets neither line.

The base-build step runs only when the runner's check before the admission
lock found the base missing (its checks are in
[How the base gets the release](#how-the-base-gets-the-release)) and a check
just before the step still finds it missing; a base another run built
meanwhile is used as it is. A re-check that fails is logged, and the step
runs anyway; its own build answers for the base.

The runner uses `--progress=quiet`. For missing build diagnostics, follow
[The base build's GitHub token](#the-base-builds-github-token).

#### Interrupted base builds

A base build that a stop ended can leave its build context behind: a
`cscb-ci-ad-install-*` directory in the system temp directory (`$TMPDIR`,
else `/tmp`). Before removing it, confirm that no base build is running,
verify ownership and the physical path, and check that the directory holds
only the disposable installer.

## The AD release gate

`scripts/ad-gate/` is agent-director's release gate: a shipped CSCB
release's no-model integration scripts and a permission filter regression,
run against an AD release candidate on the job scheduler. AD's release runs
it through the repo skill `.claude/skills/ad-gate/SKILL.md`, which has the
command line, the run procedure, the exit codes and the output layout. The
kit is development-only; none of it is in the npm package.

| File | What it does |
|---|---|
| `scripts/ad-gate/ad-gate.ts` | The driver: prepares each AD role's context, plans the shards, submits one job per shard, waits, collects each job's evidence, judges it, and writes `verdict.json` and `report.md` |
| `scripts/ad-gate/prepare.sh` | Fetches one context's inputs into its `inputs/` directory and writes `inputs/manifest.json` |
| `docker/ubuntu-apt-install.sh` | Shared bounded apt helper staged at the context root; part of kit provenance and stale-context checks |
| `scripts/ad-gate/template/Dockerfile` | The job image (see [The job image](#the-job-image)) |
| `scripts/ad-gate/template/entry.sh` | The job's entry point: the filter regression, then the tag's `tests/runner.sh` on the shard's scripts, then the lines the driver reads |
| `scripts/ad-gate/template/filter-regression.ts`, `perm-stub-claude.sh` | The permission filter regression and its stub `claude`: a real candidate row held in a fallen-back permission request past the default 30 s must still be listed by the shipped CSCB's prompt query |
| `scripts/ad-gate/template/filter-setup.ts` | Sets up the filter row through the pinned client's resolved binary with `--delivery busy_send` at AD 0.19.0 or later, or through that client below 0.19.0; staged and hashed with the other template files |
| `scripts/ad-gate/template/patch-client-check.py` | Adapts the tag's `ad-client-check.sh` to the candidate binary beside CSCB's own pinned client, with its version tests taking X.Y.Z or a published X.Y.Z-rc.N and no candidate overlay |
| `scripts/ad-gate/template/patch-gate-fixtures.py` | Applies the reviewed fixture diffs to copied tests by content and requires the pause-key postcheck |
| `scripts/ad-gate/template/patch-runtime-check.py` | Moves the copied tests' `check_ad_runtime` ordinary-record version test to X.Y.Z or a published X.Y.Z-rc.N, by content, leaving its overlay branch as shipped |
| `scripts/ad-gate/template/cscb-tests-by9b.diff`, `cscb-tests-bqzj.diff` | Reviewed stub pause-key and get-many fixture fixes, restricted to the three files named under [The job image](#the-job-image) |

- **The scripts.** Every `tests/integration/test-*.sh` at the release's tag
  `v<X.Y.Z>`, except the `-fmk-real-` scripts, which need a model key, and
  test-13, whose switch-over remains outside the gate's reviewed set.
  The image applies only the reviewed fixture adaptations below to its copied
  tests; unsupported fixture content fails the build. The tag's own `tests/runner.sh`
  and `docker/entrypoint.sh` run them against that version's npm package and
  the candidate binary.
- **The roles.** The candidate always; the reference, an earlier AD release,
  only for candidate failures. Each role has its own context; one template
  serves both.
- **The releases.** npm's `latest` CSCB by default; `--cscb-version` names
  others. Ordinary candidate shards across releases run together as scheduler
  slots allow; exclusive timing batches share one slot across every release and both
  candidate/reference roles. Each release is judged when its own candidate
  jobs end; if it needs a reference, that reference is prepared then and
  submitted under the same timing-slot rule while other releases keep running.

### One scheduler job per shard

Shards are separate scheduler jobs, one container each, never shards inside
one job:

- **Whole-container cleanup.** After each script, `tests/runner.sh`
  (`collect_survivors`, `verified_cleanup`) scans every process in its
  container and kills each one that is not its own recorded infrastructure
  or its daemon. A second runner in the same container would have its
  scripts and daemon killed.
- **Fixed HOME and ports.** The runner and `docker/entrypoint.sh` use one
  HOME, `/home/testuser`, with one `server.pid` path, and the scripts share
  fixed ports (the MCP server's `127.0.0.1:3100`). Two shards in one
  container would collide on both.
- **No way around them.** The tag's runner and isolation rules stay unchanged
  by the reviewed fixture adaptations, and the scheduler offers no PID or
  mount namespace option.
- **The 8-CPU job cap.** One job gets at most 8 CPUs; six concurrent
  ordinary 2-CPU shards use 12 across their jobs.

So each shard is its own job from the role's one context, as each `/ci`
shard is its own container, and the driver merges the jobs' evidence into
one verdict.

### Planning

- The driver plans with `/ci`'s planner (`parsePrerequisiteLines`,
  `checkPrerequisiteHeaders`, `schedulingUnits`, `parseDurationTable` and
  `assignShards` from `scripts/ci-run.ts`) over the tag's own
  `tests/integration` headers and `tests/ci-durations.tsv`. Entries in a
  `--durations` table win, entry by entry.
- Every shard runs test-1 first. A prerequisite unit goes whole into one
  shard, so test-2 and test-3 stay together; test-42 and test-43 need only
  test-1. Shared prerequisites and their selected dependents stay in that unit;
  no script other than test-1 is duplicated across shards.
- Network classification uses the explicit reviewed script-number set
  `NETWORK_SCRIPT_NUMBERS = {20, 75}`: test-20 downloads historical AD assets
  from GitHub; test-75 downloads published packages from npm and AD assets
  from GitHub at run time. This applies to every tag by number, regardless of
  filename slug or whether an older script body downloads anything.

  All units containing either number share one dedicated `--network on`
  shard, with test-1 first. Every other shard, including the timing batch,
  uses `--network off`.

  A unit that also contains timing work is refused;
  an excluded script reached through prerequisites is refused too. Test-13
  remains excluded. Candidate and reference subsets use the same rules.
- Shard numbers run from offline ordinary assignments, to the online shard
  when present, to the timing batch when present. Ordinary units go longest
  first into the ordinary shard with the smallest total; online scripts run
  in canonical order. The same inputs give the same plan.
- `--shards N` sets the requested count, from 1 to 6. Each present online
  shard and timing batch reserves one of N. With O offline ordinary units,
  W online shards (0 or 1) and T timing batches (0 or 1), the ordinary count
  is `min(O, max(1, N-W-T))` when O is positive, otherwise zero.

  With all three classes, N=1 or 2 needs three jobs; N=4 gives two ordinary
  jobs, one online job and one timing job when enough ordinary units exist.
  Online-only work uses one job for any N; test-1 alone uses one offline job.

  Without an override, after preparing
  every candidate and just before submission, the driver reads
  `jobsched list --json --limit 1` once. Free slots are
  `max(0, active_slots_limit − active_slots_used − queued)`: queued jobs
  take slots first because the scheduler is FIFO.
- `fastestShardCount` compares 4–6 shards per release, choosing fewer jobs
  on a tie. It counts unique ordinary, online and timing script work, with
  test-1 bootstrap counted once: in timing when present, otherwise online,
  otherwise ordinary.

  Timing work is summed across releases into one reserved slot. Balanced
  ordinary shards and each release's fixed online job share the remaining
  slots; extra shards do not divide online work. With one effective free slot,
  all work runs serially; with more, the estimate is the greater of timing
  and non-exclusive completion, never less than the summed timing work.

  This is an approximate script-time estimate: it excludes builds, repeated
  shard bootstraps, filter overhead, queueing and reference work. It balances
  ordinary pieces rather than simulating indivisible prerequisite units,
  their count cap or scheduler dispatch.
- The choice, slot reading and estimate go in `state.json`'s `shardChoice`,
  the log and `report.md`; `estimate.timingSeconds`, when present, records
  summed serialized timing work, and `estimate.networkSeconds` records summed
  fixed online work (omitted when zero). The choice text includes fixed online
  work and non-exclusive rounds when it exists.

  `--resume` reuses a recorded choice without
  rereading slots. A dry run reads and prints the choice without recording
  it, so a real `--resume` after it reads slots again at submission.
- One exclusive 5-CPU timing batch per release/role runs test-1, bursts in
  canonical order, then test-31 last. Timing classification follows the
  workload even when the historical manifest has no driver split. This
  reserves one requested shard and always has network off.

  ACK-only runs use one exclusive 5-CPU job.
- Before any candidate submission, the driver checks every timing candidate's
  complete archived `tests/runner.sh` against the frozen
  [`REVIEWED_TIMING_RUNNER_SHA256` list](../scripts/ad-gate/ad-gate.ts).
  It checks timing references before their submissions. Ordinary-only
  selections need no timing qualification.

  The two accepted SHA-256 digests cover the runner shipped in v0.19.2–v0.19.5
  and the 0.20 runner. Missing, non-regular, unreadable or unknown runners
  fail before submission with `unsupported test-31 ACK batch`, the CSCB
  version and the observed hash (`unavailable` if no hash can be read).

  [Gate tests](../tests/ad-gate.test.ts) pin both implementations independently.
  Review the entire runner before adding a changed digest, even if the
  cleanup and lock code matches. Never patch an archived runner or split
  ACK into another job.
- The filter regression runs in exactly one candidate shard: the one with
  the smallest expected total, the lowest k on a tie; the online shard is eligible.
- A subset (a reference run, or `--only`) plans the named scripts, their
  prerequisites and test-1; it does not add unselected bursts or ACK. Reference
  subsets use `--shards` when given,
  otherwise up to six shards, and have no filter regression.
- Each plan records `network: "on"` or `"off"` per shard and is checked for
  coverage and valid network assignments before submission and when the
  evidence is judged. Refusal messages and recovery are in the
  [gate skill](../.claude/skills/ad-gate/SKILL.md#after-preparesh).

### The filter setup

The regression uses CSCB's shipped, pinned client for binary discovery,
observations and cleanup. For AD 0.19.0 or later, `filter-setup.ts` spawns
through that client's absolute `binaryPath` with `--delivery busy_send`,
so setup also works with older clients that omit delivery when serializing.
Below 0.19.0 it uses the client's `spawn` without delivery. The binary's
version must be X.Y.Z or a published X.Y.Z-rc.N, which counts as its
release X.Y.Z here.

The binary call inherits only `entry.sh`'s isolated filter environment. It
has a 30-second timeout and a 1 MiB output bound, requires exit 0 and a JSON
object with a nonempty `instance_id`, and never retries or switches paths.
All get/list/kill/close calls remain on the pinned client.

Setup failures appear as `FILTER-REGRESSION FAIL: setup: Error: <message>`;
the adapter never includes captured child output or environment in them.
Without a returned ID, teardown of the isolated job cleans up any launch.

| Condition | Message |
|---|---|
| Invalid binary version | `filter setup: candidate binary version must be X.Y.Z or X.Y.Z-rc.N` |
| Invalid timeout override | `filter setup: spawn timeout must be a positive safe integer` |
| Missing or relative resolved binary path | `filter setup: resolved binary path must be absolute` |
| Timeout | `filter setup: binary spawn timed out` |
| Output exceeds the bound | `filter setup: binary spawn output exceeded its limit` |
| Child cannot start | `filter setup: binary spawn could not start` |
| No exit status | `filter setup: binary spawn terminated without an exit code` |
| Nonzero exit | `filter setup: binary spawn exited with status <N>` |
| Invalid JSON | `filter setup: binary spawn returned invalid JSON` |
| Missing, empty or invalid ID on either path | `filter setup: spawn returned no nonempty instance_id` |
| Client spawn rejects | `filter setup: client spawn failed` |

### The job image

The template's `Dockerfile` mirrors the `/ci` image at the tag
(`docker/Dockerfile.test.base` and `docker/Dockerfile.test`), except:

- **Reviewed fixture adaptations.** In both AD roles, immediately after copying
  the tagged tests to `/tests`, `patch-gate-fixtures.py` applies only the
  checked-in b.y9b/b.qzj diffs to `tests/integration/fixtures/stub-claude.sh`,
  `tests/integration/fixtures/displayed-states.ts` and
  `tests/integration/test-14-fmk-kill-fails.sh`. This and the runtime check
  adaptation below are the only reviewed exceptions to the archived-test
  patch ban; the input archive, package, client pin and timing runner remain
  unchanged.

  Both complete diffs are preflighted before either is written. Forward-only
  applicability means apply; reverse-only means already present; neither or
  both means refuse. Content selects the action, not the version label;
  unknown, incomplete or conflicting forms fail the image build.

  Reverse checks verify the resolved patches, then a mandatory source
  postcheck verifies the stub's ISIG-off reader, C-u/C-c composer clearing
  and CSI-u Enter submission through `handle_line`, even when both patches
  were already present. Missing or ambiguous handlers fail the build;
  comments cannot satisfy the check. Never patch the timing runner or split
  ACK into another job.
- **Runtime check version form.** Right after those adaptations,
  `patch-runtime-check.py` adapts `check_ad_runtime` in the copied
  `tests/integration/lib/scenario.sh`. The gate's `release.json` names the
  candidate's own version with no `candidate_overlay`, and the tag's check
  takes only a plain version for such a record, so every scenario that
  installs AD would refuse an rc candidate. The adaptation moves that one
  test to X.Y.Z or a published X.Y.Z-rc.N: v0.18.2 to v0.18.7's inline test
  gets a `version_re` on that pattern, and v0.19.0 to v0.19.5's plain
  `version_re` moves to it. The overlay branch, the commit, digest and
  version-probe checks are unchanged. A tag with no `check_ad_runtime`
  (v0.18.0, v0.18.1) or one already on the pattern is left as it is; any
  other form fails the image build before the file is written.
- The candidate's binary, admin tool and `install.sh` take
  `/opt/agent-director`'s paths, and its `release.json` names them beside
  CSCB's own pinned client. The build fails unless the binary reports the
  manifest's expected version and, when the manifest records a commit, a
  commit starting with it; the admin tool reports the same version; and the
  installed files match the manifest's digests.
- There is no native Claude Code or Codex. The 0.10.0 fixtures and the
  0.17.0 legacy fixture come from `inputs/`, the latter checked against the
  pins of v0.18.2's base Dockerfile.
- The earlier-CSCB downgrade fixture (test-47's; the base's real-agent
  test-40 is never gated) is the release the
  tag's `docker/Dockerfile.test.base` pins: `prepare.sh` reads its
  `CSCB_DOWNGRADE_VERSION`, `CSCB_DOWNGRADE_SHA256` and `release.json`
  publication time from the tag (`git cat-file`, as it reads the tag's
  tests), packs that release into `inputs/fixtures/downgrade/`, and fails
  unless the tarball matches the pinned SHA-256 and names that version. A
  tag with no single pin (any tag before v0.17.0) fails `prepare.sh`.
  `inputs/manifest.json` records it as `cscb_downgrade` (`version`,
  `tarball_sha256`, `published`); the image installs it at
  `/opt/claude-slack-channel-bots-<version>/` with the base image's
  `release.json`, checked again against the manifest. For v0.19.x that is
  0.18.0; v0.17.0 to v0.18.7 pin 0.16.1.
- `/test-repo` is pre-installed from the same package tarball, so test-1's
  install resolves offline.
- test-47's install of the downgrade fixture is warmed and proved offline.
  test-47 installs it with no lockfile (a `file:` dependency in a fresh
  directory, `bun install --ignore-scripts`, as `testuser` with HOME
  `/home/testuser`), so bun needs the registry's metadata for the fixture's
  dependencies. The build runs that install online as the same user and
  HOME, filling `testuser`'s bun cache, then sets `testuser`'s global
  `~/.bunfig.toml` to `[install] prefer = "offline"`: bun otherwise
  fetches cached metadata older than the registry's max-age (minutes) again
  and, with no network, fails. The build's offline proofs run on fresh
  metadata and pass without that setting, so it first writes an invalid
  `prefer` there and fails unless `testuser`'s `bun install` then fails
  with bun's `Invalid prefer setting` error, which shows bun reads that
  file; the log line is `bun, run as testuser, reads
  /home/testuser/.bunfig.toml (an invalid prefer there failed its install
  with: error: Invalid prefer setting, must be one of online or offline)`.
  The build then fails unless, from that cache, `bun install --offline`
  installs it; with `HTTP_PROXY`, `HTTPS_PROXY` and their lower-case forms
  at a closed port (127.0.0.1:9) and `NO_PROXY` empty, an install with an
  empty cache fails on `ConnectionRefused` (the
  block holds); and test-47's exact install under that block installs the
  fixture's version with the online install's `bun.lock` byte for byte. Its
  last build log line is `CSCB <version> downgrade fixture: test-47's
  install warmed in testuser's bun cache and proved offline (--offline, and
  with the network blocked)`. The setting only lets an install that would
  otherwise need the network use the cache, which a job without network
  could never reach.
- The build uses the network only for apt, bun, node, cozempic and the two
  warming installs (test-1's and test-47's). At run time, only the dedicated
  test-20/75 unit shard has network access; every other shard stays offline.
  No job receives a secret, and the driver passes no `ANTHROPIC_*` or
  `CI_ANTHROPIC_*` variable to any child.
- It writes the [image marker](#image-marker), so the tag's runner and
  scripts run there.

### Resources and wall time

Each shard is one job:

```text
jobsched submit --context <ctx> --name adg-<cscb version>-<cand|ref>-s<k> --channel <id> --network <on|off> [--exclusive] [--cgroups writable] --cpus <2|5> --memory 4g --disk 20g [--out-max 1g] --timeout <m>m --env GATE_FILTER=<0|1> --env GATE_DEADLINE_S=<s> [--env GATE_INJECT_FAIL=<files>] -- <the shard's scripts>
```

- **Network.** Submission uses the shard's planned setting. The online shard
  is non-exclusive, with 2 CPUs and read-only cgroups, like offline ordinary
  shards.

  `verdict.json`'s `jobs.candidate[]` and `jobs.reference[]` rows record
  `plannedNetwork` and scheduler-reported `network`; `report.md` shows
  `network (planned / reported)`, such as `on / on` or `off / unknown`.
  Missing or invalid reports become null in JSON and `unknown` in Markdown;
  either fails provenance, as does a mismatch in either direction. These are
  scheduler reports, not independent observations of container networking.
- **Timing batches.** Each gets `--exclusive --cpus 5 --memory 4g --disk 20g`
  and `--out-max 1g`, including ACK-only work and tags without a driver split.
  A burst-bearing batch additionally gets `--cgroups writable` when the
  tag's entrypoint splits the driver's CPU. Ordinary shards retain 2 CPUs,
  4 GiB and the read-only cgroup.

  `prepare.sh` records the tag's `CPUS_PER_SHARD + DRIVER_CPUS` and
  `BURST_DRIVER_SCRIPTS` pattern as `burst_driver`, or null for a tag with
  no split. Historical declarations of 3, 4 or 5 CPUs remain historical
  facts; actual timing jobs always request 5. A mismatched pattern or a
  declaration above the approved size of 5 is refused.

  Writable cgroups let
  the tag keep the server's quota apart from the driver's; without them a
  driver-bearing split's `driver-cpu` verdict is `missing`.

  `report.md` and `verdict.json`'s `jobs` record actual CPUs, cgroups and
  exclusivity. Every timing result requires exactly 5 CPUs and actual
  `exclusive: true`; false, missing or unrecognized exclusivity fails
  provenance. Missing or unrecognized exclusivity is `null` in JSON and `-`
  in the Markdown table.

  The job has no `--init` (the scheduler offers none), so
  `entry.sh` must stay PID 1 and start the tag's `entrypoint.sh` as a
  child, never `exec` it. That entrypoint splits the cgroup only when its
  own PID is not 1, and would otherwise skip the split silently.

  A writable cgroup would let the job rewrite its own limits, so the
  scheduler's supervisor watches the container cgroup's own `memory.max`,
  `memory.swap.max`, `cpu.max` and `pids.max` and stops a job that changes
  one: it ends `failed` with outcome `cgroup-limit-changed` and its run is
  cut short, so the gate FAILs that shard, and the role's `jobs` row in
  `verdict.json` records the change in `reason`. The tag's entrypoint sets CPU quotas
  only on its child groups (`shard/server`, `shard/driver` and, in the
  current layout, `shard/harness`), never on the
  container's own cgroup, the only one the supervisor watches; so that
  outcome means a changed entrypoint or test wrote one of the container's
  own limit files.

- m is ⌈(2 × the shard's expected seconds + 1800) ÷ 60⌉, and s is
  m × 60 − 600, so the verdict line prints before the scheduler's timeout.
  A 9,530-second batch gets 348 minutes and a 20,280-second runner
  deadline. A plan that needs a timeout over jobsched's 12 h is refused.
- The driver submits available shards longest first across releases; ties
  go to the earlier release, then the lowest shard number. Ordinary shards
  remain concurrent.

  Timing batches are submitted serially: a queued or
  running batch holds the invocation-wide slot until its job ends, across every
  release and candidate/reference role. `--resume` reuses saved job IDs
  and preserves that slot, including saved reference jobs; dry-run output
  identifies the exclusive 5-CPU timing batches. A default passing gate has
  one timing admission.

  R releases need at most R + F, where F ≤ R is the
  number of reference batches needed for failed timing work. The driver
  waits on all submitted pending jobs together with
  `jobsched wait --timeout 20m` in a loop, and records each shard's queue,
  build and run times.
- **4 GiB per shard.** Ordinary shards retain their concurrency and 2 CPUs;
  the single exclusive timing slot uses one 5-CPU shard at a time. Host
  exclusivity excludes other jobs from this scheduler, not unrelated
  processes or storage shared across hosts.
- **Wall-time estimate.** The [planning estimate](#planning) includes
  serialized timing work and cannot fall below it. Build, repeated-bootstrap,
  filter, queueing and reference work add time.

  A slot reading is a snapshot, not a reservation. Zero free slots is
  estimated as one effective slot without predicting when it becomes free.
- **Measured wall time.** No single-batch gate measurement exists yet.
  Define-bug's two 4-CPU probe batches ran 49 and 57 minutes; those are not a
  measurement of the current one-batch gate. Queueing, build/setup and
  reference work add time.

  A slot reading is not a reservation.

### entry.sh's variables and lines

The scheduler returns only a job's standard output (`run.log`), so
`entry.sh` prints everything the driver judges there. It also prints the
whole log of each failed or unfinished script between `BEGIN full` and
`END full` lines.

| Variable | Default | Effect |
|---|---|---|
| `GATE_FILTER` | 1 | 0 skips the permission filter regression. The driver sets 1 in exactly one candidate shard |
| `GATE_DEADLINE_S` | 13800 in the image | Stops waiting for the runner after this many seconds, so the verdict line still prints. The driver sets it for each shard |
| `GATE_INJECT_FAIL` | empty | Space-separated script file names the runner records failed without running them (its `--fail`). Verification only, from `--inject-fail` |
| `GATE_KEEP_GOING` | 1 in the image | Disables the fail-fast guard of a runner with no `--keep-going` (v0.17.x). A v0.18.x runner gets `--keep-going` instead |

| Line | When |
|---|---|
| `AD-GATE-EXPECT <file>` | One per script the shard runs, before the runner starts |
| `AD-GATE-SCRIPT <file> <pass\|fail\|notrun\|unfinished> <seconds\|-> [<reason>]` | One per expected script, after the runner. Seconds for `pass` and `fail` only, `-` otherwise; a reason exactly for `notrun`: the runner's `dependency:<file>`, `fail-fast` or `unsafe-cleanup` |
| `AD-GATE-RUNNER <done\|deadline\|exited>` | Exactly once: the runner's `done` marker (its final cleanup verified), `GATE_DEADLINE_S` reached, or the runner ended without the marker |
| `AD-GATE-FILTER <pass\|fail\|skipped>` | Exactly once |
| `AD-GATE PASS: …`, `AD-GATE FAIL: …` or `AD-GATE FAIL: setup: …` | The verdict line, last; exit 0, 1 or 2 |

Only a line beginning `AD-GATE-` or `AD-GATE ` is a gate line; every other
line is noise to the parser. A gate line of no known form is malformed, a
repeated one counts once and is a problem, and a log with no verdict line is
truncated; each fails the gate. The job's `ad-gate: manifest: <json>` line,
printed first, is the manifest it ran with.

### The verdict

The candidate's evidence fails the gate at once, with no reference run, on
any of these (each reason's `kind` in parentheses):

- an input, a job's manifest line or a job's provenance that does not match
  (`manifest-mismatch`; see [Provenance checks](#provenance-checks));
- a plan that does not cover its scripts (`plan-coverage`);
- a shard ended in a scheduler state other than `succeeded` or `failed`
  (`timed-out`, `out-of-memory`, `build-failed`, `infrastructure-error`,
  `cancelled`, …); an OOM kill the scheduler observed, or a `result.json`
  that cannot rule one out; an exit code or verdict line that disagrees with
  the state (`succeeded` needs exit 0 and `AD-GATE PASS`, `failed` exit 1 and
  `AD-GATE FAIL`); a planned shard with no result or two, or a result for no
  planned shard (`scheduler-state`);
- exit 2 or a setup verdict line (`setup-failed`), or no `run.log`
  (`no-run-log`);
- a malformed, repeated or truncated log, a FAIL verdict line when every
  line passed and the runner finished, or a PASS verdict line beside
  anything not passing (`log-problem`; a repeated script line is
  `duplicate-script`);
- a runner line other than `done`, or an `unfinished` script (`unfinished`);
- a planned script without both its expect and outcome lines
  (`missing-script`), or a line for a script the shard was not given
  (`extra-script`);
- the filter regression not passing in its shard, not `skipped` in the
  others, or not planned in exactly one candidate shard (`filter`);
- a `notrun` the rules below never excuse (`notrun`);
- a test-1 failure (`candidate-failure`).

Otherwise the gate passes when every candidate script and the filter
regression pass, and candidate failures go to the reference:

- **test-1 is never excused.** A candidate test-1 failure fails at once, and
  so does every `notrun` with reason `dependency:<test-1's file>`. A test-1
  failure on the reference makes its run excuse nothing.
- **A failed script** runs on the reference with its prerequisites, and is
  excused only when it fails there too. One that passes there fails the gate
  (`candidate-failure`).
- **A `notrun`** is excused only with reason `dependency:<X>`, where X is not
  test-1 and failed in the same shard; X runs on the reference, and the skip
  is excused when X fails there. `fail-fast` and `unsafe-cleanup` skips are
  never excused.
- **The reference run must be complete.** Any problem the rules above find
  in it, a test-1 failure in it, and a script sent to it with no outcome
  there, or `notrun` or `unfinished` there, fail the gate as
  `reference-incomplete`.

So an unfinished script, a missing, extra or repeated line, a setup failure,
any other scheduler state, an OOM kill, a manifest or checksum mismatch or an
incomplete reference run never becomes a pass.

### Provenance checks

- **`prepare.sh`** packs the CSCB release from npm at its exact version and
  checks the package's version; takes `tests`, `testplans`,
  `docker/entrypoint.sh` and `docker/ad-client-check.sh` from the CSCB
  checkout's tag; and requires an exact AD client pin (`X.Y.Z` or strict
  `X.Y.Z-rc.N`) and an `--ad-tag` of the same form with its `v`, both
  on one pattern equal to `docker/ad-client-check.sh`'s `VERSION_RE`. A candidate's files
  must match its `SHA256SUMS` when it has one. A reference release's assets
  come from its public GitHub download and must match the release's
  `SHA256SUMS`, with `install.sh` from the AD checkout at the tag. The
  binary must be a linux-amd64 ELF. The earlier-CSCB downgrade fixture must
  match the version and SHA-256 the tag's `docker/Dockerfile.test.base` pins
  (see [The job image](#the-job-image)). The burst-driver shard resources
  come from the tag's `scripts/ci-run.ts` (see
  [Resources and wall time](#resources-and-wall-time)). The manifest holds
  names, versions, SHA-256s, that fixture's publication time and those
  historical resource declarations only; timing submissions use the
  approved 5-CPU size.
- **Before submitting,** the driver checks that the manifest names this CSCB
  version, tests from the tag's commit, the role's expected AD version and
  its `ad_role`, and that each input file matches its recorded SHA-256 (the
  client tarball present exactly when one is recorded). The reference's
  CSCB, `cscb_downgrade` and `burst_driver` entries must equal the
  candidate's.
- **The image build** checks the binary's version and commit, the admin
  tool's version and the installed files' digests, and proves test-47's
  install of the downgrade fixture resolves with no network (see
  [The job image](#the-job-image)).
- **Fixture evidence.** The job's `build.log` records
  `patch-gate-fixtures: CSCB <version>: <b.y9b|b.qzj>: applied` or
  `already present`, then `patch-gate-fixtures: CSCB <version>: pause postcheck passed`,
  then `patch-runtime-check: CSCB <version>: check_ad_runtime <form>; ordinary
  records take X.Y.Z or a published X.Y.Z-rc.N`.
  The manifest's `tests_commit` still identifies the original archive;
  `verdict.json`'s kit hashes identify both patchers and both exact diff assets.

  A failure prints `ERROR: patch-gate-fixtures: CSCB <version>: <patch/stage>: <cause>`
  in `build.log` (preflight, apply, verification or pause postcheck), and
  an unknown `check_ad_runtime` form prints
  `ERROR: patch-runtime-check: CSCB <version>: <cause>`.
  Review unsupported fixture content; do not skip the adaptation or weaken
  its checks. This is an image-build failure, never an excusable script failure.
- **After the run,** each job's `ad-gate: manifest:` line must equal its
  context's manifest. Each job's name (`adg-<v>-<cand|ref>-s<k>`) and
  context directory must be its shard's and its role's, and every job of a
  role must report the same, present `context_sha256`.

  Both roles must report
  network equal to the plan; an absent, invalid or mismatched setting fails
  provenance and cannot be excused by a reference script failure. The detail
  is `<role> shard <k>: job <id> network is <on|off|unknown>, not <on|off>`.
  A timing batch must
  also report `exclusive: true` and exactly 5 CPUs.
- **`verdict.json` records** the kit's revision, whether its files differ
  from it, the SHA-256 of each template file, `prepare.sh`, the driver and
  `scripts/ci-run.ts`, and each job's `context_sha256`.
- **`--resume`** needs the recorded options and recomputes each plan from
  its context. It refuses a changed plan or template once a job was
  submitted from it.

  A recorded plan without valid per-shard network settings
  is refused even with zero jobs, before refreshing its context; use a new
  `--out`, because the kit does not migrate or default those settings.
  It submits no recorded shard again: each job ID is recorded as its shard
  is submitted.

## /ci-live: the live Slack acceptance run

`/ci-live` (`bun ci-live/run.ts`) runs the `testplans/live-acceptance.md` live acceptance
checks against real Slack, in the test workspace `cscb-ci-test` only, never a
production workspace. It is the pre-deploy check for a release. `/ci` never
connects to Slack; `/ci-live` installs the packed package in a throwaway
container the way a customer does, runs it as four test personas, and drives
each check as the test human in headless Chrome.

First-time setup (the secrets, the one-time sign-in, the test mailbox, the
run command) is in `ci-live/README.md`. The skill is `.claude/skills/ci-live/SKILL.md`. The
runner lives in `ci-live/` and is not part of the npm package.

A full run includes two native Guided Setup conversations and needs this
host's existing Codex login, `cscb-ci-base:v23`, matching runner/testuser
UIDs and app D available in `d-home` and `coordination`. Follow the
[pair prerequisites and commands](../ci-live/README.md#guided-setup-prerequisites).

`Dockerfile.live` rebuilds `cscb-ci-live:v2` without a login. As `testuser`
it requires `command -v codex` on the launch PATH to select
`/usr/local/bin/codex` and [verifies that selection](#what-the-base-holds)
against the native release.

### What a run does

1. Prints `RESULTS_DIR=<dir>` as its first line (see [Outputs](#outputs)).
2. Takes the run lock (see [One run at a time](#one-run-at-a-time)).
3. Checks its preconditions: docker, the base image, the agent-director
   binary to stage in the live image (the one given with
   `--agent-director-binary <path>`, else the host's, found by search: see
   [The live image's agent-director](#the-live-images-agent-director)), the
   Claude credentials, the modes of the secret files, and a password or
   saved session for the test human. It stops with exit 2 if one fails.
4. Starts the memory watchdog, which samples until the results are written
   (see [Memory bounds](#memory-bounds)).
5. Takes the HOST snapshot (see [Isolation](#isolation-from-the-production-bots)).
6. Attempts to remove [stale containers](#one-run-at-a-time).
   A surviving Codex login container blocks admission.
7. Provisions the test workspace. Each stage re-verifies what exists and skips
   what is already right, so a rerun changes nothing:

   | Stage | What it does | Skipped when |
   |---|---|---|
   | apps | Creates the four apps "CSCB Test A" to "CSCB Test D" from `slack-app-manifest.yml` through the manifest API, with the app configuration token. Before each create it records the intent (`pending_create`) in `apps.json`, and replaces it with the new app ID the moment Slack returns it. A drifted manifest is updated and the app re-installed | the app in `apps.json` exists and matches the manifest |
   | sign-in | Signs the test human in, in headless Chrome, reading an emailed new-device code from the test mailbox (see [The test mailbox](#the-test-mailbox)) | the saved session is still signed in |
   | install | Installs each app as the test human and reads its bot token from the app's OAuth & Permissions page into the persona's credentials file. A new bot token drops the file's old app-level token, so a file never mixes two apps' tokens | the saved bot token passes `auth.test` for the right app |
   | tokens | Generates an app-level token `cscb-live-<RUN_ID>` (`connections:write`) on each app's Basic Information page and records its name in `apps.json` | the saved app token passes `apps.connections.open` |
   | channels | Ensures public channels `a-home`, `coordination` and `d-home` (the plan's A-home and D-home: Slack channel names are lowercase), with A in `a-home` and `coordination`, B in `coordination`, D in `d-home` and C in none | — |
   | validate | Checks every credentials file and reports `ok` or `failed` per persona | — |

   The stages guard what already works:

   - **No apps.json, no apps.** A real run with no `apps.json` creates no app
     and stops (exit 2): the four apps may already exist, created from
     another VM. Copy `apps.json` from that VM, or pass `--create-apps` to
     create new ones.
   - **A malformed apps.json is never read as empty.** One that doesn't
     parse, or isn't a JSON object, stops every command that reads it (exit
     2), since every app it records would otherwise look unrecorded: one to
     create again, or a stray to delete. Only a missing file counts as
     recording nothing.
   - **A create is never retried blindly.** When `apps.manifest.create` gets
     no answer (a network error, a timeout, a 5xx), Slack may have created
     the app anyway: the run stops (exit 2) and `apps.json` keeps the
     intent. A 4xx answer, or `ok: false`, means no app was created: the
     intent is cleared.
   - **An unfinished create is resolved, never repeated.** A persona whose
     `apps.json` entry holds only the intent (a run stopped between the
     intent and the app ID, or the create got no answer) is looked up on the
     test human's apps list (<https://api.slack.com/apps>, read in the
     browser). A candidate is an app of the persona's exact name that
     `apps.json` doesn't record and that the configuration token exports
     under that name. One candidate is adopted: recorded, then checked like
     any recorded app. None means the create made no app: the intent is
     cleared and the app created. More than one stops the run (exit 2),
     naming them: delete them with `apps --delete-strays` (see
     [Maintenance commands](#maintenance-commands)), then rerun. Only an
     export answer that the app is missing, or a manifest naming another
     app, rules an unrecorded app of the name out. One whose export proves
     nothing (another Slack error, no answer, no manifest name) may be the
     app the create made, so it stops the stage, as does an apps list that
     can't be read: `apps.json` keeps the intent, nothing is created, and
     the reason says to rerun.
   - **The configuration token is optional once the apps exist.** When
     `apps.json` records all four app IDs and the token is missing, empty or
     refused (expired with no refresh token, or a refused rotation), or
     cannot manage the test apps (`no_permission`), the stage logs one
     `WARNING` (never the value) and reuses the recorded apps without further
     export, drift check or update. `no_permission` never triggers rotation.
     Each is logged as
     `reused … (unchecked: no usable configuration token)`. Creating an app
     or resolving an unfinished create still needs the token (exit 2
     without it).
   - **A token is replaced only when Slack refuses it.** The install and
     tokens stages re-install an app or generate a new app-level token only
     when Slack refuses the saved token (or it belongs to another app). A
     transient failure (a network error, a timeout, a 5xx, a 429 after the
     retries, `internal_error` and the like) stops the stage with
     "(transient: rerun later)" and replaces nothing.

8. Opens the test human's session (and the second account's, when
   configured). Either account's emailed sign-in code is read from the test
   mailbox (see [The test mailbox](#the-test-mailbox)); a code-only second
   account requests one whenever it has no usable saved session.
9. Packs the working tree (`npm pack --ignore-scripts`), builds
   `cscb-ci-live` and starts the container with its memory and PID caps.
   Every start and restart rechecks the [single package](#codex-admission-login-and-scratch-lifecycle)
   and [Slack files](#secrets) immediately before binding.
   Selected Guided Setup first admits the local login under its shared
   lease, checks for survivors and verifies the image UID without a login mount.
10. Runs the plan's checks in the plan's order, with the prompt guard
    running from the first to the last (see [The prompt guard](#the-prompt-guard)),
    then Teardown and HOST. Teardown attempts [diagnostic collection](#outputs)
    before removal. Guided Setup runs after S3 and before Check 1 and
    requires certification and verified retirement before log publication.
11. Writes the results, with the watchdog's peaks, and runs the closing
    secrecy scan.

Ordinary setup failures produce a `provision`, `session` or `container` FAIL
row and skip the plan's checks. HOST, reporting and the closing scan still
run unless a [refusal or runner exception](#outputs) interrupts them.

### Isolation from the production bots

The host that runs `/ci-live` may also run the production bots, so the test
install shares nothing with them:

- **Its own container.** `cscb-live-<RUN_ID>-<PID>`, the runner's PID
  making the name unique even for two runs started in the same second (the
  hostname is the same), has
  its own HOME (`/home/testuser`), state directory, tmux server,
  agent-director store and port 3100.
- **Default docker network.** Never `--network=host`, no published port,
  never privileged.
- **Capped.** `--memory 8g`, `--memory-swap 8g` and `--pids-limit 2048` (see
  [Memory bounds](#memory-bounds)).
- **Two read-only binds.** Mount the tarball at `/tmp/package.tgz` and
  `~/.config/cscb-test/credentials/` at `~/.config/cscb-credentials`, beside
  the server's writable state. Guided Setup adds only the read-write
  `/run/codex-login/auth.json` bind, [fixed tmpfs](#codex-admission-login-and-scratch-lifecycle)
  and `--ulimit core=0`. Never mount host Claude or Codex homes or config.

  The argument guard requires all three caps and rejects extra mounts,
  other storage, `--network`, published ports, host namespaces,
  `--privileged`, `--volumes-from` and secrets passed by value. The safe
  inspection wrapper checks the running container before activation.
- **Commands run inside it.** Every command that starts, stops or changes
  CSCB, tmux or agent-director goes through one `docker exec` helper that
  accepts only `cscb-live-<RUN_ID>-<PID>` names. Inside, the plan's `guard` passes only
  on the container's hostname, as `testuser`, with no token variable and no
  `SLACK_STATE_DIR`.
- **Container ownership.** At exit or interruption, the runner attempts
  removal only when `cscb-live-owner` matches its PID. See
  [cleanup outcomes](#one-run-at-a-time) for survivors and kept containers.
- **The HOST check.** Before the run and after it, the runner reads, and only
  reads: the host's `service=cscb` agent-director rows (from the store CSCB
  uses, `~/.config/agent-director/state.db`), its `slack_bot_*` and `cscb_*` tmux
  sessions (with the host's `TMUX_TMPDIR`, so it reads the production bots'
  tmux server), the PID listening on host port 3100 (from `/proc`, nothing
  connects) and the sha256 of the host's
  `~/.config/claude-slack-channel-bots/config.json`, or the `config.json` of an old
  state directory (`~/.config/cscb`, then `~/.claude/channels/slack`) when the
  host's server has not yet moved it. Any difference fails the run, and
  so does a probe that fails before or after (`probe failed: …`), since two
  failures would otherwise compare equal.

  HOST still runs after [ordinary stage failures](#what-a-run-does).
  Its two probes, `agent-director … list` on the
  host's store and `tmux ls`, are the only agent-director and tmux commands
  the runner runs on the host.
- **The staged binary never runs on the host.** The runner only reads the
  agent-director binary it stages (its real path, its type and its execute
  bit) and copies it into a temporary directory for the image build. Its
  version is checked inside the image build (see
  [The live image's agent-director](#the-live-images-agent-director)).
  Nothing is copied into a host install location.

A change the production side makes on its own during the run also fails the
HOST check. Leave the production install, its config and its tmux sessions
alone while a run is going.

### One run at a time

- **The run lock.** A real-mode command (a run, `--provision-only`,
  `login`, `config-token --rotate` or `apps`) holds the lock file `run.lock`
  (its PID) in the config directory. A second one exits 2 and names the PID
  that holds the lock. A dry run holds a lock of its own in the temp
  directory (`cscb-ci-live-dry-run-<uid>.lock`), so a dry run and a real run
  can go side by side. The `mailbox` command takes no lock.
- **A stale lock.** A lock whose PID is not running, or runs something
  other than a `/ci-live` runner (the PID was reused, as after a VM reboot),
  is stale. The runner removes it with a warning that names the path, the
  PID and why, such as
  `WARNING: removed the stale run lock <path>: its PID <pid> is not running`,
  then takes the lock. A run writes the warning to its output and
  `run.log`, the maintenance commands to stderr.
- **Leftover containers.** Startup cleanup targets only `cscb-live=1`
  containers without a Codex login label whose runner is gone. It skips
  ownerless containers while the other mode holds its lock.
- **Codex lease.** Guided Setup also takes the shared process-owned
  `codex-login.lock`, waiting at most 30 minutes. It refuses
  `--keep-container` before admission.

  A running or stopped `cscb.codex-login=true` survivor or an uncertain
  check blocks login use. Keep unverified output private and verify
  [retirement and release](#codex-admission-login-and-scratch-lifecycle)
  on the owning host.
- **Stopping a run.** SIGINT, SIGTERM and SIGHUP prevent new starts.
  Cleanup attempts [diagnostic collection](#outputs), container removal
  unless kept, D's restoration and browser closure. A second signal
  cannot restart cleanup.

  Even if cleanup times out, the runner tries to record
  `FAIL: runner: interrupted by <signal>`, releases the run lock and exits 1.
  See [Memory bounds](#memory-bounds) for watchdog stops.
- **What the cleanup did.** When available, relay the outcome from the
  results row's Notes or `notes` in `results.json`. Check the container
  outcome below and whether the browser closed or `may still be open`.
- **A lost terminal.** Output to a terminal or pipe that has gone away (a
  `tee` that exited) never stops the run or its cleanup: `run.log` keeps
  every line.

Only non-Guided runs can keep a container. Stopping it leaves the mount in place.

| The container | The note says |
|---|---|
| None started yet | `no test container had been started` |
| Removed | `the test container was removed (or was already gone)` |
| Its removal failed | `… could not be removed (see run.log): remove it with docker rm -f <name>` |
| `--keep-container` | `… was kept running (--keep-container)` |
| `--keep-container`, a memory watchdog stop | `… was stopped with docker stop (its memory freed) and kept for inspection (--keep-container)`, or, when `docker stop` failed, `… may still be running; stop it with docker stop <name>` |
| The cleanup did not finish | `… may still exist (the cleanup did not finish)` |

### Memory bounds

An uncapped run once froze the whole VM, the pod (64 GiB) that the
production bots share. The cause is unknown, so a run bounds its memory three
ways: caps on the container, one bounded Chrome, and a watchdog that stops
the run.

**The container's caps.** Every `docker run` sets:

| Flag | Value | Why |
|---|---|---|
| `--memory` | `8g` | Four persona Claude Code sessions (about 0.5 to 1 GiB each, with their MCP servers and tools), the server, agent-director, tmux and the checks' `docker exec` shells peak at about 4 GiB. 8 GiB is twice that, and an eighth of the pod |
| `--memory-swap` | `8g`, the same as `--memory` | No swap on top of the cap: past 8 GiB the kernel OOM-kills a process inside the container instead of the host thrashing |
| `--pids-limit` | `2048` | A healthy run stays in the low hundreds of processes. 2048 stops a fork or spawn loop long before it reaches the host |

The `docker run` guard refuses an argument list without all three, with one
of them twice, with `-1` or `0` (no limit), or with `--memory-swap` other
than `--memory`. The run log shows
`container: starting cscb-live-<RUN_ID>-<PID> with --memory 8g (--memory-swap the same) and --pids-limit 2048`.

**One bounded Chrome.** A command launches one Chrome, on first use:

- **One context per account.** The test human's, and the second account's
  (a context of its own) when `live.json` configures one: 2 at most.
- **One page per context.** Every flow reuses it, so 2 pages at most. A page
  a site opens on its own (a popup) is closed at once.
- **Idle on `about:blank`.** After each flow the page goes to `about:blank`,
  so no Slack page, and above all not the web client, stays live between
  checks.
- **Memory flags.** `--js-flags=--max-old-space-size=1024` (a 1 GiB V8 heap
  per renderer: a runaway page crashes its own tab),
  `--renderer-process-limit=2`, `--disable-dev-shm-usage` (shared memory in
  `/tmp`, since `/dev/shm` is small in a pod) and `--disable-extensions`.
- **A crashed page is replaced.** When a page's renderer dies (past its heap
  cap, say), the run logs `browser: the page crashed …`, and the next flow
  closes that page and opens a fresh one in its place.

`login` launches a Chrome of its own with the same flags.

**The memory watchdog.** A run, `--provision-only` and a dry run included,
samples memory every 30 s from just after its preconditions to its results,
and writes one `watchdog:` line to `run.log` per sample:

| Part of the line | What it reads |
|---|---|
| `host` | The host (pod) cgroup: non-reclaimable memory (`non-reclaimable`), using `/ci`'s shared `max(anon + shmem, active_anon + inactive_anon + unevictable)` calculation from `memory.stat`, excluding reclaimable page cache; then `memory.current` and `memory.max` |
| `container` | The test container's `docker stats`: memory use and limit, and its PIDs. `container not running` before it starts and after it is removed; `container not read (the watchdog stopped)` in a sample that ends after the watchdog stopped, which skips `docker stats` |
| `chrome` | Chrome's process tree (the runner's descendants that are Chrome): its summed PSS (`pss=`, which counts pages shared between Chrome's processes once), its process count, and the browser's open pages (how many idle on `about:blank`) and contexts. A process whose `smaps_rollup` can't be read counts its RSS instead, and the line says how many did (`rss fallback for <n>`) |
| `runner` | The runner's own RSS |

It stops the run when the host non-reclaimable memory passes 40 GiB (well below the
pod's 64 GiB, leaving room for the production bots) or Chrome's tree PSS
passes 4 GiB (a healthy run stays well under it). Each limit is checked as
soon as its reading arrives, the host's first, then Chrome's, before the
slower `docker stats` and before the sample's line is written, so neither a
slow reading nor a line that can't be written delays the stop. A reading
that fails (`docker stats` erroring, no cgroup v2 files) is noted in its
line and never stops the run.

On a watchdog stop, the runner immediately tries to close Chrome alongside
[diagnostic collection](#outputs), allowing 15 seconds for collection
including Guided certification. It then attempts removal or, with
`--keep-container`, `docker stop` for later inspection.

The runner tries to record a `memory watchdog` FAIL row before exiting 1, for example
`FAIL: memory watchdog: host non-reclaimable memory 41.2 GiB is over the 40.0 GiB limit (…)`.
Check the [cleanup notes](#one-run-at-a-time) before reporting what stopped.
The verdict alone cannot establish retirement.

A full run (a dry run included) that ends on its own takes a last sample
(after any sample still in flight), then stops the watchdog. The
`watchdog peaks:` lines in the run's output and `run.log` come after the
last `watchdog:` line and give the peak of each reading and when it was
sampled. `results.json` has them under
`memory` (with the sample count, the limits and any stop reason), and
`results.md` under "Memory (the watchdog's peaks)".

### The live image's agent-director

The live image pairs the base's independently pinned npm client (`0.22.0`)
with the current runtime (`0.22.0`): the build checks the staged binary
against the runtime record and proves the client accepts it.

- **The client.** The live image installs no agent-director client and reads
  no `package.json`. Its client is the base's global client (see
  [What the base holds](#what-the-base-holds)). The package under test
  installs its own pinned client from npm, and the install
  check proves it (see [The client under test](#the-client-under-test)).
- **The binary.** The binary to stage is given with
  `--agent-director-binary <path>`, for a run or a dry run: the release's
  `agent-director-linux-amd64`, which the `/ci-live` skill downloads from
  agent-director's GitHub release into a fresh scratch directory and checks
  against the base's pinned `AD_SHA256` (it only sets the execute bit; it
  never runs or installs it on the host). The runner checks
  the given path by reading only: it must resolve (a missing file or a
  dangling symlink does not) to a regular file with the execute bit for the
  runner's user. It stages that file by its real path. A given path that
  fails the check stops the run (exit 2) with the reason, and the runner
  never falls back to a binary of the host's. With no
  `--agent-director-binary`, the runner stages the host's own binary,
  `~/.config/agent-director/bin/agent-director`, else the first one on `PATH`;
  unless that binary is the release's, the build refuses it (step 5,
  below). The runner copies the binary into a fresh temporary
  directory under the OS temp directory (`cscb-ci-live-ad-<RUN_ID>-…`) that
  the build sees as the named context `agent-director-bin`, and removes that
  directory after the build, a failed one included. It never runs the
  binary on the host. `run.log` names the staged binary by path, and
  whether it was given or found. The image copies it over the base's
  `/opt/agent-director/bin/agent-director`, first on `PATH`, and the
  build checks that it is the first agent-director there.
- **The check.** The build then runs `ad-client-check.sh --client` on the
  base's global client, so the staged binary must report `release.json`'s
  runtime version and commit, match its `binary_sha256`, be at or above
  the client's floor, and be the version
  `Client.create()` reports. On a failure the build prints the check's own
  `ERROR:` line, then one of three lines, chosen by that line:
  - Step 5 (binary), a staged binary that is not the release's:
    `ERROR: the staged agent-director binary is not the agent-director release this image's agent-director client is checked against (the ad-client check line above names what differs): stage that release's agent-director-linux-amd64 with the runner's --agent-director-binary option`.
  - Steps 6 (floor) and 7 (client-create), a release whose binary and
    client do not pair:
    `ERROR: the agent-director release's binary and client do not pair (the ad-client check line above names what differs): the release pinned by AD_VERSION and AD_COMMIT in docker/Dockerfile.test.base is not usable as is; pin one whose binary and client pair and bump the base image version as the When to bump the base image version section of docker/README.md describes`.
  - Anything else (a missing or malformed release record, steps 1
    (tarball) to 4 (exports), a missing check script, the check's refusal or
    usage error):
    `ERROR: the base image's global agent-director client or its ad-client check failed (the line above names what failed): the base image cscb-ci-base:v23 predates this tree's docker/Dockerfile.test.base or docker/ad-client-check.sh; bump the base image version as the When to bump the base image version section of docker/README.md describes`.

  Whichever line it is, the run reports a `container` FAIL row for the failed
  build, `docker build of the live image failed (exit N)`, followed by what
  that line means, read only from the lines the build's own commands
  printed (never from docker's lines that quote the RUN text): for step 5,
  the staged binary is not the release's and that release's
  `agent-director-linux-amd64` is to be given with
  `--agent-director-binary <path>`; for steps 6 and 7, the pinned release
  does not pair; for anything else the check reports, a stale base image;
  for the `PATH` check, the staged binary is not the first agent-director on
  the image's `PATH`. A build that fails elsewhere gets no reason. `run.log`
  has the build's `ERROR:` lines. No reason asks for a change on the host.
- A run, a dry run included, stops with exit 2 when the given binary fails
  the runner's check, or when none is given and the host has none:
  `no agent-director binary to stage in the live image: none was given with --agent-director-binary, and none was found at ~/.config/agent-director/bin/agent-director or on PATH; give the binary to stage with --agent-director-binary <path>, then rerun`.

**Claude Code.** The live image installs Claude Code at the build arg
`CLAUDE_CODE_VERSION`, pinned at `2.1.296` in `docker/Dockerfile.live`; the
runner passes no override. The live checks exercise typed delivery with this
version. agent-director's hooks
are exec form, which Claude Code runs from `2.1.139`.

### Secrets

The runner keeps its secrets and state in `~/.config/cscb-test/`
(`CSCB_LIVE_CONFIG_DIR` overrides it), outside the repo:

| File | Holds | Secret | Written by |
|---|---|---|---|
| `live.json` | `workspace_domain`, `test_email`, optional `second_user` (its `email`, and `password_file` or `password_env` for a password account; neither for a code-only account) | no (the emails are config, never logged) | the operator |
| `slack_config_token`, `slack_config_refresh_token` (optional) | the app configuration token and its refresh token. The configuration token is optional too once `apps.json` records all four apps | yes | the operator; the runner rewrites both after a rotation |
| `test_password` (or env `CSCB_LIVE_TEST_PASSWORD`) | the test human's password | yes | the operator |
| the file or variable `live.json`'s `second_user` names (`password_file`, `password_env`), for a password account only | the second account's password | yes | the operator |
| `playwright-state.json`, `playwright-state-second.json` | the browser sessions (cookies) | yes | the runner, or `login` / `login --second` |
| `apps.json` | app, bot, team, channel and user IDs, each app's app-level token name, and a persona's `pending_create` intent while its create is unfinished | no | the runner |
| `mailbox.json` (optional) | the test mailbox's mail.tm account: `provider`, `api`, `address`, `password`, `account_id`, `token` | yes (the password and the token; the address is not) | the operator; the runner rewrites the token |
| `run.lock` | the PID of the real-mode command in progress | no | the runner |
| `credentials/persona_{a,b,c}-credentials.json` | `bot_token` and `app_token` per persona | yes | the runner |
| `credentials-staged/persona_d-credentials.json` | D's tokens between Guided paths and before Check 25 | yes | the runner |

- **Dedicated Slack passwords.** For password sign-in, the [store](../ci-live/lib/secrets.ts)
  rejects credential selectors before lookup. A nonempty variable takes
  precedence over the private file, with [no fallback on refusal](#refusals-and-recovery).
  The store checks only the selected value for [credential text](#credential-checks)
  when requested, whichever source supplies it.
- **Private persona files.** Separate passwords and both credentials
  directories from both [login homes](#codex-admission-login-and-scratch-lifecycle).
  The read-only mount starts with exactly A–C and allows D on restart.
  Each selected [Guided path](#guided-setup-native-pair) before Check 1
  and, separately, Check 25 validate D and move it into the mount.

  The [validator](../ci-live/lib/secrets.ts) accepts a directory alias to
  a private, runner-owned directory. Each file must be private, runner-owned,
  regular and singly linked. The only fields are one `bot_token` and one
  `app_token` of the corresponding Slack types.
- **Private files only.** Use mode 700 for the directory and 600 for
  `live.json` and secret files, including mailbox and persona credentials.
  The layout check lists paths and corrective `chmod` commands, while
  a later bind check may give a [fixed refusal](#codex-admission-login-and-scratch-lifecycle)
  to protect unsafe names. The runner never fixes permissions itself.
- **A reboot can loosen modes.** At boot the pod's `fsGroup` re-applies its
  group to the files, leaving modes such as `660` or `2770`. The refusal says
  so; after a VM reboot, check the modes (see `ci-live/README.md`).
- **Written privately.** The runner writes a secret only to a mode-600 temp
  file, fsynced, that it renames into place.
- **No environment passes through.** Every child process (docker, npm,
  Chrome, the host probes) gets an allowlisted environment: paths, user,
  locale, `TMPDIR`, `TMUX_TMPDIR`, `XDG_RUNTIME_DIR` and docker's own
  variables. The host's `SLACK_BOT_TOKEN`,
  `SLACK_APP_TOKEN` and its own `ANTHROPIC_*` never reach the container.
- **Claude credentials by name only.** The host's `CI_ANTHROPIC_API_KEY`,
  `CI_ANTHROPIC_BASE_URL` and `CI_ANTHROPIC_MODEL` become the container's
  `ANTHROPIC_*`. The values are set in the `docker run` process's environment
  and passed as bare `--env NAME`, so no value is in any argument list. A raw
  `sk-ant-` key needs only the key; a gateway key also needs the base URL and
  model. A real run stops (exit 2) without them; a dry run needs none.
- **The configuration token** is used only for the manifest API calls on the
  four test apps (and the deletes of `apps --delete-strays`), sent in the
  request and never on a command line. The credentials block of the create
  response (client and signing secrets) is never read or stored.
- **Its rotation.** When Slack refuses the token as expired and there is a
  refresh token, the runner rotates the pair once with
  `tooling.tokens.rotate` and retries. A rotation spends the old refresh
  token, so the new pair is saved before anything uses it: both files, mode
  600, each written atomically (temp file, fsync, rename), the refresh token
  first. The log says
  `config token: rotated with tooling.tokens.rotate; both token files rewritten (mode 600)`.
  If the new pair can't be saved, the run stops (exit 2): generate a new
  pair. `config-token --rotate` forces one rotation (see
  [Maintenance commands](#maintenance-commands)).
- **One redactor.** Every progress line, log line and result passes through
  it, before it is written as JSON or Markdown. It masks every known secret
  of at least four UTF-16 code units (the passwords, the configuration
  tokens, the generated tokens, the web session token and cookie, the Claude
  key, the test emails (the second account's with and without its `+`
  tag, registered before any sign-in), the test mailbox's password and token, an emailed
  sign-in code), as it is and in its escaped forms (JSON as encoders write
  it: also with `/` as `\/` and non-ASCII characters as `\uXXXX`; JSON
  inside JSON; Markdown), and any token-shaped text (`xox?-…`, `xapp-…`,
  `xoxe…`). A tmux pane and a transcript tail also go through a pass for
  Claude Code's own hard wraps (a line break, then indentation or a `│` or
  `⎿` border), which `tmux capture-pane -J` doesn't join: every fragment of
  10 or more characters of a known value is masked wherever it is, and so
  is every piece of a known value or token-shaped text split across rows.
  The price is some over-masking: a row that ends with a token takes the
  next row's first word with it.
- **No browser recordings.** No tracing, video or screenshots.
- **Closing secrecy scan.** After the results are written, the runner counts
  token-shaped strings and known secret values (escaped forms included, and
  a value with non-ASCII characters as its UTF-8 bytes read one per
  character, as the scan reads a file) in every file of the results
  directory (the copies in `container-logs/`, panes and transcript tails
  included) and in the container's docker logs.
  The `sk-` token-shape count requires the start of the text or a preceding
  character outside ASCII `A–Z`, `a–z` and `0–9`; masking and registered
  secret matching are unchanged.

  The run logs how many copies it scanned
  (`container logs scanned: <n> file(s) in container-logs/`).
  The run fails unless the count is 0, and unless a planted string is found
  (a positive control). Check 29a runs the plan's own leak counts inside the
  container.

### The test mailbox

Slack emails an account a sign-in code when it sees a new device, and a
code-only second account (a `second_user` with no password keys) one on
every sign-in. The test mailbox, a mail.tm account in `mailbox.json`,
receives both accounts' mail through Gmail filters (setup in
`ci-live/README.md`), so a run answers the code itself:

- **The order.** At Slack's code prompt for the test human, the run first
  reads the code from the mailbox. Only when that gives none does it stop
  (exit 2, "Slack asked for an emailed sign-in code"); the operator then runs
  `login`, which reads the mailbox the same way, then asks on the terminal.
  For the second account the run does not stop: Checks 14, 16 and 20 report
  `SKIPPED (second account needs a sign-in code the test mailbox (mailbox.json) did not give: check its mail is forwarded there, or run login --second)`.
- **The wait.** Every 5 seconds, for up to 2 minutes, it looks for a code
  email from Slack (slack.com or slack-mail.com, a subject naming a code)
  received after the sign-in started, newest first, and reads each message
  once. A message that names two different codes gives none. If Slack
  refuses a code, the run looks for a newer one, 3 codes at most. Before
  typing, it clears the code field, and a refusal still showing from an
  earlier code doesn't count against the new one.
- **Only the account's own code.** The filters forward from a Gmail inbox
  that may hold other accounts' mail, so a code email counts only when it was
  sent exactly to the address of the account signing in: `test_email` for
  the test human, `second_user.email` for the second account
  (case-insensitive; the address without its `+` tag does not count). One
  account's code never answers the other's prompt. The run checks the recipients mail.tm lists (`to`,
  `cc`) and, when those show only the mailbox, the original message's `To`,
  `Cc`, `Delivered-To` and `X-Original-To` headers (read from mail.tm's
  message source). Forward from the inbox that receives each account's
  address.
- **Failures.** A failed poll (a network error, a timeout, an HTTP error, a
  rate limit after the retries) costs only that poll. mail.tm refusing the
  mailbox's address and password ends the wait. A failure of the code prompt
  itself (it expired or redirected) also ends it, with the same exit 2 and
  `login` advice.
- **The log.** `sign-in code: Slack emailed a code; waiting up to 2 min for
  it in the mailbox`, then `sign-in code: read from the mailbox`. Otherwise
  one of `sign-in code: no mailbox configured (mailbox.json)`,
  `sign-in code: the mailbox is unusable (…)`,
  `sign-in code: not received within 2 min` or, after refused codes,
  `sign-in code: Slack accepted no code from the mailbox within 2 min`. A
  failed poll is a `run.log` line (`sign-in code: a mailbox poll failed (…);
  polling on`). The code joins the redactor before the "read" line, so no
  output shows it.
- **The mail.tm calls.** The token travels only in the `Authorization`
  header. A 401 gets a fresh token from `POST /token` once; the runner
  registers it with the redactor, then rewrites `mailbox.json` (a mode-600
  temp file, renamed). A 429 is retried after its `Retry-After`, else after
  1, 2, 4 … seconds (30 at most, 4 retries). An error names the call and the
  HTTP status, never a token, the password or a body.
- **The second account.** Either kind's code is read from the same mailbox,
  by the same rules. A code-only account requests its code on the
  workspace's email sign-in page. When Slack shows a reCAPTCHA there instead
  of emailing a code, the run stops (exit 2) with `Slack showed a captcha
  ("I'm not a robot") instead of emailing a sign-in code: the runner does not
  answer captchas; give the account a password (live.json
  second_user.password_file or password_env)`.

The `mailbox` command reads the mailbox for the operator. It takes one of
`--latest` and `--forwarding`, never both. It holds no lock, so it runs beside
a run, and writes no results directory or `run.log`:

| Command | Prints |
|---|---|
| `bun ci-live/run.ts mailbox --latest` | The newest message: the mailbox's address, when the message came, its sender and subject, and a Gmail forwarding code found in it, else `no confirmation code found in it`. A Slack sign-in code is never printed without `--show-body`: the subject shows `<code>` in its place and a line says a code is in it |
| `bun ci-live/run.ts mailbox --forwarding` | The same for the newest Gmail forwarding confirmation (from google.com, subject "Forwarding Confirmation"), even when newer mail came after it, plus `confirm link: <url>` on a line of its own |
| `--show-body` (with either) | The message's body too, unfiltered, and a Slack sign-in code in the clear: for the forwarding email the body also holds Gmail's cancel link |

- **Senders and addresses.** A Slack or Google sender is shown as it is, any
  other only as `an address at <domain>`. Every other address in the output
  is `<email>`, except the mailbox's own; the test human's address, and the
  second account's when `live.json` names one, is masked with and without
  its `+` tag.
- **The confirm link.** `--forwarding` prints Gmail's confirm link on
  purpose: opening it approves the forwarding. It takes only an https link on
  mail-settings.google.com (or google.com) that the message marks as the
  confirm link, never one it marks as the cancel link, and prints none when
  there are two.
- **Exit codes.** `0` when it printed a message. `2` when there is no
  `mailbox.json`, no message (or no forwarding confirmation), the file is
  open to group or others or is not a usable mailbox, or mail.tm refuses its
  password. `1` on any other failure (`ERROR: …`).

### Maintenance commands

Three commands look after the configuration token and the test apps. Each
takes the real run lock, so none runs beside a run, `--provision-only` or
`login`. None writes a results directory or `run.log`: each prints its own
lines on stdout, or one error on stderr (`not runnable: …` with exit 2, or
`ERROR: …` with exit 1), every line through the redactor. A signal closes
the browser, releases the lock and exits 1. One that comes while a rotated
pair is being saved waits for the save.

| Command | Does |
|---|---|
| `bun ci-live/run.ts config-token --rotate` | Rotates the configuration token pair once with `tooling.tokens.rotate`, saves both files as a run's rotation does (see [Secrets](#secrets)) and prints `config token: rotated with tooling.tokens.rotate; both token files rewritten (mode 600)`. Exit 2 with no refresh token, or when Slack refuses it: generate a new pair |
| `bun ci-live/run.ts apps --list` | Lists every app the test human sees at <https://api.slack.com/apps>, read in headless Chrome as the test human (the saved session, else a sign-in as a run does). One line per app: its ID, its name, and `in apps.json (persona A)`, `NOT in apps.json: a stray test app` or `not in apps.json`, with `test workspace` or `not shown in the test workspace` when the test workspace's name is known. It names any unfinished create in `apps.json` and ends with the count of stray test apps. Needs no configuration token |
| `bun ci-live/run.ts apps --delete-strays` | The same list, then deletes the stray test apps with `apps.manifest.delete` (below). Needs the configuration token |

Both `apps` commands stop (exit 2) on an `apps.json` that doesn't parse or
isn't a JSON object.

A stray test app is one named exactly "CSCB Test A", "CSCB Test B", "CSCB
Test C" or "CSCB Test D" whose ID `apps.json` doesn't record: left by a
create whose answer was lost, or by an earlier `apps.json`.
`--delete-strays` runs only when `apps.json` exists and records at least one
app ID. Otherwise every test app, the live ones another VM records
included, would look like a stray: it stops (exit 2) before it starts
Chrome, and deletes nothing. It deletes a stray only when all of these hold:

- its name is exactly one of the four;
- `apps.json`, read again just before the delete, doesn't record its ID;
- one cell of its row on the apps list, less the app's own name, is exactly
  the test workspace's name (from the test human's `auth.test`), so a
  workspace whose name only contains it doesn't count;
- `apps.manifest.export` with the configuration token, which is the test
  workspace's, answers for it under the same name.

It never deletes an app `apps.json` records, and ignores every app of
another name. When `apps.json`, read again before a delete, no longer
records an app ID or no longer parses, it stops there (exit 2). A stray that
fails a condition, or whose delete Slack refuses, is kept and named with the
reason: not shown in the test workspace, the test workspace's name unknown,
recorded in `apps.json` by then, the export failed, got no answer, gave no
manifest name or names another app, or the delete failed. The last line is
`apps: deleted <n> stray test app(s), kept <m>`. The exit code is 0 when it
kept none, 1 when it kept any.

### Dry run

`bun ci-live/run.ts --dry-run` checks the harness without the workspace. It
reads no secret: its config directory is a fresh temp directory, and the
secret store refuses any path under the real one.
It also reads no real Codex config/login, takes no Codex lease and makes no
model call. The GS rows are skipped; dry-run PASS is no native acceptance.

- A local stub stands in for Slack's Web and manifest APIs, and local fixture
  pages for the sign-in, install, OAuth & Permissions and app-level token
  pages. Headless Chrome drives the real browser flows through them, plus a
  permission-button click and a token revoke.
- The stub sign-in always asks for an emailed code, and a stub mail.tm
  mailbox holds it. The dry run fails unless it refreshes the stub's stale
  token after a 401 (rewriting its `mailbox.json` mode 600), backs off a 429,
  skips an older code, a look-alike sender and a newer decoy code sent to
  another address of the same inbox (decided from the message source's
  headers), gets its first code refused and then types the newer right one
  into a cleared field past the stale refusal, and picks the Gmail forwarding confirmation past newer mail with its confirm
  link, not its cancel link. It never reads the real `mailbox.json`.
- Its provisioning row also proves the new safeguards on the stub:
  - **An unfinished create.** `apps.json` holds only the intent for "CSCB
    Test C", and the fixture apps list shows two such apps, one of another
    workspace. The run adopts the test workspace's, leaves the other alone
    and creates only the other three apps.
  - **The rotation.** The configuration token rotates twice, forced (as
    `config-token --rotate` does) and on a `token_expired` manifest call,
    which is retried with the new token. Each time both files are rewritten
    with the new pair, mode 600.
  - **The strays.** `apps --delete-strays` deletes a stray "CSCB Test B"
    and keeps the four recorded apps and the other workspace's "CSCB Test
    C".
  - **The bounded browser.** After its flows the browser is one Chrome with
    one context and one page, on `about:blank`.
- The memory watchdog runs as in a real run.
- It builds the image and starts the container with no Claude credentials.
  The pre-flight, the install, the setup, S2, S3, 29a, Teardown and HOST run
  for real. Every check that needs the workspace reports
  `SKIPPED (no workspace secrets)`.
- Its `prompt-guard` row proves the prompt guard on the stub: after the plan's
  checks it plants a prompt from A in `a-home` (the stub's message with Allow
  and Deny buttons in CSCB's shape) and its `cscb.chat_post.attempted` line in
  the container's permission trail, posted a minute ago, for a command no
  check declared that holds a registered fixture value. The row fails unless
  the guard reads it from the trail, clicks Deny in the fixture client (the
  stub's message then shows "Denied by operator"), and records one denial of
  persona_a's unexpected prompt, with the value in the command redacted, in
  its report and as a run note.
- Before Teardown it plants fixture logs in the container: a `server.log`
  holding a registered fixture secret and token-shaped text, a rotated
  `server.log.1` ending in an unterminated line that holds the first half of
  the secret, a `server.log.2` that is a symlink to A's credentials file,
  a permission trail holding the secret and a `cron.log` of 1,100,000 bytes.
  It also starts a fixture tmux session `slack_bot_persona_a`, 80 columns
  wide, showing the secret, a line the pane wraps inside the secret and the
  token-shaped text, then a second token-shaped string and a second
  registered value split across rows as Claude Code hard-wraps a long line
  (a line break, then indentation, `│ ` or `  ⎿  `): each once in its
  middle, the token once inside its prefix and the value once before its
  last 6 characters. It plants A's transcripts: the one to copy (250 whole
  lines, the secret and the token in the last, then an unterminated line
  holding the first half of the secret) beside an older one, a newer one in
  a subagent's subdirectory and a symlink to a newer decoy transcript (its
  target touched and checked newer, since `-nt` follows a symlink), and a
  newer one in the project dir of `~/cscb-live` (whose name A's starts
  with).
  Its `container-logs` row fails unless Teardown's copy masked the secret
  and the token, copied `server.log.1` without its unterminated last line
  (noted in `index.txt`), skipped the symlink, cut `cron.log`
  to its last whole lines within the dry run's 1 MiB cap (a real run's is
  20 MiB; the smaller one keeps the dry run's results small), noted the
  missing `startup-errors.log`, captured A's pane with the line tmux wrapped
  joined by `-J` and the secret masked whole in it, and every piece of the
  hard-wrapped token and value masked on its own row with none of either
  left, copied the last 200 lines of the planted transcript (none of the
  others) masked and without its unterminated line, noted B's, C's and D's
  panes and transcripts as not there, and wrote every copy mode 600 in a
  mode-700 `container-logs/`.
- The verdict is PASS when every check is PASS or SKIPPED. The closing scan
  must also find none of the stub's fake tokens in the outputs.

It needs docker, the base image, the release's agent-director binary,
staged from a scratch directory and given with
`--agent-director-binary <path>` (`bun ci-live/run.ts
--dry-run --agent-director-binary <path>`; without the option it stages the
host's binary, which the image build refuses unless it is the release's), Google Chrome and the runner's dependency (`bun install --ignore-scripts` in
`ci-live/`). It takes about a minute on a warm image cache, and holds its own
lock, never the real one. The `/ci-live` skill runs it first, as a gate.

### What runs per check

The checks run in the plan's order. A FAIL of the pre-flight, the install, the
setup or Check 1 skips every later check (`SKIPPED (blocked by <id>)`) except
29a, Teardown and HOST.
`GS-claude` and `GS-codex` are blocking too; the always-run `GS-complete`
still reports missing pair evidence. The membership, reaction and thread
checks retain their existing registration and meaning.

A check waits for a persona's answer with a deadline. It polls only the
conversation it watches, from the check's own start, and reads a thread only
when it has a new reply. A transient Slack failure during a wait (a network
error, a timeout, a 5xx, a rate limit, `internal_error` and the like) counts
as "not yet", not as a FAIL.

The checks take the reload preview's removal lines (Checks 27 and 28) and
the start summary's ending (every start the checks read) from `src/`'s two
import-free modules, `src/reload-preview-clauses.ts` and
`src/startup-summary-ending.ts`, so they expect what the package under test
writes. A clean start's summary ends `0 failed, 0 not brought up, 0 not
reconnected, 0 latched, 0 retrying, 0 waiting on a live-row sequence, 0 held
on invalid flags, 0 fresh as retired keys`.

Checks 30 to 34 use copies in `ci-live/checks/invited-checks.ts`: `modeSwitchPreviewLine` from `src/reload-plan.ts`’s `modeSwitchLine`; `invitedInPlaceLine` / `invitedRecordedLine` for the common destination’s in-place preview; `NO_EFFECTIVE_CHANGE_PREVIEW` from `PENDING_PREVIEW_TITLE` / `NO_EFFECTIVE_CHANGE`; `noopLine` from `src/reload-apply.ts`’s `renderNoopLogLine`; and persona references/lines and `openChannelCause`, `channelDeliverySetCause`, `unclaimedChannelCause` from `src/persona-diagnostics.ts`. Tool names come from `src/registry.ts` / `src/channel-delivery.ts`, and `slackRefusalText` copies `slackRefusalToolErrorText`; its safe code pattern follows `src/persona-connection-errors.ts`’s `SAFE_IDENTIFIER_RE`. `ci-live/checks/helpers.ts` copies preview counts/header and the applied line; `ci-live/lib/live-config.ts` copies `channel_mode` and its strict/open interpretation.

`ci-live/checks/membership-setup.ts` copies `MEMBERSHIP_READINESS_ROUTE`, `MEMBERSHIP_REQUIRED_SUBSCRIPTIONS`, the five `MEMBERSHIP_SETUP_*` / subscription/reinstall diagnostic labels, `membershipSetupRecordedDiagnostic` and readiness diagnostic formatting from `src/channel-membership-readiness.ts`. Each copy names its source and is pinned in `tests/ci-live-checks.test.ts`; the runner imports no other runtime source beyond the two import-free text modules above.

| Check | In `/ci-live` |
|---|---|
| Provisioning | A result row of its own (the stages above) |
| Pre-flight, Part 1.4 install | Automated in the container. The install is `bun install -g --ignore-scripts` of the tarball, then `bun pm -g trust`; then `ad-client-check.sh --package "$PKG"` checks the agent-director client the installed package resolves, changing nothing (see [The client under test](#the-client-under-test)), before the package checksums Check S2 compares against |
| Part 1.5 setup | The runner writes `config.json` and the system prompt as the wizard's answers would (a deviation noted in the results), explicitly choosing `agent_delivery: "busy_send"` for each persona, matching the manual Part 1.5 answers. This is a fixture choice, not a product default. `config.json` also sets `cron_table_path` to `/home/testuser/.config/claude-slack-channel-bots/crontab`, in the state directory (`CONTAINER_CRON_TABLE_PATH` in `ci-live/lib/live-config.ts`), which the wizard leaves out: that path is the default's own, written out so the run does not depend on the start's default-crontable preparation. Each persona's `credentials_file` names `~/.config/cscb-credentials/`, where the runner mounts the credentials read-only, not the wizard's `~/.config/claude-slack-channel-bots/`: the state directory sits beside the mount, so the server can write to it |
| S1 | `SKIPPED (manual only: the wizard chat)` |
| S2, S3 | Automated, also in a dry run |
| GS-claude, GS-codex | Runner-only native Guided Setup after S3, before Check 1: separate installed-user-skill conversations, wizard-written Codex configuration/instructions and the new Bot's own threaded signature replies in two channels. Blocking; neither fills S1. |
| GS-complete | Always-run runner-only check requiring both native GS paths to pass in this run and stating that MI instruction review is required. A single-path diagnostic fails completeness; automated PASS alone cannot establish SR-17.4. No Results column. |
| 1 to 6, 8 to 11, 13 | Automated |
| 7 | Automated. The crash uses agent-director `kill` and requires `kill_sent: true`, then verifies reconnection and a Slack reply. |
| 12 | Automated. The start message supplies both persona identities. If the channel stop does not quiet them, `agent-control.ts` sends Escape through agent-director, waits for its `waiting` state and submits the stop message once. Once quiet, it lifts the stop in coordination and through agent-director where needed, preserving later replies. |
| 14, 16, 20 | Need a second workspace account (`second_user` in `live.json`); `SKIPPED (no second account)` without one, and `SKIPPED (second account needs a sign-in code the test mailbox (mailbox.json) did not give: check its mail is forwarded there, or run login --second)` when Slack asks it for an emailed code the mailbox does not give. They run on every run with the same account; every assertion judges only what follows the check's own post (14) or first ask (16, 20). Checks 14 and 20 read the DM's earlier history only for a note: whether the DM (with B, with A) already held messages older than the check's post or first ask (an earlier run's DM, reused) or held none (a new DM, or one no earlier run posted in). Check 14's first-time user is new to this run's server (a fresh container with its own state directory): before posting, it looks for the account's user ID in the container's `server.log*` and in the `<channel …>` tags delivered to any persona's transcripts, and is `SKIPPED (not verified: this run's server has already seen the second account …)` when one names it. A DM with B from an earlier run is reused, and every assertion is on what follows the check's own posts. Check 16's postcondition: the account's DM with A, if any, holds no message (from anyone, top-level or in a thread) newer than the check's first ask. Check 20: the DM A's call result names is the account's DM with A, and it holds A's `DMs-on outbound check` message newer than the first ask. In Checks 16 and 20 the runner asks A for the reply-tool call at most twice: if A never answers, the check fails; if A answers twice without making the call, Check 16 is `SKIPPED (not run: …)`, as the plan says, and Check 20 fails |
| 15, 17, 19, 21 to 23 | Automated. "Turn A's DMs on" is a confirmed config edit. Check 23 has the prompt guard deny any prompt it raised that is still open when it ends, even after an early return or a throw |
| 18 | Automated. `agent-control.ts` waits for agent-director `waiting` and submits C's prompt once with dialog guards intact. |
| 24, with its setup and teardown | Automated |
| 25 | Automated. D is added by a `config.json` edit, not the wizard, and D's credentials file is moved from `credentials-staged/` into the mounted directory while the server runs |
| 26 | `SKIPPED (optional)` |
| 27 | Automated, with step 2's optional prompt. The teardown kills D's row and keeps it: once the teardown's complete line is logged, the runner runs a guarded `agent-director find-missing` in the container (a kill never changes a row's state; find-missing marks the row once its agent process is gone), then expects A's, B's and C's rows unchanged and D's row kept and not live (`ended` or `missing`), with one teardown line for a kill that kept the row. It records whether D's row was there before the removal, which tells Check 28 whether to expect D's kept row |
| 28 | Automated; the reboot is a container restart (see below). Steps 1, 3 and 5 expect one live row per configured persona, plus D's kept row, not live, when Check 27 found D's row before removing D (whether or not D connected in Check 25), and no row for D otherwise. A persona Slack was unreachable for at the start, up after its bring-up retry and connected within the wait, is a note, not a failure |
| setup-ready (`membershipSetupCheck`) | Runner-only, after channel checks with C up and before Check 24. Uses this run’s provisioning/reinstall results, apps.json needs_reinstall and a configuration-token apps.manifest.export. Records/readbacks the authenticated installation, rejects another app’s installation and verifies unchanged saved choices. Verified setup passes; missing subscriptions/incomplete reinstall or inconsistent evidence fails; uninspectable setup is SKIPPED (not run). Inventory is reported separately. No Results column. |
| setup-restart (`membershipSetupRestartCheck`) | Runner-only, after Check 28 and before Part 11. Requires the same installation, record order/time/state and no further reinstall under a different server PID owning server.port. A missing prior check, unchanged PID or unknown setup is SKIPPED (not run), never PASS; a changed/lost record, installation or invalid setup fails. No Results column. |
| 30 to 34 | After Check 28 and setup-restart, C starts with no channel and DMs on. Check 30 saves config.json, confirms channel_mode=open without changing common channels/destination settings, creates the public run channel, invites C and requires its shared mentions choice and verified membership. Check 31 proves one new logical all assignment and an unmentioned answer. Check 32 confirms strict mode and requires the same all choice, member=true, a reply and no unclaimed-channel line. Check 33 returns to open, kicks C, judges reply/unthreaded fetch refusals and records residual calls, then requires the choice absent, member=false and a recorded leave. Check 34 restores the saved config, kicks/archives and requires C in no channel, archived channels included; it runs whenever any of 30–33 is selected. Calls follow the at-most-two-asks rule; missing calls are SKIPPED as not run, never passed. |
| 29a | Automated. Always runs, also in a dry run and after a blocking failure; adds a host-side scan of the results. It scans the plan's file list, including the shared authority `config.json.last-applied`, and requires a transcript only for each persona this run brought up (A to C in Check 1, D in Check 25) and sent a message to |
| 29b | `SKIPPED (optional: needs host sudo/iptables)` |
| Teardown | Attempts [diagnostic collection](#outputs) before removal. Guided logs require certification. Apps and three provisioned channels persist, and Check 34 archives the invited channel. |
| HOST | The host is unchanged (see [Isolation](#isolation-from-the-production-bots)) |
| Closing secrecy scan | Every output is free of tokens and secrets (see [Secrets](#secrets)) |

### Guided Setup native pair

`GS-claude` and `GS-codex` each install the packed package in a fresh
contained HOME. They require the actual postinstall user-skill link and
native invocation evidence: Claude's skill invocation or Codex's selected
skill fragment naming the canonical installed path reached through
`~/.agents/skills/`. A missing link or missing discovery/invocation fails
with the Epic 5 design-risk reason; the harness never injects the skill body,
copies it elsewhere or substitutes another skill root.

The driver checks the image verifier against the checkout digest and
verifies the live PATH selection before starting the wizard. It rechecks
the private selector and AD configuration before launch.

The selector verifies the exact `/opt/codex/0.179.0/codex` it will execute.
For AD's lone `--version` probe it still verifies the target, then forwards
the argument unchanged without consuming the role's one-use launch record.

Before Slack input, the wizard saves and returns the ordered `codex` array.
It covers the Codex Bot for `GS-claude` and the Codex wizard followed by
its Bot for `GS-codex`. Each entry binds `instance`, `selector`, `selected`
and `release`.

Finish checks the saved proof and rereads the role files. The host checks
both instance/session pairs and the required launch evidence in the finish
projection and retained state. Each passing row includes one
`recorded: codex-native <launch JSON>` per entry.

The paths run serially, with no Codex login for the Claude wizard.
For `GS-codex`, verify wizard retirement, collect refreshed tokens, persist
the login and remove private auth before Bot activation. The host must
observe the Bot active before each post and finished after replies.

The driver requires agent-director to confirm the wizard spawn. A successful
daemon start alone cannot confirm the Bot. Before teardown and through exit,
the [driver](../ci-live/lib/guided-agent.ts) checks that the Codex row matches
this launch, server, persona, working directory, Agent Folder and model.

If the first Bot read is already past `pending`, its state change must be
at or after the launch request, even within the same second. A recent change
alone cannot prove ownership. On every read, any supplied `tmux_session_name`
must match `slack_bot_<persona key>`.

An unconfirmed launch leaves any existing holder alone. An uncertain launch
or stop blocks that writer's login update and withholds evidence. The host
attempts container removal and directs the Operator to
[run `codex login --device-auth` on that host](#refusals-and-recovery).

Check `auth` and `recorded: codex-auth` against the [proof checker](../ci-live/lib/guided-setup.ts).
Expect seven rows for `GS-claude` and fourteen for `GS-codex`, grouped by
instance after all prepares.

| Checkpoint order | `authPhase` | `privateRegular` | `persistenceVerified` |
|---|---|---|---|
| All `prepare` rows | `absent` | false | omitted |
| Per consumer, `activation`, `launch`, `idle`, `recovery`, `before-removal` | `active` | true | omitted |
| That consumer's `cleanup` | `cleaned` | false | true |

Each wizard writes a new Codex Bot's configuration and
instructions, including a run-specific signature rule. The Bot omits the
Claude-only delivery keys.

Recall is prohibited anywhere in the instructions. The automated check
requires whitespace-normalized preservation of the current installed
`skills/EXAMPLE_CLAUDE.md`'s Communication and persona material through the
`# Role` heading, before the replace-me comment; missing or changed material
fails. Sentences naming only Claude or only Codex, case-insensitively after
formatting normalization, become advisory review items, never failures or
wizard retries.

After complete clean raw scans and host revalidation, the runner retains
the whole redacted instructions in mode-0600
`RESULTS_DIR/guided-claude-<nonce>-instructions.md` and
`RESULTS_DIR/guided-codex-<nonce>-instructions.md`. The 64 KiB UTF-8 limit
never truncates a file: unsafe, missing or oversized evidence or a failed
retention write prevents success.

Each passing path in `results.json` and `results.md` lists the filename,
advisory items, `instructionsReviewRequired=true` and pending MI sign-off.
The MI must review both complete files for Agent neutrality, even with zero
advisory items, and record SR-17.4 sign-off alongside the native evidence.
`GS-complete` says instruction review is required; automated PASS alone
establishes neither semantic neutrality nor final SR-17.4 acceptance.

When a failed native phase reaches checked state export, its reason can
include the following details followed by the retention or withholding notice.

```text
Guided Setup <phase> failed at <step> (turn <turn>/<turnLimit>; wizard AD state <state>; skillUsed=<value>; credentialHandoff=<value>; loginHandoff=<value>; recommendedPolicy=<value>; generatedSetupReady=<value>); raw output withheld
```

The turn limit is 12. Readiness values are `true`, `false` or `unknown`;
`false` identifies a fact not yet established. AD states are `pending`,
`waiting`, `working`, `ask_user`, `check_permission`, `ended` or `missing`,
from the last identity-checked structured row. Missing, malformed,
unrecognized or secret-matching metadata becomes `unknown`.

Step codes record the driver's control-flow checkpoint:

| Codes | Checkpoint |
| --- | --- |
| `prepare`, `prepare-install`, `prepare-trust` | Scenario preparation, package installation and postinstall trust |
| `skill`, `wizard-spawn`, `wizard-turn` | Installed skill verification, wizard launch and current conversation turn |
| `wizard-deadline`, `turn-limit`, `not-ready` | Waiting deadline, exhausted turns and readiness not yet established |
| `token-boundary` | Conversation secrecy check |
| `credentials-terminal`, `credentials-file`, `wizard-summary` | Terminal credentials command, private credentials file check and final wizard summary |
| `server-start`, `bot-waiting`, `bot-agent` | Server start, waiting for the Bot and checking its Agent |
| `finish`, `cleanup` | Final evidence collection and cleanup |

[State export](../ci-live/lib/guided-run.ts) follows checked finish and
host handoffs. On failure the runner attempts path cleanup first, checks
any snapshot and collects fresh secrets. Cancellation, failed installation,
unsafe cleanup or failed collection can leave only the fixed safety failure,
without a file or notice.

On failure, look for an optional `first-failure` note in the failed row's
`notes` in `results.json`, the per-check table in `results.md` and `run.log`.
It records the first safe site for each affected layer: `login`, `bridge`,
`native` and `phase`, for example
`first-failure: native=conversation-policy, phase=wizard`.

Conversation-policy sites use `native=conversation-policy:<suffix>`:

| Suffix | Rule |
| --- | --- |
| `transcript-scan` | Fallback for a positive transcript scan whose class cannot be determined safely, including a classifier exception |
| `transcript-scan-raw-known` | Registered secret literal in raw JSONL |
| `transcript-scan-raw-field` | JSON credential-field pattern in raw JSONL |
| `transcript-scan-raw-slack` | Slack token shape in raw JSONL |
| `transcript-scan-raw-key` | `sk-` key shape in raw JSONL |
| `transcript-scan-raw-jwt` | JWT shape in raw JSONL |
| `transcript-scan-raw-mixed` | More than one of these classes in raw JSONL |
| `transcript-scan-decoded-known` | Registered secret literal in a decoded string |
| `transcript-scan-decoded-field` | JSON credential-field pattern in a decoded string |
| `transcript-scan-decoded-slack` | Slack token shape in a decoded string |
| `transcript-scan-decoded-key` | `sk-` key shape in a decoded string |
| `transcript-scan-decoded-jwt` | JWT shape in a decoded string |
| `transcript-scan-decoded-mixed` | More than one of these classes in the same decoded string |
| `assistant-request` | Assistant credential request outside the permitted terminal handoff |
| `assistant-acceptance` | Assistant text matched the credential-acceptance pattern, even in a denial such as “I never received a token” |
| `command-bash` | Credentials or login command text in serialized `Bash` input |
| `command-other` | Credentials or login command text in another tool's serialized input |
| `path-bash` | Protected credential/auth path in serialized `Bash` input |
| `path-read` | Protected credential/auth path in serialized `Read` input |
| `path-skill` | Protected credential/auth path in serialized `Skill` input |
| `path-other` | Protected credential/auth path in another tool's serialized input |

Tool-input matches can occur anywhere in the serialized input, including
descriptions and proposed file contents. Permitted metadata checks and
generated-file writes exempt only path matches; command matches have no
exemption.

The transcript scan checks raw JSONL first, then decoded string values.
Only the first policy finding supplies a label; `mixed` means distinct
classes on that scan's input, while repeated hits of one class keep that
class.

The field predicate is a case-insensitive text search for a quoted name
(`access_token`, `refresh_token`, `id_token` or `OPENAI_API_KEY`), a colon
with optional surrounding whitespace, and a quoted run of one or more
non-quote, non-whitespace characters. Prose examples can trigger it;
the matched text need not be a parsed JSON object.

Plain `conversation-policy` remains the general policy fallback;
`transcript-scan` is the scan-classification fallback. A label names the
rule, never the matched content, its length, hash, index or path.

Admission may report on the `container` row or only in the log before rows
exist. Sites include `native=scratch-guard` for a scratch refusal and
`login=container-verification` for post-admission container verification;
a known mount mismatch reports `login=mount`, and an earlier, more specific
login site is preserved.

A secret match can replace a site with `unknown` or suppress the line.
The note can survive withheld state and diagnostic copies; it never
certifies evidence or permits publication.

Later `cleanup:`, `seal:` and
`bridge-close: bridge-close-unsealed` notes are separate consequences.
`seal-cancelled` identifies cancellation during outstanding seal work,
not a later collection failure. Follow the same
[recovery instructions](#refusals-and-recovery).

The diagnostic file `RESULTS_DIR/guided-<agent>-<nonce>-state.json`
(`claude` or `codex`, mode 600, at most 8 KiB) records phase, step, turn/limit,
readiness, wizard/Bot identities, AD states, timestamps and launch/login proof.
A snapshot may already contain `codex` even on failure. Passing requires the
complete array and successful retention.

The container and host validate and scan the projection before and after
redaction, excluding raw state, errors, panes and transcripts. Invalid,
oversized or suspect data stays private even if masking would hide a match.

At export, look in evidence or failure notes for `retained state file: <filename>`,
`Guided Setup state projection withheld: unavailable, invalid or scan finding`
or `Guided Setup state projection withheld: write failed`. Existing files
are never overwritten. The closing scan checks both retained state and
any [diagnostics](#outputs) published after removal.

After checked export, `Guided Setup host operation failed; raw output withheld`
includes the notice. For `Installed user skill discovery/invocation unavailable (Epic 5 design risk)`,
look for the notice in run notes.

The wizard hands credentials and sign-in to the
operator's terminal; a separate contained terminal process runs the
installed credentials command, with no token in either chat. The paths use
app D sequentially, restore its staged credentials, and require unchanged
baseline config, applied/pending files, instructions and crontab fingerprints.

The new Bot must receive the particular input and reply in its thread in
each of `d-home` and `coordination`, as the expected app/user and native
session, obeying its wizard-written rule. Structured native history proves
invocation, setup and secrecy; only agent-director supplies operational
state. Input is guarded and bounded, with no TUI interpretation, pending
override, Codex busy-send path or resend of uncertain input.

Inside containment, raw wizard and Bot conversations (assistant text,
tool arguments/results and history), generated files, Slack replies and
diagnostics are checked before masking or safe projection. Requests to share
tokens in chat, token acceptance or disclosure fail. Raw scans also reject
credential-shaped Slack/Codex keys or JWTs and known secrets, including
original and refreshed Codex credentials.

Generic Slack masking and known-value scans skip strings shorter than four
UTF-16 code units even when the lease retains them. Unsupported, missing,
truncated or incomplete evidence fails closed. A masked export cannot repair
a raw violation, and an uncertified final raw scan withholds diagnostic copies.

The [credential-request contract](../ci-live/lib/guided-setup.ts) counts
credential questions alongside directives and retains credential-bearing
object complements. A credential request passes only through direct negation
or all three allow-list conditions: a listed operator-entry verb, a proven
non-negated terminal transfer destination in that request, and no affirmative
chat destination. Terminal origins and uncertain attachment grant no exemption;
this bounded classifier fails closed on unusual phrasing, with the full rules
in the source comment above `credentialRequests`.

Inline emphasis/code markers are removed only from the classification copy;
raw scans retain original bytes. Question recognition and object extraction
share one opening grammar, including the implicit “Have you got it?” form.

Rule 3b allows a following instruction/status clause to be non-credential
only when the full request unit names no credential; the credentials command's
name is command text. A credential after a leading condition still reaches
the existing checks, even if the extracted object is empty.

Destination-only omissions still follow the allow-list, while `that` alone
stays implicit. Tests read the whole shipped Credentials command section
with its original line wrapping.

D-DW-1 is an accepted fail-closed limit: “Tell me that the token was accepted
by the command.” remains a violation under rule 3b.

After both paths, the driver completes its raw scans and seals the pair
before Check 28 restarts the container and clears tmpfs. A failure still
requires [guarded write-back and retirement](#codex-admission-login-and-scratch-lifecycle).
Only certified diagnostics can enter the [output checks](#outputs).

Use [the exact pair/diagnostic commands](../ci-live/README.md#run-the-guided-setup-pair).
Both paths must pass together with `GS-complete`, teardown, HOST and the
closing scan. A selected single path intentionally leaves completeness
failed (exit 1); unrelated selections admit no login and skip completeness.
Plan 30–60 minutes for the pair with warm images and a saved Slack session,
plus first-time setup; the wizard deadline is 15 minutes and each channel
reply deadline is 180 seconds. These are estimates, not measured native
results. Test 78 remains the separate local serving-feature/N3 gate.

### Check 28: the reboot is a container restart

The plan reboots the test host and relies on a crontab `@reboot` line to start
the server. The container has no cron, so the runner stands in for both:

- **The boot mechanism.** At the start of Check 28, the runner creates
  `~/cscb-live/.start-at-boot` in the container. The entrypoint runs at every
  container start. When the marker exists, it starts
  `claude-slack-channel-bots start` as `testuser`, with no token variable and
  no `SLACK_STATE_DIR`, and logs to `~/cscb-live/boot-start.log`. The adapted
  pre-flight doesn't require `crontab`.
- **The reboot.** `docker restart`, with a 20-second grace period. Every process
  in the container ends (the server, tmux and the bot Claudes) with no
  `stop --stop-bots` first. The container's disk survives, as a host's would:
  the state directory, the record, the pending file, the agent-director store
  and the installed package.
- **Which boot.** The entrypoint numbers every container start (boot 1 at the
  first start, one more per restart) and records `<boot> ok` when that
  start's work is done. After the restart, the runner waits for the new boot
  number, so it never mistakes the previous boot's record for this one.
- **B's pending credentials change.** In the plan's step 2, before the
  reboot, the runner generates a new app-level token for B
  (`cscb-live-rotated-<RUN_ID>`) in the browser, rewrites B's credentials file
  on the host, and records the new token's name in `apps.json` at once. The
  container sees the change through the mount. In step 7, after the reboot
  and the personas' answers, the runner revokes B's older token, by the name
  `apps.json` recorded for it before step 2. Each run so rotates from the
  token the last one left.

After the restart, the runner allows up to 10 minutes for the start summary,
then up to 6 more for each persona's `Session connected` line, since a
persona whose launch waits on a `working` row connects after the summary.
Then it checks the plan's steps 5 to 8.

Right after the restart, Slack can be unreachable for a persona for a moment
(run 6: A's Socket Mode open timed out after 10 s and answered 5 s later).
The start then counts that persona in `not brought up`, logs its
`persona-slack-unreachable` line and, once Slack answers, its `cleared:` line
and `persona "<name>" (key=<key>): up after its bring-up retry (Slack) —
launching`. When each persona the summary counts as not brought up did that
and then connected within the wait, step 5 accepts the summary's
ending `0 failed, <n> not brought up, 0 not reconnected, 0 latched, 0
retrying, 0 waiting on a live-row sequence, 0 held on invalid flags, 0 fresh
as retired keys` and those personas'
Slack-unreachable lines up to their retry, and records each in a note. A
persona that never came back or never connected, a count that doesn't match,
any other failure line (a credentials one, a later Slack-unreachable one,
another persona's) and a directory retry still fail the check. A guarded
restart elsewhere accepts none of it.

### The prompt guard

A bot Claude sometimes runs a command nobody asked for, and its permission
prompt then waits for an answer that never comes: in run 6, A ran `env` in
Check 12 to look itself up, and every later check that needed A failed
behind that prompt. The prompt guard (`ci-live/checks/prompt-guard.ts`)
denies the prompts no check expects, so one detour can't cascade:

- **Checks declare their prompts.** Before it posts what raises one, a check
  declares the persona and the command it expects:
  Check 5 (`permission-check.txt`, `permission-check-2.txt`), Check 18
  (`dm-prompt-c.txt`), Check 22 (`dm-prompt-b.txt`), Check 23
  (`prompt-a.txt`, `prompt-b.txt` and any further prompt of B's, which it
  denies itself) and Check 27 (`removal-prompt.txt`, left open on purpose:
  it later clicks it to prove it inert). Each check waits for and clicks
  only its declared prompt, not a detour's.
- **Every 10 s** the guard reads the new lines of the container's permission
  trail and groups the prompt posts by request token (a server restart posts
  an open prompt again: the latest copy is the one clicked). A decide that
  succeeded (its `result_class` `ok`, or `ErrAlreadyDecided`), a closing
  message update or a reconciled closure resolves a prompt. A refused decide
  (`ErrRelayFallenBack`, `ErrNoOpenPermissionRequest`, `ErrInvalidFlags`, an
  agent-director outage …) and the message updates that show an
  `ErrRelayFallenBack` or `ErrNoOpenPermissionRequest` refusal leave it open,
  so the guard still tries to deny it. A prompt whose relay window has
  elapsed can only be answered at the persona's tmux pane, and one
  agent-director refuses as having no open request it will answer takes no
  verdict, so neither of the
  guard's ways can deny them; the note then says it could not be denied, and
  why.
- **An unexpected prompt is denied.** An open prompt that the running check
  did not declare and that is older than 15 s is denied: Deny clicked on its
  latest copy, or, when the click fails or no copy reached Slack, a guarded
  `agent-director decide … --decision deny` in the container. The guard
  leaves the running check's own declared prompts alone.
- **A check's leftovers are denied when it ends.** Every prompt that appeared
  while a check ran and is still open when it ends is denied, however young,
  except one it leaves open on purpose (Check 27's), which is never denied.
- **A denial is a note, never a FAIL.** Each is a run note naming the check,
  the persona and the command (through the redactor), and an entry of
  `promptGuard` in `results.json` and of the "Prompt guard" section of
  `results.md`. A prompt is denied once; a denial that failed is noted and
  not retried.

The guard runs from the first plan check to the last, and stops before
Teardown. Its clicks go through the same browser page as the checks' own,
one flow at a time.

### Outputs

Each run writes to `$TMPDIR/cscb-ci-live-<RUN_ID>-XXXXXX` (`/tmp` when
`TMPDIR` is unset), outside the repo. The directory is mode 700 and its files
mode 600.

| File | Contents |
|---|---|
| `verdict.txt` | One line: `PASS`, `FAIL: <check>: <reason>` (`FAIL: memory watchdog: <reason>` when the watchdog stopped the run) or `NOT RUNNABLE: <reason>` |
| `results.json` | Every check with its status, reason, evidence, notes and duration, the prompt guard's report under `promptGuard` (the prompts seen, how many were denied, and each denial's check, persona, command and how), and the memory watchdog's report under `memory`: the sample count, the limits, the peaks and any stop reason |
| `results.md` | A per-check table with evidence, then one row in the testplan's Results-table format, ready to paste, then the prompt guard's denials under "Prompt guard", then the watchdog's peaks under "Memory (the watchdog's peaks)" |
| `run.log` | Every progress and detail line, redacted |
| `container.log` | Redacted Docker logs when available and cleared for publication |
| `container-logs/` | Diagnostic copies and `index.txt` when available. Guided runs require the checks below. |

The [collector](../ci-live/lib/container-logs.ts) attempts collection once
before removal or stop, including on failure, signal, watchdog stop, dry run
or `--keep-container`. Use agent-director alone for agent state.

| Collection order | Files and limits |
|---|---|
| Live persona panes | `pane-<key>.txt` for `persona_a` through `persona_d` with a live `slack_bot_<key>` session. Screen and last 200 history lines (`tmux capture-pane -p -J -S -200`), up to 2 MiB each. |
| Container logs | `server.log` and rotations, `startup-errors.log`, `cron.log`, `permission-trail.jsonl`, Check 28's `boot-start.log`, `agent-director-errors.log` and `agent-director-ad-trail.jsonl`. Last 20 MiB each on a real run. |
| Claude transcripts | `transcript-<key>.jsonl`, last 200 whole lines up to 2 MiB from the newest regular transcript directly in that persona's project directory, even after session exit. |

Each fixed read-only `docker exec` gets 30 seconds, or 5 for tmux.
A tmux timeout ends pane capture so server logs can follow. The collector
skips symlinks, keeps only whole lines and [redacts](#secrets) panes and
transcripts across wraps, including 10-character secret fragments.

Ordinary runs copy directly to results, waiting up to 60 seconds or 15 on
a memory watchdog stop. Check `index.txt` for missing, cut, skipped or failed
copies and `run.log` for errors. Ordinary copy failures leave the verdict
unchanged, but the closing scan checks all published files.

For Guided Setup, [GuidedClose](../ci-live/lib/guided-close.ts) shares the
same 15-second urgent or 60-second ordinary budget between raw-scan
certification and collection. Incomplete certification or timeout permanently
fails the check and withholds diagnostic copies. Retirement proceeds promptly
under the lease.

The runner buffers diagnostic copies privately. After verified removal and
the host login postcheck, it scans results and Docker logs, validates the
whole pending batch before publishing any of it, and rescans before unlock.
The final scan covers later output with the retained in-memory secrets.

Cancellation fences continuations from pending
operations and helper returns, preventing further Slack/native work,
additional closers and late success. The runner still attempts to restage
D on exit. Late results cannot restore certification or delay
retirement.

Raw native transcripts and scratch Agent Folders are never
exported. The GS rows live
in the per-check table and `results.json`, without changing the historical
Results columns.

Retain safe wizard/Bot identities, nonce/signature-rule
evidence, both channel/input/reply timestamp tuples and complete scan
counts, along with package commit/version, image qualification and the
pair/teardown/HOST/closing-scan results. Omit `--clean` for acceptance runs.

Keep timestamps, conversation IDs and redacted logs free of tokens.
For detached runs, carry the [live skill's](../.claude/skills/ci-live/SKILL.md#procedure)
`SESSION`, private `LOG` and first-line `RESULTS_DIR` across calls.
[Confirm a check PASS](../ci-live/README.md#6-run) (exit 0) after the closing scan,
including when `--clean` removes results.

Failed checks, interruptions and runner errors exit 1. A refusal exits 2
and can log `ERROR: not runnable: …` without naming the file or variable.
A refusal or runner error can leave only a verdict and log, so relay
just the safe reason and follow the
[recovery instructions](#refusals-and-recovery).

For other refusals, check the [lock](#one-run-at-a-time), [prerequisites
and provisioning stage](#what-a-run-does), [secret file permissions](#secrets)
or [sign-in code](#the-test-mailbox) indicated by the safe reason.

### Command line

| Command | Does |
|---|---|
| `bun ci-live/run.ts` | The full live run (allow the existing 2–3 hours plus an estimated 30–60 minutes for the GS pair; an agent runs it detached, as `.claude/skills/ci-live/SKILL.md` describes) |
| `bun ci-live/run.ts --only GS-claude,GS-codex` | Required same-run native setup pair and `GS-complete`; add the staged `--agent-director-binary` option as described above |
| `bun ci-live/run.ts --only GS-claude` / `--only GS-codex` | One-path diagnostic: `GS-complete` fails even if the selected path passes, exit 1 |
| `bun ci-live/run.ts --dry-run` | The dry run |
| `bun ci-live/run.ts login` | Signs the test human in. If Slack wants an emailed code, it reads it from the test mailbox first and asks on the terminal only when the mailbox gives none (that prompt needs an interactive terminal) |
| `bun ci-live/run.ts login --second` | The same for the second account (`second_user` in `live.json`). It first reads an emailed code from the test mailbox (only Slack mail sent to the account's own address counts) and asks on the terminal only when the mailbox gives none. For a code-only account it requests the code on the workspace's email sign-in page; a reCAPTCHA there stops it (exit 2) |
| `bun ci-live/run.ts mailbox --latest\|--forwarding [--show-body]` | Shows the test mailbox's newest message, or its newest Gmail forwarding confirmation with the confirm link (see [The test mailbox](#the-test-mailbox)) |
| `bun ci-live/run.ts config-token --rotate` | Rotates the configuration token pair once (see [Maintenance commands](#maintenance-commands)) |
| `bun ci-live/run.ts apps --list` | Lists the test human's apps and which `apps.json` records |
| `bun ci-live/run.ts apps --delete-strays` | Deletes the stray test apps: named "CSCB Test A" to "D", not in `apps.json`, in the test workspace |
| `--provision-only` | All provisioning stages, then validation. Success logs `provision: done` without a check verdict. |
| `--stage apps\|install\|tokens\|channels` | One provisioning stage only (not with `--dry-run`) |
| `--only 5,12` | Only these checks; the pre-flight, install, setup, Check 1, 29a, Teardown and HOST still run, and Check 34 when any of 30 to 33 is selected. With neither GS path selected, completeness is skipped and no Codex login is admitted; the other checks report `SKIPPED (not selected)` |
| `--keep-container` | Only without Guided Setup. Keeps the container for inspection. On a [watchdog stop](#memory-bounds) the runner tries to stop it. |
| `--clean` | Removes the results directory when the checks pass |
| `--create-apps` | Lets a real run create the four apps although no `apps.json` exists (only when the apps are really gone) |
| `--agent-director-binary <path>` | The agent-director binary a run or a dry run stages in the live image, checked by reading only and never run on the host (see [The live image's agent-director](#the-live-images-agent-director)). Without it, the host's binary is staged. Not with `--provision-only` or `--stage`, nor with `login`, `mailbox`, `config-token` or `apps`, which build no image; a refusal names the option's position and never repeats the path |

### Reruns

- **A fresh container every run.** After interruption during a Guided path
  or Check 25, the next real run restores D's mounted credentials to
  `credentials-staged/` before provisioning.
- **Workspace state is reused.** The apps in `apps.json` are reused (re-created
  only when deleted), installs and app-level tokens are kept until Slack
  refuses them, and channel membership is re-checked. Each rerun rotates B's
  app-level token once more in Check 28, under a name with the run's ID.
- **An unfinished create is picked up.** A rerun after a run that stopped
  mid-create adopts the app that create made, or creates it when there is
  none (see [What a run does](#what-a-run-does)).
- **The plan's rerun branches.** Check 18 finds C's DM from an earlier run and
  records "rerun". Checks 14, 16 and 20 run on every run with the same
  second account: Check 14's first-time user is new to this run's fresh
  server, and Checks 16 and 20 judge the account's DM with A only from the
  check's first ask on. Checks 14 and 20 note whether their DM was reused
  from an earlier run (see [What runs per check](#what-runs-per-check)).

## Out of scope (future work)

Publishing `cscb-ci-base` to a registry (GHCR or similar) so fresh hosts pull
instead of build — tracked under DR-3 of the contract.

## The scheduler lanes (lane 2b and the heavy run)

The development-only `scripts/sched-lanes/` kit runs test-1, the 17 burst
workloads in ascending order and test-31 last in one exclusive 5-CPU timing
batch, alongside the commit-derived heavy Claude inventory on scheduler hosts.
Leads must use this kit for scheduler bursts (the AD gate kit for AD release
gates): no ad hoc burst submissions, shared 5-CPU bursts or separate ACK job.
Test-41, Test-78 and the commit-derived heavy Codex trials belong on
**gmahoney-test2**, in local disposable containers using that VM's own login.

None runs on dev2. The kit is excluded from the npm package.

Both the lane/heavy contexts (including candidate builds) and the Collab1
base kit stage the archived `docker/install-real-codex.sh` at the same path,
mode 0644 for invocation by Bash. That one regular, nonempty file carries
all installer pins and the verifier.

The remote helper compares its bytes with the uploaded tree. Missing, linked, empty or mismatched inputs and
incompatible archived Codex runners cannot supply current evidence.

### Commands and evidence

The derived `plan.json` records `integrationScripts` excluding repeated test-1
bootstrap and an exactly-once integration workload partition. Test 75 belongs
to `otherLanes.local`, outside Lane 1; commits predating it have an empty Local
list. The kit schedules only its burst/heavy/Codex jobs, not `otherLanes` entries.

Run Local Test 75 separately in one network-capable disposable-container
`/ci test-75` invocation on the published runtime/client. It requires the exact published 0.19.4 bridge and verified
historical AD artifacts; retain its code/package/runtime/client identities,
SELECTIVE verdict and evidence location alongside the other lanes at the same
commit. See [Test 75 and the complete partition](../tests/README.md#two-lane-integration-procedure).

Use a full 40-hex commit and a new output directory. The driver archives that
commit, packs it with `npm pack --ignore-scripts`, imports its classifiers
and matrix, resolves Claude runtime-latest once, and generates self-contained
image contexts. No working-tree source, credential, AD checkout or host path
enters those contexts. Public AD downloads retain the commit's SHA-256 pins.
The kit pins the 0.10.0 binary directly and refuses another
`AD_PREV_VERSION` until its digest is reviewed; that release has no
`SHA256SUMS` asset. The Bun and NodeSource bootstrap steps follow the archived
base recipe unchanged, using the same policy as `/ci`.

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/run-dir --dry-run
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/run-dir --resume
```

`--dry-run` does the public runtime-latest lookup and prepares contexts, but
submits nothing. Real submission first passes the same pinned AD release check
as `/ci`. An admission failure submits nothing. The default parts are
`bursts,heavy,codex`; `--parts bursts` or `--parts bursts,heavy` can prove a
subset, but without script selectors overall PASS always requires all three parts.

For preparation and resume, [`planningRefusalReason()`](../scripts/sched-lanes/plan.ts)
matches the entire error against `planningRefusals()`. The kit covers
inventory, selection, models, runtime-latest, candidates, archives, contexts,
output, locks, resume and collab1, including the [proof paths](../scripts/sched-lanes/collab-proof.ts).

The stdout failure line, `verdict.json` reasons and `report.md` use the same
reviewed literal when artifacts are written. Arbitrary commit, native and
derived error text becomes `preparation/resume failed`; only complete list
entries match, including for proof messages. An outer driver failure also
prints `sched-lanes: <safe reason>` on stderr in both full and selective
modes, with that same generic fallback for unmatched exceptions.

Outer-failure artifacts are written only after taking the output lock and
confirming there are no prior plan, job, command, verdict/report or collab1
state/evidence records. Otherwise the failure is reported only on stdout
and stderr, preserving existing records. If artifact writing fails, the
original safe reason and exit 2 are preserved.

Merge argument/directory dispatch reports a listed fixed refusal or
`invalid merge directory`, exits 2 and writes no result artifacts at that
boundary.

Without script selection, the operator runs the separate Codex entry from a
dev2 shell that has the bastion configuration and pinned SSH key, using the
same commit/output:

```sh
bun scripts/sched-lanes/collab1-part.ts FULL_40_HEX_COMMIT --output /absolute/run-dir
bun scripts/sched-lanes/sched-lanes.ts merge /absolute/run-dir
```

After collection, `collab1-part.ts` can report
`runner or setup failed (see collab1 manifest)` even when the manifest
says PASS. Check the merge report (`report.md`) for the specific refusal.

When the checked manifest carries a matrix failure record, the
`SCHED-LANES-COLLAB1 FAIL` line appends `heavySite=<site> withhold=<withhold>`.
It appends ` login=<site>` when `heavySite.login` is present, followed by
` trial=<trial> outcome=<outcome>` when the record carries trial details.
Merge includes that same detail in its failure reason, final stdout and
`report.md`.

The operator entry selects `--shards 2 test-41-fmk-real-codex.sh test-78-fmk-real-codex-bot.sh` in the archived `ci-run.ts`. Its canonical script list is test-1/test-41/test-78, with test-1 first in each dedicated shard, for four physical script executions.

Require `SELECTIVE (test-1 test-41 test-78): PASS`, reader exit 3 and the [Test 78 first-delivery proof](#test-78-first-delivery-proof). This selective result contributes to the combined gate and cannot establish a full-suite PASS on its own.

Receipt-capture output, when retained, is collected at `collab1/evidence/lane/shard-N/test-78-fmk-real-codex-bot.sh.evidence/receipt-capture/receipts.json`. This bounded projection supplies the [current three-Start fixtures](../tests/README.md#codex-gate-and-heavy-ai); its capture coverage and native verdict are separate from transfer verification and the required inline first-delivery proof.

The main driver never uses SSH. The operator command uses plain
`ssh gmahoney-test2` and `scp`, with no host-key options, and streams a clean
archive to a new run directory.

`--resume` only collects an existing attempt. Host-key or bastion failures
give FAIL and both commands leave `known_hosts` unchanged.

Before copying evidence, the sender checks names, complete relative paths
and contents against values retained in memory across both runners, in raw bytes and
[normalized text](#credential-checks). Before certifying PASS or FAIL, it
rechecks the assembled export and runs the full [detector](../ci-live/lib/credential-text.ts)
with the staged [scan helper](../scripts/sched-lanes/collab1-scan.ts).

On first collection and resume, the [isolated verifier](../scripts/sched-lanes/collab1.ts)
repeats the pattern scan on the sender before SCP, without loading retained
modules or preloads. Missing or unsafe kit files stop collection.

The sender checks the commit and single-link regular manifest (64 KiB maximum)
and returns only approved fields. Never fetch the raw manifest.

| Remote result | `laneExit` / `reportExit` / `heavyExit` | Evidence available to collect |
|---|---|---|
| Complete PASS | `0 / 3 / 0` | Lane, logs and heavy results |
| Certified script FAIL (`Codex lane test failed`) | `0 / 1 / null` | Lane and logs only. Safety checks must pass, CI must signal a script failure and the report must match the selective FAIL verdict. The heavy job never starts and the gate fails. |
| Other FAIL | Varies | Status only. `exportHash` is `null`. If safety is uncertain, follow the [remote recovery instructions](#collab1-login-recovery). |

The three exit values alone cannot authorize transfer.
For either export, the sender, receiver and merge verify the [v2 digest](#resume-and-combined-verdict).

The receiver checks the destination, preserves modes with `scp -p` and
verifies existing evidence without overlaying a differing copy.
Transfer failure authorizes neither local sign-in nor relaunch.

Merge independently scans the copy. In `lane/results.json`, pattern scans
treat only CI's exact writable login mount as metadata.

In `lane/runner.log`, the bind and bare `--env CODEX_HOST_CONFIG_KEYS` count
as metadata only in a Docker argument array matching the CI log format.
Records outside that format are scanned unchanged. The scanner still checks
paths and surrounding text and rejects `CODEX_HOST_CONFIG_KEYS=` assignments
without altering evidence.

`collab1-state.json` records these phases:

| Phase | Meaning and next action |
|---|---|
| `unlaunched` | Saved before archive unpack; retained through kit upload. No runner launch was attempted. Plain rerun and `--resume` refuse locally; use the sibling-directory recipe below. |
| `starting` | Saved immediately before the launch SSH call. Launch is uncertain, including after a lost reply; use `--resume` to collect only. |
| `started` | Launch SSH call succeeded; use `--resume` to collect the existing run. |
| `collected` | Collection and evidence validation finished; this phase alone does not mean PASS. `--resume` may collect the same run again. |

For local planning or transfer exceptions, the operator's
`SCHED-LANES-COLLAB1 FAIL` line and, when writable, `collab1-failure.json`
use the same exact refusal list, with `collab1 preparation or transfer failed`
for unmatched errors. These failures exit 1. If the failure file cannot be
saved, the line adds `; failure report could not be saved`.

The fixed recovery refusals are:

| Condition | Exact reason |
|---|---|
| Plain rerun or `--resume` with `unlaunched` | `collab1 never launched; use a new empty sibling output directory, then merge --collab1-dir` |
| Plain run with an upload directory and no state file | `collab1-upload exists without collab1-state.json; use a new empty sibling output directory` |
| `--resume` with no state file | `collab1 has no recorded run to resume; use a new empty sibling output directory` |
| Collection reports that the runner never started | `collab1 runner never started; check launch.log in its run directory on collab1 if present, then use a new empty sibling output directory` |

For every pre-launch dead end, including archive preparation, SSH/unpack or
kit-upload failure, interrupted upload, an orphan upload directory or missing
state, preserve the attempt and follow the sibling-directory recipe below,
then `merge --collab1-dir`. For the never-started refusal, check the remote
`launch.log` only if present, then follow that same recipe. Never restart an
attempt in place or remove its state/upload evidence to bypass a refusal.

The remote parent and each run directory are mode 0700. Archive extraction
and the runner use an explicit `umask 022`, retaining checkout modes (0644
files, 0755 executables/directories) for container inputs and generated
contexts.

After SCP, the plain kit is made readable and its directories and executables
traversable/executable before launch. The evidence directory stays 0700 and
the manifest 0600 through their explicit creation modes.

For an approved second attempt, use a new empty sibling output directory;
the standalone operator command needs no scheduler `jobs.json` there:

```sh
bun scripts/sched-lanes/collab1-part.ts FULL_40_HEX_COMMIT --output /absolute/run-dir-collab1-a2
bun scripts/sched-lanes/sched-lanes.ts merge /absolute/run-dir --collab1-dir /absolute/run-dir-collab1-a2
```

`--collab1-dir` selects only that directory's `collab1/` evidence. It never
falls back to the scheduler directory's `collab1/`, or overwrites or removes
the first attempt.

The selected directory must exist, be absolute and differ
from the scheduler directory (including through a symlink). All manifest,
commit, digest, secret-scan and coverage checks still apply. Both verdict and
report record the selected `collab1/` path.

Without the option, merge uses
the scheduler directory's `collab1/` as usual. An existing
`collab1-state.json` refuses a fresh operator start. `--resume` collects only
an attempt in `starting`, `started` or `collected`; `unlaunched` refuses
without SSH/SCP and requires the new empty sibling directory above.

The two Codex gates and `--codex-only` require no Claude key or judge.
The remote helper refuses before running any child if its login-shell
environment contains any `CI_ANTHROPIC_*`, `ANTHROPIC_*`, `CI_OPENAI_*`, `OPENAI_*` or exact `GH_TOKEN`
variable, including an empty one. Other `GH_TOKEN`-prefixed variables are
omitted from every remote child environment. The operator transport forwards none.

For a proof comparing the new runner with an older scheduler commit, the
operator may run collab1 at a different full SHA and explicitly request:

```sh
bun scripts/sched-lanes/sched-lanes.ts merge /absolute/run-dir --collab1-commit FULL_40_HEX_COLLAB1_COMMIT
```

Combine `--collab1-commit` with `--collab1-dir` when that proof uses a separate
attempt directory.

This proof-only option compares the Git objects for the [complete input
list](../scripts/sched-lanes/collab-proof.ts) across both commits. It covers
tests, fixtures, the runner and durations, installer and entrypoints,
login and scan helpers and the proof reader. Any difference or missing
object refuses the merge.

The verdict records `proofOnly: true`, both commits and each matching object
hash, and the report labels it as proof only. It is not a release gate. Normal
merge requires the same commit in all three parts and never infers this
exception from a manifest or an earlier merge.

Only complete mismatch messages derived from that list may be reported.

Collab1 provides Docker, its existing owner-1000/mode-0600 Codex sign-in and
`model = "gpt-6.1-sol"`, plus Bun on `~/.local/bin` (1.4.5 satisfies the
repository's `>=1.4.1` requirement), git, node and npm. No Claude key,
GitHub token or AD checkout is required or forwarded by this kit. The remote
helper uses a login shell with `~/.local/bin` on PATH, then gives runners
only PATH, HOME and a private TMPDIR. It checks the model with the commit's
own config reader before each runner, never edits the config, and uses the
containers' pinned Codex, never the VM's host Codex binary.

The remote helper builds the base from public pinned AD assets with
`--network=host --progress=quiet`, then runs the commit's two-gate
`ci-run.ts` selection before `real-agent-matrix.ts --codex-only`.
Each takes a [host-local lease](#codex-admission-login-and-scratch-lifecycle).
Keep logins and masking sets off the network and out of kits and scheduler jobs.

For Docker registry/API timeouts, ask the sysadmin about mtu=1460.
Test containers retain the default bridge.

#### Test 78 first-delivery proof

For a combined PASS, keep the complete certified log at
`collab1/evidence/lane/shard-N/test-78-fmk-real-codex-bot.sh.log`.
The [copied evidence reader](../scripts/sched-lanes/collab1.ts) checks eight
matching lines in order, alongside the existing [login and cleanup proof](#codex-admission-login-and-scratch-lifecycle).

1. One `recorded: codex-bot native=<release> model=gpt-6.1-sol` must match the independently [verified 0.179.0 image](#what-the-base-holds).
2. One `recorded: codex-bot first-run` must bind `id` and `began` to `install.selected` and `install.release` with the same `version`, `target`, `archiveSha256` and `executable`.
3. Require three `recorded: codex-bot first-delivery` checks with `verdict` equal to `PASS`, each followed by its own `recorded: codex-bot <leg> PASS`. The `kind` and `leg` pairs are plain `spawn` / `delivery-strict`, `resume` / `restart-clean` and finished-ID `reuse` / `switch-codex`.

Each check's `run` must equal the `first-run` ID and its `version` must match the
release. Require `dispatch` equal to 1, `receipt.seq` equal to `firstSeq` and
`receipt.binding` equal to `binding`.

See [Test 78](../tests/README.md#serving-codex-bot-test-78) for the exact fields,
offset and time bounds. Keep this proof in the log without a sidecar,
raw rollouts, pane text or login material.

For PASS, the whole log is limited to 32 MiB and `lane/status.json` to
64 KiB. Status must have `phase` equal to `merge` and match `lane/results.json`
on `runId` and `pid`. Test 78 needs `failLine: null`, no `notrunReason`,
no recorded leg failure and no line beginning with `FAIL:`.

The measured lane must fit the remote attempt and deadline, allowing up to
999 ms for the whole-second status start. Test 78 needs a positive duration
in whole milliseconds that fits after the image build. All proof times must
fall within the lane bounds, with `began` no earlier than the first possible
build finish.

From `began` through the latest `enterAt`, `receipt.deliveredAt` or
`receipt.completedAt`, allow less than 1 ms beyond the measured script
duration for truncation. Preserve fractional Enter times. Delivery and
completion must also fit within one lane duration minus build time from `began`.

A native line alone, an old PASS log, historical 0.166.0 proof or inconsistent
checks cannot qualify. If first-delivery validation fails, merge reports
`collab1 part missing or invalid: collab1 test-78 first-delivery evidence invalid`
in `report.md` and withholds both native proofs and all 15 heavy results.

During collection or `--resume`, an oversized Test 78 log or lane status
in a PASS export makes `collab1-part.ts` report
`collab1 test-78 first-delivery evidence invalid` before comparing digests.
Earlier identity, integrity and scan failures keep their own reasons.

A certified failed lane still supplies diagnostics without this PASS proof.
The 15 heavy trials remain a separate requirement for a combined PASS.

### Candidate agent-director dist

The committed 0.22.0 client/runtime meets the serving floor without an overlay. Use the retained overlay mechanism for future candidates. A candidate record relaxes exact package-pin equality and version syntax only. Package checks still enforce native minimum → Phase 1 → Agent Delivery → Codex Bots, plus content, hash and runtime identity checks. A published dist used through this overlay still yields SELECTIVE/non-gate evidence; it does not replace final published gating or authorize a candidate on the native collab1 Codex route.

For an AD release candidate, add `--ad-candidate-dist ABSOLUTE_DIR` to the
run command. As with `/ci`, supply the option once, with a separate absolute
directory value containing no ASCII control characters; `--ad-candidate-dist=DIR`
is refused. Quote paths containing spaces.

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/candidate-run --ad-candidate-dist /absolute/ad-dist --dry-run
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/candidate-run --ad-candidate-dist /absolute/ad-dist --resume
```

The dist requires readable regular files `agent-director` and `client.tgz`;
`agent-director-admin` and `install.sh` are optional and must also be readable
regular files when present. Symlinks and other non-regular inputs are refused.

The archived commit must carry `docker/ad-candidate-overlay.sh` and
`tests/integration/fixtures/install-candidate-client.sh`. The kit uses those
copies and never executes candidate binaries or installers on the host.

The recorded dist files are copied into `ad-candidate/` in both lane and
heavy build contexts, with the archived overlay under `docker/` and the
client fixture under `tests/integration/fixtures/`. The plan in `plan.json`
and `jobs.json` records SHA-256 digests for the dist files and both helpers;
context hashes bind their staged bytes.

Each image has one classic Docker overlay block after the base recipe and
before the lane layer: `COPY` the inputs, check their SHA-256s, run the
archived overlay, then use `jq -e` to check `candidate_overlay == true`
and the recorded artifact hashes. Temporary overlay inputs are removed;
the installed candidate client tarball and release record remain for runtime
checks. No BuildKit named context or `--mount` is used by this kit.

A recorded run nonce and per-job cache key make each job execute its overlay
block so its own `build.log` carries the identity output. In the heavy
context, the copied `real-agent-job.sh` reinstalls the candidate client
immediately after its runtime `bun install /tmp/package.tgz`, before the
package/client check.

Normal `--resume` requires the same candidate option, path, file bytes and
optional-file presence, and verifies the retained copies. A changed dist is
refused before submission; the recorded nonce is reused.

`merge DIR` takes the candidate configuration from `jobs.json` and refuses
`--ad-candidate-dist`. It revalidates the manifest against the retained
lane/heavy copies and archived helpers, so the original dist directory is
not needed for merge.

Merge requires each required scheduler job's own retained `build.log` to
contain the overlay's actual identity output:

```text
candidate AD overlay: runtime=<version> commit=<AD commit> client=<client version> (local dist)
```

Missing, malformed, conflicting or inconsistent identities fail the merge;
a command line mentioning the marker is insufficient. The final line uses
the validated build identity:

```text
SCHED-LANES SELECTIVE PASS|FAIL <CSCB commit> (AD candidate <version> <AD commit>; client <client version>)
```

A candidate PASS exits 3. Candidate `--dry-run` prints
`SCHED-LANES SELECTIVE DRY-RUN`, labels identity as pending build, submits
nothing and also exits 3. Failures before a build also label identity as
pending build.

Candidate runs never exit 0; FAIL exits 1 and
preparation/admission/driver/INCOMPLETE failures exit 2. Invalid run arguments
exit 64. Invalid merge arguments or an unreadable merge directory exit 2.

INCOMPLETE retains the resume-only semantics below, with a `SELECTIVE`
qualification.

`verdict.json` records `selective: true`, candidate digests and the built
identity; `report.md` labels the run non-gate. Without script selectors, the
heavy summary is
`REAL-AGENT-VERDICT SELECTIVE PASS|FAIL` with derived counts and
`Codex not on candidate`.

The collab1 Codex part remains on released AD with its own login and is
reported as not on the candidate. Its existing coverage requirements still
apply without script selection; no candidate artifacts are sent to gmahoney-test2.

The pinned AD release admission check (`strictLatestAd`) also applies.
A candidate run, even with all parts passing, never replaces the ordinary
release gate.

### Per-script selection

Use run-only `--scripts N,...` for scheduler bursts. For heavy work, pair
`--claude-versions V1,V2` with `--heavy-scripts FILE,...`,
`--ai-criteria N,...`, or both. AI criteria require versions;
`--heavy-scripts` is optional when AI criteria are supplied.

Supply separate comma-separated values, with no whitespace, control
characters or empty entries; equals syntax, repeated options and duplicates
are refused.

`--scripts` accepts burst numbers, 31, or exact timing-script filenames from
the archived commit. Test-41/collab1, Codex, non-lane scripts and unknown names are refused;
a number and its filename in the same list are also a duplicate.

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/selected-run --scripts 44,45,31 --dry-run
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/selected-run --scripts 44,45,31 --resume
```

`--heavy-scripts` takes exact basenames from the commit's `HEAVY_SCRIPTS`.
Selected Claude versions must occur in its full planned inventory, including
the resolved runtime-latest value. The literal `latest`, unknown versions and
paths are refused; gate, AI and Codex filenames outside `HEAVY_SCRIPTS`
remain invalid for `--heavy-scripts`.

Run-only `--ai-criteria` accepts positive safe decimal integers without signs,
leading zeroes or duplicates. Each criterion must occur in the archived
commit's `AI_CRITERIA`; criteria are stored in that list's order, regardless
of command-line order. Any planned Claude version is eligible, including
versions outside the full run's AI container.

Heavy selection also requires the archived `docker/real-agent-job.sh` to
contain this exact support line once:

```bash
if [[ "${1:-}" == --keep-going ]]; then keep_going=1; shift; fi
```

Missing or unreadable files, symlinks, and missing or duplicate exact support
lines refuse planning with `Commit lacks heavy keep-going support` before
submission. Full runs and burst-only selections do not require this check.

For heavy-script selection, the archived `selectedClaudePlan` must support
its `heavyScripts` argument and return exactly three `default` trials per
requested script and version. A matrix that ignores that argument is refused;
the following requires a commit with compatible heavy-script selection:

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/selected-heavy --claude-versions 2.1.280,2.1.296 --heavy-scripts test-101-fmk-real-busy.sh --dry-run
```

AI selection requires the archived planner's AI-only criteria form to return
exactly three `opus` trials per requested criterion and version. The kit
checks the heavy-script and AI results separately, then combines each
version's heavy-script trials followed by its AI trials into one `sel-N`
job. A commit may support AI selection without supporting heavy-script
selection.

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/selected-ai --claude-versions 2.1.296 --ai-criteria 12,20 --dry-run
```

This plans six `opus` invocations in one job. Adding
`--heavy-scripts test-101-fmk-real-busy.sh` on a compatible commit gives nine:
three `default` heavy-script trials, then six `opus` AI trials.

The `opus` category uses `CI_ANTHROPIC_AI_MODEL`, which defaults to the required
`CI_ANTHROPIC_MODEL`; `default` trials use `CI_ANTHROPIC_MODEL`. Wrong-model
or missing result rows fail validation.

AI selection uses these fixed refusals without echoing selector values or
archived planner errors:

| Reason | Trigger |
|---|---|
| `Invalid or duplicate AI criteria selection` | Malformed, empty, unsafe or duplicate numeric criteria. |
| `AI criteria require Claude versions` | AI criteria supplied without versions. |
| `Unknown AI criterion selection` | Criterion absent from the commit's `AI_CRITERIA`. |
| `Commit lacks compatible AI-criteria selection` | Missing, throwing or incompatible AI planner, or mismatched invocation inventory. |

CLI validation failures exit 64 before creating output artifacts. Planning
refusals exit 2 before submission and retain the fixed reason in stdout,
`report.md` and `verdict.json` when written. Missing values, equals syntax
and repeated options retain the `Invalid option`/`Duplicate option` refusals.

The kit plans and checks the full inventory first, including the reviewed
floor and disk closure, before applying selectors. `plan.jobs` retains all
six full jobs; selected-heavy jobs have separate `sel-N` keys, disjoint from
the full inventory, one per selected version in canonical version order.
AI-only and combined selections use the same counterpart caps, timeout,
keep-going and collection deadline described below.

Selected bursts and/or test-31 form one `sel-bursts` job, stored as
`selectedBurstJob`. It runs test-1 once, only selected bursts in ascending
order and ACK last when requested. It keeps the full batch's caps and
exclusivity; its deadline sums only those selected estimates plus test-1.

Selected-heavy jobs inherit their full
counterpart's caps, scheduler timeout and image family, with a selected
matrix payload and separate job key. Their runner arguments add
`--keep-going` immediately after the latest flag:
`-- claude <version> <0|1> --keep-going <specs...>`, so a failed trial does
not stop the remaining trials from running and reporting.

Selected-heavy submissions also set
`SCHED_DEADLINE_S=<job.deadlineSeconds - 600>` (currently 10,200 seconds
within the three-hour scheduler timeout). At that deadline, `entry-heavy.sh`
kills the runner's process group, then attempts evidence collection and
prints `SCHED-LANES-HEAVY FAIL`.

The 600-second reserve gives collection time before the scheduler timeout;
the collector retains completed-trial evidence and interrupted-trial partial
files, and missing results still fail. Full-run plans,
contexts and submission commands, plus burst concurrency, isolation and
placement checks, remain unchanged.

Burst and heavy selectors may be combined. With explicit selectors,
`--parts` filters only that selected set, and an empty effective selection
is refused.

Without selectors, `--parts` keeps its full-gate requirements;
omitting parts cannot produce a selective PASS.

Selectors may also combine with `--ad-candidate-dist`. The same digest,
runtime client and per-job build-identity checks apply to every selected
scheduler job; candidate identity is reported only when an overlay is used.

`plan.json` and `jobs.json` persist canonical filenames, versions and supplied
numeric `aiCriteria` under `selection`, with generated heavy jobs stored
separately; `selectedBurstJob` records the selected timing batch.

Normal resume refuses changed, added or dropped selection members before any
scheduler call, including adding or dropping the entire `aiCriteria` field.
Numeric/name aliases for bursts and reordered equivalent lists, including AI
criteria, are accepted with the same selected plan.

`merge DIR` refuses all four selector options and reads the selection from
`jobs.json`. It rechecks the full inventory and selected job contents,
then validates only the selected jobs' retained evidence.

Use a fresh output directory to execute a selection with this kit;
submission-capable resume refuses a changed kit. This kit refuses resume and
merge of old seventeen-burst-job run directories, preserving their records.
Finish them with the kit at their own commit.

Compatible batch runs may be
merged by a later kit under the integrity checks below; merge never reruns
trials or supplies missing evidence.

Unselected jobs and parts are reported as `not selected`; evidence for an
unselected job fails. Script selection never includes collab1: do not run
the separate Codex entry or supply `--collab1-dir`/`--collab1-commit` for a
selected run, or create a `collab1/` evidence directory under its output.

For merged selected-run results, `verdict.json` records `selective: true`,
the canonical `selection` and per-job outcomes. Its `selectedCounts` and the
heavy summary count selected heavy invocations; `inventoryCounts` in
`plan.json` and `verdict.json` continues to describe the full inventory.

For merged selected-run results, `report.md` lists the selection and job
outcomes, so unexecuted work cannot be read as full coverage. With no heavy
work selected, the heavy verdict is `not selected`.

Preparation or resume failure verdicts include `selection` only after
canonical validation succeeds; earlier failures omit it. These failure
artifacts do not promise per-job outcomes, counts or a selection listing in
`report.md`.

Selected runs print `SCHED-LANES SELECTIVE PASS|FAIL|DRY-RUN <commit>`;
PASS and dry preparation exit 3, never 0. Verdict FAIL exits 1;
preparation/resume/driver/INCOMPLETE failures exit 2, invalid run arguments
exit 64, and invalid merge arguments or an unreadable merge directory exit 2.

Selection-only output has no AD candidate suffix; combining selection and an
overlay retains the candidate identity suffix and Codex-not-on-candidate
annotation. Every script-selected run is non-gate, even if all available
scripts are selected, and never replaces the ordinary release gate.

### Scheduler jobs

| Work | Network and reason | CPUs / memory | Cgroups | Timeout |
|---|---|---|---|---|
| One `bursts` batch: test-1, 17 bursts ascending, test-31 last | off | 5 / 2 GiB | writable, private | summed formula below |
| Three Claude heavy jobs: commit-derived invocations | on: model gateway, storage.googleapis.com for Claude binaries, registry.npmjs.org for package dependencies | 2 / 2 GiB | readonly | 3 h |

The kit independently composes the expected heavy inventory from the archived
commit's exported constants in `scripts/real-agent-matrix.ts`, then compares
each container's ordered script/trial/model tuples with the commit's plan:

- Three Claude containers run in `MATRIX_VERSIONS` order, then runtime-latest.
  Each runs every archived `GATE_SLUGS` gate and every
  `HEAVY_SCRIPTS` entry except `test-103-fmk-real-latency100.sh`, once with
  model category `default`.
- Only the pinned `AI_VERSION` container adds the latency script once with
  `default` and three trials per `AI_CRITERIA` entry with category `opus`.
  Runtime-latest gets neither addition, even if its version equals `AI_VERSION`.
- Codex runs three `default` trials per `CODEX_AI_CRITERIA` entry on gmahoney-test2.

`GATE_SLUGS` must start with order, keys, compact, restarts, crash, mcp,
cron, fidelity and downgrade, in that order. Additional safe, unique slugs
may follow; slugs use lowercase letters, digits and hyphens.

For each slug, the kit resolves exactly one `test-N-fmk-real-<slug>.sh`
basename from the archived `tests/integration`, keeping slug order. Missing
or duplicate matches refuse with
`Heavy inventory disk closure drift: missing, unlisted or unsafe script`.
A broken reviewed prefix or an unsafe/duplicate slug refuses with
`Heavy inventory constants drift`.

The reviewed inventory is a floor: every reviewed script/trial/model tuple
must remain in its original container. The reviewed test-32 through test-40
paths remain part of that floor; renumbering them still refuses with
`Heavy reviewed inventory floor missing`.
Test 108 (`test-108-fmk-real-idle-wake.sh`) is in the declared heavy inventory:
one default-model invocation in each Claude container, selectable
with `--heavy-scripts` and `--claude-versions` (three trials per selected version).
It runs both timings and both pristine/setgid directory cases on fresh launches;
the AD 91091c04 setgid wake failure remains a failing verdict even when the
independent covered-held alert passes.

Disk closure requires every archived
`tests/real-agent/test-*-fmk-real-*.sh` to appear exactly where this rule puts
it and every planned script to exist as a regular file. Native-version,
duplicate, lane-partition and executor checks still apply.

Counts derive from the validated archive; the top-level plan has seven
jobs: four scheduler jobs (one timing batch, three heavy) and three operator-host
jobs (test-41, test-78 and Codex heavy). Lane 2b contains 20 workloads:
test-31, the 17 bursts and the two Codex gates, excluding repeated test-1.

The serving Codex gate adds no Claude or heavy invocation: the current heavy
population is `[18, 41, 19]` Claude invocations plus 15 Codex trials, 93 total.
Both Codex gates are excluded from native Claude discovery and version multiplication;
the five Codex heavy criteria still run three trials each.

Each operator-host integration job retains 4 GiB and 2 CPUs. Until a contained
measurement exists for Test 78, planning uses `/ci`'s supported 2,400-second
missing-duration estimate plus test-1, then the existing timeout formula;
this is an estimate, not native timing, and adds no duration-table row.

Expanded DM, instruction-edit and queued-switch coverage is expected to add
about 3–5 minutes; that increase is an unmeasured planning estimate.

Heavy invocation tuples and caps remain derived from the archive. Batch
planning intentionally changes full-plan/context/command bytes; planning
support alone establishes no passing native gate.

Run caps come from the target commit's `/ci` constants. Image builds are
uncapped, as in `/ci`; only runs are capped by the kit and reference runners.
The scheduler's `build_memory` allowance is external scheduler policy, not a
kit-imposed build cap; ask sysadmin if that allowance prevents a build.

A batch's in-job deadline is the archived runner's
`ceil(shardLimitMs(expected_seconds, null) / 1000)` seconds: currently
`max(1800, 2 × expected_seconds + 900)`. Expected time includes test-1 and
every assigned workload from `tests/ci-durations.tsv`, once each. The full
batch sums to 9,530 seconds: a 19,960-second runner deadline and a 343-minute
scheduler timeout.

Each batch has 20 GiB disk and a 1 GiB output cap.
The scheduler timeout is
`ceil((deadline_seconds + 600) / 60)` minutes, placing at least ten minutes
for shutdown and evidence collection outside the full runner allowance.
Heavy jobs retain the archived matrix's per-container timeout, currently
three hours.

Selected-heavy jobs stop their runner 600 seconds earlier for
evidence collection, as described under [Per-script selection](#per-script-selection).
Scheduler queue wait does not consume `--timeout`, which is the run timeout.

Every image uses tini, disables core dumps and creates the performance lock.
The generated burst entrypoint sets its writable test subtree's pids.max to
2,048 and reports a refused write as failure. Readonly scheduler jobs keep
4,096, looser than `/ci`'s 2,048: a regression spawning 2,049–4,096 tasks could
pass there and fail locally. Collab1's reference runners keep 2,048.

`BURST_ISOLATION` in `settings.ts` defaults to `exclusive-per-host`;
`BURST_PARALLEL_LIMIT` is 1. One timing batch stays outstanding through queueing
and execution. `BURST_HOSTS` lists gmahoney-test and gmahoney-test3, keeping
default burst placement off the dedicated Codex host gmahoney-test2.

| Mode | Submission and concurrency |
|---|---|
| `exclusive-serial` | Explicit unpinned option: one `--exclusive` batch; jobsched chooses an empty host or reserves and drains one. |
| `exclusive-parallel` | Compatibility spelling for the same one unpinned exclusive batch; no extra concurrency. |
| `exclusive-per-host` (default) | One `--exclusive` batch pinned with `--host` to a configured burst host; pinning may prolong queueing. |
| `shared-per-host` | Recognized for diagnosis; timing submission is refused. |

Exclusivity prevents other jobs from this scheduler sharing the host, not
unrelated processes or storage shared across hosts. Keep the 5-CPU driver
headroom and timing thresholds. Define-bug's two probe batches ran 49 and 57
minutes; no single-batch runtime measurement exists yet.

Queueing, builds
and host draining add time.

`BURST_HOST_MUTEX` stays null: a host mutex does not exclude other bots'
jobs. Enabling it delegates placement in per-host mode and retains
exclusivity and the single-batch limit. Heavy Claude jobs stay non-exclusive.

`CLAUDE_SECRET` permanently selects
`env:ANTHROPIC_API_KEY:CI_ANTHROPIC_API_KEY`. The driver reads only the named
plain inputs `CI_ANTHROPIC_BASE_URL`, `CI_ANTHROPIC_MODEL` and optional
`CI_ANTHROPIC_AI_MODEL`; it never reads or forwards host `ANTHROPIC_*` values.
Mapping to `ANTHROPIC_*` occurs inside the Claude container. There is no
OpenAI scheduler secret. `CODEX_HOST` and `CODEX_MODEL` name gmahoney-test2 and
`gpt-6.1-sol` in one place.

### Resume and combined verdict

Every scheduler job uses channel C0B1ZJJLJ9M, notify all and bot
horde_dev_claude_slack_channel_bots. Image labels carry the full commit and
part; scheduler names use a SHA prefix to fit its 40-character limit.
`jobs.json` holds `burstIsolation`, the packed commit's package hash and a distinct random
canary per batch key (`bursts` or `sel-bursts`), persisted before submission.

Each submit intent and its returned ID are persisted before waiting.
A lost submit response is an unconfirmed intent: stop for manual
reconciliation, never retry automatically. Resume checks the archived tree,
contexts, kit and plan and continues only recorded submissions and unstarted
host lanes.

Resume and merge require exactly the fresh `lane` and `heavy` digests.
Both inventories must pass before [v2 hashing](../scripts/sched-lanes/context.ts)
covers type, relative name and mode (including empty directories), plus
file size and bytes. File-only hashes cannot certify contexts or Collab1 exports.

Submission-capable `--resume` refuses a changed isolation mode
or kit; explicit
`merge` may use a later kit only after every recorded job is terminal and
every intent confirmed, preserves `jobs.json`, and records both
`kit.runKitHash` and `kit.mergingKitHash` in the verdict and report labelled
"merged by a later kit", with all existing integrity checks retained.
In both unpinned modes, `requested_host` must be absent/null, `exclusive` must be
true and `remote_host` must match a configured host by exact first label.
A queued job may have no remote host yet and still holds a burst slot.

A timing batch reporting absent or false exclusivity fails placement
validation, including at merge. An unconfirmed remote stop keeps its slot held.
When execution or resume observes completion, it records that host in
`jobs.json`; subsequent evidence must match it.

Merge itself stays read-only
with respect to `jobs.json` and checks the actual host even if completion
was not recorded before an interruption.

Per-host modes check the recorded host against `requested_host`;
`remote_host` may be the same short name or its FQDN with exactly that first
label. `exclusive-per-host` also requires `exclusive: true`.
The same validator requires actual `exclusive: true` and checks
final evidence in normal runs, resume, merge and proof-only merge; a terminal
placement mismatch always fails.

Mutex mode delegates host selection to
the scheduler, retaining exclusivity checks. Old seventeen-burst-job plans
are refused before status collection or
report replacement; finish them with their original kit. A compatible batch
record with absent/shared isolation cannot supply passing timing evidence.

A terminal build failure
releases its host lane even when no container exit code exists.

If the driver stops with a non-terminal or unqueryable recorded job, or an
unconfirmed submit intent, it prints
`SCHED-LANES INCOMPLETE <commit> <reason>; resume with --resume` and exits 2.
It writes no merged verdict and removes any prior derived `verdict.json`
and `report.md`, preserving `jobs.json`. This applies to `merge` too.
Reconcile an unconfirmed submit intent manually before resuming; never
resubmit it automatically. Final merge requires every recorded job to be
terminal and every submit intent confirmed. A terminal failed job, a missing
part or a driver error after jobs finish still produces FAIL.

Use a canonical runner-owned output directory separate from the login home.
[Collection](../scripts/sched-lanes/sched-lanes.ts) checks both IDs and the
sources `run.log`, `build.log`, `result.json` and `out/` under
`$HOME/.job-scheduler/jobs/<id>/`. It never looks up host login values.

Before copying, the collector checks incoming and retained names and contents
for private login entries and [credential text](#credential-checks).
Unsafe input leaves prior evidence untouched. A later result parse failure
can leave a checked log on disk, but both failures return `runLog: null`.

The retained `status.json` contains checked job, resource, placement and
outcome fields. The copy of `result.json` keeps only `oom_killed`,
`oom_notes` (empty or a fixed `OOM` marker) and `run_log.truncated`.
Each evidence item's status in `verdict.json` keeps only `state`, `terminal`
and `exit_code` when available.

Merge replaces `verdict.json`, `report.md` and heavy job JSON through
private temporary files. Failure JSONL starts fresh on each merge. Both
matrix and merge require an owned, single-link regular file for appends.

Merge retains logs and `/out` under `jobs/`. It checks scheduler state/caps/OOM,
exact lane protocol, result coverage, ownership and schedule evidence, heavy
matrix assertions and retrieved files for `[REDACTED:`. Missing, truncated,
unsafe, duplicate or extra evidence fails.

The batch retains its complete `/test-results` at `/out/runner/shard-1`.
Merge requires its expected canary and package hash, complete script evidence
and a well-formed dependency fingerprint. With one timing batch, the fingerprint
has no independent expected-value or peer-equality check.

A successful collection replaces `out/` so stale files cannot fill gaps.
Jobs copy hard-linked inputs independently. Collection never reads raw
scheduler inspection and refuses linked results or paths more than 64
components below `/out`.

Jobsched skips setuid, setgid, sticky and world-writable `/out` entries.
Jobs log original modes as `SCHED-LANES-EVIDENCE-MODE` before copying with
normalized modes. Lane merge ignores this prefix followed by a space and
treats every other `SCHED-LANES` line as protocol.

The runner's local Docker mount, namespace, image-ID and name-collision
checks are adapted to scheduler ownership: package/tests are baked into
per-job images from hashed archived contexts, results use a job-owned
`/out` volume, and the merge binds status to the submitted job ID, name,
context, network, caps and cgroup mode. Jobsched owns container namespaces,
image selection and creation/name failures. There is no host tarball/results
bind mount or common image ID across these jobs to compare. Fault injection
is not supported by the kit. Scheduler secret redaction is checked in every
retained file and log; no burst receives credentials.

`collab1/` holds a manifest binding commit, hostname, model, start/end times,
runner/report exits and evidence hash. Qualification requires the exact two-gate
invocation above, canonical test-1/test-41/test-78 passing rows and two distinct,
normally ended dedicated shards, with test-1 first in each.

Its optional `heavySite` holds a safe heavy matrix failure record or `null`,
for example `{"site":"container-create","withhold":"discard-after-lease-close"}`.
The record requires `site` and `withhold` and allows an optional `login`.
Only `site: "trials"` may also carry `trial` and `outcome`.

Readers accept earlier records without that pair and reject a lone field.
The nested `outcome` describes the trial failure. The manifest's own
`outcome` must be `"FAIL"`.

All fields use the [closed vocabularies](#matrix-failure-diagnostics).
Malformed or unknown values fail closed.
Duplicate decoded keys, including escaped spellings, are refused in the
manifest and nested `heavySite` before projection or validation.

Omit `login` when no login failure site was reported. A present `null`
or `"none"` is invalid.

The record is allowed only with outcome FAIL, `laneExit: 0`,
`reportExit: 3`, `heavyExit: 1` or `null` (a rejected matrix call), and
`exportHash: null`. Readers accept an omitted field from an earlier manifest
or `null`; neither supplies a failure site. The record is status only and
cannot authorize evidence transfer or establish PASS.

The sender rechecks the record against all retained mask generations before
writing the manifest. The [publication checks](#matrix-failure-diagnostics)
can omit `login`, use a safe null fallback or omit `heavySite` entirely.
With null or an absent key, collab1 FAIL and merge reasons carry no
diagnostic suffix; suppression cannot establish PASS.

Requested/effective/admitted/started shard counts must all be two, with no faults,
skipped checks, integrity failures or cleanup failures. The retained verdict and
JSON verdict must agree on `SELECTIVE (test-1 test-41 test-78): PASS`, with
report exit 3. Under `collab1/evidence/lane/`, merge checks the image proof
in `runner.log` against `results.json` and requires both shard logs' exact
[driver records](#codex-admission-login-and-scratch-lifecycle) and the complete
[Test 78 first-delivery proof](#test-78-first-delivery-proof).

Under `collab1/evidence/heavy/`, `job-codex.json` must agree with
`codex-image.id`, the successful stopped inspection in `codex-final.json`
and all 15 trial results in both `run.log` and `codex-docker.log`. Merge
checks the host and job proof, per-trial records, model, package digest
format and sole passing heavy verdict.

The lane and heavy images can differ.
`verdict.json` retains their proofs as `collab1.native.lane` and
`collab1.native.heavy`. The merged `job-codex.json` includes the heavy
`codexNative` and `version`.

For PASS, merge checks the ordered login proof for both gates and every
trial. Missing or mismatched Collab1 evidence fails the combined check.

Collab1 evidence exceptions use the same exact refusal list inside
`collab1 part missing or invalid: <reason>`; unmatched exceptions use
`incomplete evidence` as the detail. Coverage/selection verdict exceptions
also use that list, falling back to `preparation/resume failed`.

For runs without a candidate overlay or script selection, the final line is
`SCHED-LANES PASS|FAIL <commit>` with failure reasons.
Exit 0 means complete PASS (or a separately marked dry run); 1 means FAIL;
2 means INCOMPLETE or preparation/admission/resume failure.
Invalid run arguments exit 64.

Invalid merge arguments or an unreadable
merge directory exit 2. Candidate and script-selected runs use the SELECTIVE
forms above, with PASS and dry preparation exiting 3, never 0.
`REAL-AGENT-VERDICT PASS|FAIL (<Claude count> Claude + <Codex count> Codex invocations)`
covers the commit-derived inventory and appears on stdout and in `report.md`.

`plan.json` and `verdict.json` expose the same derived `inventoryCounts`:
`claudeByContainer`, `claude`, `codex` and `total`.
A full release check also requires the same commit's lane 1, lane 2a,
separate Local test-75 verdicts, identities and evidence, with test-31 PASS
already required inside the kit batch,
accounted against the derived complete population. Selective sub-results never
replace that combined gate or the outstanding Published-client FULL gate.

`merge DIR` reads existing kit results and never submits work; it neither
runs Local Test 75 nor establishes that external lane's pass.
