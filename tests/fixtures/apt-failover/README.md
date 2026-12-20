Live apt mirror-transport fixture for b.jjf, adapted for b.2i5's separate
download and local phases. Prepare a fresh context with one
command (use a new absolute destination):

```sh
python3 /absolute/worktree/tests/fixtures/apt-failover/prepare.py /absolute/scratch/apt-failover-context
```

Preparation copies this Dockerfile, server, verifier, scenario runner and the
worktree's canonical `docker/ubuntu-apt-install.sh` unchanged. It
prints the helper SHA-256; compare it to the build's `sha256sum` line. Existing
destinations and missing/linked helpers are refused.

No repository archive, credentials or model environment is needed. For
rotation and per-file, the scenario runner calls the real helper once; the
helper owns every apt retry and source rewrite.

The Main Agent submits this context with build network on and retains the whole
build log. No host Docker run is part of this fixture. All Docker instructions
support the classic builder.

Three separately asserted RUN steps cover:

1. Good-mirror control: install python3 through the helper with just
   archive.ubuntu.com, retaining its CSCB-APT records and requiring attempt 1
   success without a failed phase.
2. Outer rotation: `file` must start absent, then install through ordered local
   404, local silent and real mirrors. With `mirror+file`, 404 falls through to
   the silent endpoint inside attempt 1. Attempts 1 and 2 must fail update with
   exit 124; attempt 3 must lead with the real mirror and install successfully.

   Verify all three `order=` rotations, a local 404 response and a silent request.
3. Per-file fall-through: a distinct absent package, `ed`, must install through
   ordered local 404 and real mirrors **within attempt 1**. Require 404-response
   evidence, one update/configure/install/install-local/success sequence,
   no failed phase and no second
   attempt. Its success record still names the priority-1 404 mirror; that field
   describes the attempt, while APT chooses the actual per-file download host.

The rotation and per-file scenarios clear cached debs, start their own loopback
server with bounded readiness and cleanup, retain separate helper/server logs,
check the helper's exit status and verify the package with `dpkg-query`.
HTTP inactivity is 90s in these two scenarios, above the 30s update wall-clock
bound. The control explicitly uses a 10s HTTP inactivity bound.

All invocations explicitly set the stall window to 180s and its growth floor
to 262144 bytes. The window exceeds both the update cap (30s, or 60s for
control) and the 90s download cap, including their 5s kill grace. Thus the
explicit cap, rather than a stall decision, ends a silent update.

A `stalled`
record fails this cap-driven compatibility probe. This fixture does not test
the production progress watchdog; that needs separate stall/progress evidence.

Each winning attempt must finish four separately bounded phases in order:
update, configure (`dpkg --configure -a`), install (download-only), and
install-local (`--no-download`). Configure and install-local each have an
explicit 30s local bound and no progress test. Failed updates must reach
none of those last three phases.

Every invocation sets a total budget above
its accepted phase window and an outer watchdog above that budget plus kill
grace, keeping the fixture's expected update timeouts unambiguous.

The server never proxies requests. `/404` answers 404; `/stalled` logs requests
and sends no bytes.

| Step | Update/download/each local cap | Total budget | Accepted elapsed | Outer watchdog incl. kill grace |
| --- | --- | --- | --- | --- |
| Python control | 60s / 90s / 30s | 270s | 0–245s | 285s + 5s = 290s |
| Rotation | 30s / 90s / 30s | 310s | 59–285s | 325s + 5s = 330s |
| Per-file | 30s / 90s / 30s | 240s | 0–215s | 255s + 5s = 260s |

Accepted upper windows count a 5s grace per expected phase and 15s overhead.
Rotation includes three updates and only the winning install; its lower window
counts two complete 30s update deadlines with one second of clock rounding.
Control/per-file each allow one update.

All three allow one configure, one
download and one local install. The upper bound is
`attempts * (update + 5) + 2 * (local + 5) + download + 5 + 15` seconds.

Accepted maxima sum to 745s (12m25s), plus readiness and assertions. Even if
every invocation reaches its outer watchdog, the sum is 880s (14m40s), plus
up to two seconds of readiness, image pull, COPY and local assertions: well
below the 30-minute build cap.

The per-file verifier rejects a second attempt regardless of its elapsed time;
the explicit total budget and outer watchdog bound any unwanted retry path.

A successful build proves live mirror-transport update/timeout rotation and
per-file 404 fall-through plus fresh package installation against this real
mirror at that time. It does not prove every public mirror healthy,
install-error fallback, production budget adequacy, `/ci` or TLA certification.
Dry-check Python with `python3 -I -m py_compile`, the scenario script and
Dockerfile RUN bodies with `bash -n`; syntax checks are not runtime proof.

## Controlled acquisition unit fixture

`live-progress.ts` supports `tests/ubuntu-apt-install.test.ts` with an inert
acquisition process. It is separate from the real-apt scheduler probe above
and is not copied into the context by `prepare.py`.

Each requested sample writes real growth under the scratch lists or archives
tree, optionally writes apt `dlstatus` records to fd 3, and advances the
child-only clock before acknowledging the helper's traversal. The consumer
waits for acknowledgement while its recorded dispatcher is alive, cancels
when that owner ends, and is bounded by the owning `timed()` backstop.

The helper still runs its real watcher, process groups and GNU timeout. In
the controlled-grace soft/hard-edge and twelve-second reserve cases, the
timeout shim records the helper's requested argv before running GNU timeout
with `-k 0s 0s` (both wall timers disabled).

The helper sends TERM at a soft edge; the controlled deadline adapter supplies
TERM at a hard edge (the hard and reserve rows). The helper's own KILL follows
five controlled grace seconds. The first grace advance waits for the
stubborn grandchild's recorded TERM receipt.

Separate `controlledProgressWindow` rows cover burst/cache expiry and
last-mirror update/install/setup ceilings using `controlledWindow`'s
growth-phase option. Their timeout shim also records requested argv before
running GNU timeout with `-k 0s 0s`; scripted samples update the selected
command's progress file and clock after readiness.

Completed and partial Ubuntu/third-party index markers and archive markers
let the tests observe retention across attempts.

The cases cover slow-everywhere completion, one extension per acquisition,
hard-edge and stall enforcement, unusable forecasts, retained-list refresh
and status-file cleanup. The fixture uses no network or host apt; retained
marker assertions do not prove native cross-mirror reuse or HTTP Range resume.
