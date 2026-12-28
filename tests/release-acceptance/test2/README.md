# test2 release acceptance

## R116 executable route (HELD for MI)

The current proposal adds `../precheck.py` for a fresh explicit full-commit C-F
lineage and `../release-pair.py` for metadata formation, exact-R/retained-pack
preparation, once-only remote start, collection, owned recovery and combined
acceptance. Follow [R116 in MI-COMMANDS](../MI-COMMANDS.md#r116-fresh-source-f-concurrent-c-f-and-complete-test2-r).
The historical candidate driver below is not the next R116 command.

`release-suite.ts` is the actual fixed test2 entry: full unfiltered Unit on R;
ordinary full `/ci`; separately required Test 78; all heavy variants once; then
`ci-live --release-pair` with one real Codex and one API-only Claude. It preserves
ordinary `full-pass`/`selective-pass` reader results and issues its own complete
population receipt. It never claims the old repeated-heavy or sched-lanes matrix
passed. New tests and fake receipts establish no REAL credit.

`release-unit.py` reuses canonical bootstrap preparation, then seals a distinct
local context whose derived entry retains actual receipts, logs and JUnit for
all three unchanged Unit commands. It preserves the canonical role and private
`/out` scratch, keeping HOME outside the account's passwd HOME and positive
fixtures outside world-writable ancestry. `release-unit.ts` runs this context
in a fixed-name, run-labelled container on test2, capped at 4 CPUs, 12 GiB
memory/swap and the canonical 4096-PID Unit budget with networking disabled.
It registers ownership before create, starts
once, exports evidence and joins/removes the owned container. Recorded recovery
supports lost create/start responses. The resulting `LOCAL_TEST2` provenance
binds complete exact-R Source, fresh and canonical seals, image and container;
it grants no scheduler authority. Both Dockerfile exports must match their sealed
inventories and the shared helper's exact one-COPY derivation. Canonical C
packet/template bytes remain intact.

`release-endpoint.py` reuses the unchanged reviewed R66 prologue/policy and R60
capsule; it only rebinds the existing three Source/tree/profile pins in fresh
outputs. The scoped OTEL override remains on the <=16 approved context probes
alone. Bun is resolved through the same policy/leaf machinery, recorded before
spawn, executed by that exact path and rechecked for recovery. No host AD is
assumed: the pair image retains and checks the verified /ci base AD core. The
mandatory read-only HOST invariant probe uses a temporary public core exported
from that base and checked against Source's AD digest before every use; cleanup
removes it. No host AD installation, configuration or PATH change is required.

`release-recovery.ts` provides status and stop for recorded run identities. PID,
complete kernel argv, start ticks, boot ID and exact container names/labels stay
available in durable dev2/remote records. Window expiry terminates and joins the
owned active child, including detached Unit children; stop reuses `ci-verdict`'s
grace and only recorded-name Docker stops. Wrapper exit grants no cleanup credit.
The same admitted collect argv writes bounded fresh numbered snapshots beneath
its fixed output root. MI monitors phase/error at intervals of at most 30 minutes
under the accepted plan; `accept` takes the returned terminal snapshot and checks
coverage from actual start to stop, including both boundary gaps. Short successful
runs need no wait; terminal collection may follow stop. Earlier bytes are retained.

C-F and test2-R may start concurrently. Evidence-only C collection/retention/
validation remains bound to immutable F after HEAD moves to metadata descendant
R. Final acceptance independently requires both green. Source F at 0.20.0 is
not already R at 0.20.1; MI must run the documented mechanical formation phase
and guide preflights before exact-R pack preparation. No formation, tag, model,
Docker, SSH or job action ran as part of implementing this proposal.

The full-suite elapsed time remains unmeasured; all product assertions/timeouts
remain. Repeated heavy trials are the sole population reduction. Unit evidence
checks actual Bun JUnit file/case population and documented skip identities,
with a tiny actual-reporter regression in `../../release-pair.test.ts`.

## Historical closure and controls

This directory holds the test2 release-acceptance closure: the R66 native recovery kit, its R rebind
builder and every packet whose checks the kit relies on, as reviewed. Nothing the tests run here runs
native, Docker, SSH, capture, staging or a job, and nothing here establishes any of the seven sealed
authority statuses: every route the tests exercise is fake, static or data-only. The real operational
phases are MI's alone, one `../mi-phase.py <phase>` call each, in the order `../MI-COMMANDS.md` gives.

Programs beside this directory use it:

- `../bootstrap.py` is the exact-R bootstrap producer and validator (render, prepare, check-prepared,
  submit, collect, retain, validate).
- `../generate-bindings.py` derives the R bindings from one commit and carries them through native
  qualification, admission and sealing (see below).
- `../native-qualify.py` is the native qualification producer that `generate-bindings.py qualify-native`
  loads; `../prove.py` is the seven-proof producer that `generate-bindings.py prove` loads and `seal`
  re-runs; `../seal.py` is the sealing step that `generate-bindings.py seal` loads.
- `../mi-phase.py` is MI's fixed phase driver: one enumerated phase per call, a durable intent before
  each effect and a result after it, no retry.
- `../shipped-bytes.py` is the static two-candidate shipped-byte guard.
- `../commit-messages/` holds the reviewed commit messages `../MI-COMMANDS.md` commits with.

## Layout

| Path | What it is |
|---|---|
| `M-native-recovery-a53d8130-r66/` | The R66 kit. `manifest.json` is pinned by `R-bindings-r66/rebind_builder.py` (`EXPECTED_M_MANIFEST`), so the builder refuses a changed kit. Never edit it in place. |
| `R-bindings-r66/` | The R rebind builder (`rebind_builder.py`) and its controls (`check_rebind.py`). |
| `M-native-a53d8130-v2/` | The M Source map, original native wrapper `run-native.py` and their checks. The generator rebinds this wrapper for R. |
| `M-native-recovery-a53d8130-v1/` | The v1 kit. No R66 case is established as its successor, so its `check-fakes.py` and `check-adapter.ts` cases still run as retained legacy runners (`v1-check-fakes`, `v1-check-adapter`; see `check-map.md`). |
| `M-qualification-a53d8130-r59/` | The lane plan, Source pins, the current `trusted-admin-configured-v1` collector (the dev2 facts route) and qualification records. |
| `M-context-diagnostic-a53d8130-r60/` | The context diagnostic and its checks. |
| `M-recovery-facts-a53d8130-v3/` | The legacy ADMIN-DOMAIN `capture-facts.py` and its checks, kept as legacy tests only. The generator refuses its output. |
| `M-test2-current-a53d8130-v2/` | `remote-observe.py` and `mi-qualify.py`, the test2 observer, and its checks. Kept byte-identical as the origin of its successor below. |
| `M-test2-current-a53d8130-v3-root-bound/` | The observer's root-bound successor, which `test2-observer-fakes` and `test2-observer-static` now run. Its argv templates name `mi-qualify.py` only as `{PACKET_ROOT}/mi-qualify.py`; `render-argv.py` binds that member to the packet's physical folder, and `check-fakes.py` requires exact full-argv equality and runs the root-bound negatives (`test2-observer-root-bound <id>`). `manifest.json` and `SHA256SUMS` pin the unrendered bytes and are written by the generator's `pin-observer-successor` mode. |
| `R-test2-current-r68/` | `observe.py`: the same one-call test2 body plus public Docker client, package and socket metadata, for `prove`. |
| `mutation-r66/`, `mutation-r64/` | The mutation controls and regeneration scripts for the kit. |
| `check-map.json`, `check-map.md` | Every old check ID, its runner, asserted behaviour, old command and evidence, and the new test it runs as; plus the producer controls of `tests/test2-bootstrap.test.ts` and the RUNID-SRC-02..05 controls in `tests/sched-lanes.test.ts`. |
| `bootstrap-regressions.test.ts` | R86 regressions for typed proof scanning, generation without a constructed kit derivative and bounded stage failure context. |
| `stage-assertion.ts` | Pure assertion helper that adds bounded refusal-document context to an assertion failure. |
| `bootstrap-regressions.r84-refusal.json` | Retained R84 refusal used by the failure-context regression. |
| `bunfig.toml` | Loads the shared host-safety preload for tests started in this directory. |

## Running the checks

Run each from the repository root with its own scratch HOME, as `tests/README.md` shows:

```sh
S=$(mktemp -d) && env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA \
  -u CLAUDE_CONFIG_DIR HOME=$S SLACK_STATE_DIR=$S/state bun test tests/test2-acceptance.test.ts; rm -rf "$S"
```

```sh
S=$(mktemp -d) && env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA \
  -u CLAUDE_CONFIG_DIR HOME=$S SLACK_STATE_DIR=$S/state bun test tests/test2-generate-bindings.test.ts; rm -rf "$S"
```

```sh
S=$(mktemp -d) && env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA \
  -u CLAUDE_CONFIG_DIR HOME=$S SLACK_STATE_DIR=$S/state bun test tests/test2-bootstrap.test.ts; rm -rf "$S"
```

- `tests/test2-acceptance.test.ts` copies this directory into a temporary directory and runs every
  original Python and TypeScript check there unchanged. Each ID in `check-map.json` is one test named
  `<runner> <id>`, each runner also fails on a failing case the map does not list, and one map-integrity
  test checks every runner's count against its IDs and the 1053 legacy plus 60 retained v1 totals.
- `tests/test2-generate-bindings.test.ts` runs the generator and the shipped-byte guard against
  throwaway git repos. Its M control reads this repository's history, so it needs a clone that holds
  commit `a53d81300e9abe77d594042b0950b1e81d79bd4f` (a shallow clone does not).
- `tests/test2-bootstrap.test.ts` runs the connected FAKE route: a bootstrap attempt built through the
  committed `bootstrap.py` phases with the scheduler faked, the dev2 receipt route, observe, native
  qualification with stub tools, attach, admit and seal, plus every refusal. Its control-map test
  compares the controls the file declares with `check-map.json`, so it passes in a filtered run too.
- `tests/release-acceptance/test2/bootstrap-regressions.test.ts` holds the R86 regressions. It runs the
  real proof parser (`seal.py` `proof_record`) on fixture proofs and the real generator in throwaway Git
  repositories, and checks that a stage assertion failure caught through `stage-assertion.ts` keeps Bun's
  matcher output unchanged and adds the refusal code. Run it from the repository root with the same
  scratch HOME and state fence as the other checks.

All four are ordinary `bun test` files, so the Unit suite picks them up. They need `/usr/bin/python3`.
Their Unit-lane run time and the host-safety audit are checked on the scheduler (the bootstrap precheck
at P, `../MI-COMMANDS.md` section 2), not locally.

## Generating R bindings from a commit

Run the generator from a checkout of the commit it reads, because it refuses to run unless its own
bytes equal `tests/release-acceptance/generate-bindings.py` at that commit, and it resolves the frozen
Source only when that checkout's HEAD is the commit. Give the full 40-hex commit and a new absolute
output directory outside the repository. Exit 0 is success, 2 a usage refusal, 3 a refusal with its
code, 4 an error. Every mode prints one JSON line.

| Mode | Flags | What it does |
|---|---|---|
| `generate` | `--repo --commit --out [--decisions FILE] [--bootstrap-attempt DIR]` | Data only. Reads Git objects (`rev-parse`, `ls-tree`, `cat-file`), builds the R Source map, the R native wrapper, the R lane plan and Source pins and, through `R-bindings-r66/rebind_builder.py`, the R capsule and kit derivative. Re-validates the bootstrap attempt with the committed `bootstrap.py`. With a bootstrap attempt it also derives the run identity's tree hash as Source's `archiveCommit` does: `git rev-parse --verify`, `git archive --format=tar` and `tar -x` into its own scratch tree, each found on and run with the caller's `PATH` (the one caller-environment read in its own code; with `PATH` unset it refuses `RUN_ARCHIVE_PATH_UNSET` before any of them runs) plus a private `HOME` and `TMPDIR` with empty npm config. Python's `tempfile` places its own scratch directories under the caller's `TMPDIR`; no output names them, and a child sees them only as its private `HOME`/`TMPDIR`. Writes `record.json`, `plan.json`, `source/` (with `source-inputs.json` and, with a bootstrap attempt, `run-identity.json`), `qualification/`, `kit/` and `generation.json`. |
| `observe` | generate's flags plus `[--dev2-facts DIR] [--test2-observation FILE]` (at least one) | As generate, plus the observations below. |
| `qualify-native` | `--repo --commit --generation DIR --evidence FILE --out NEW_FILE` | First re-derives the generation from its recorded inputs as `generate` does. A native-pending generation records a bootstrap attempt, so this re-derives its run identity, whose archive step reads the caller's `PATH`: with `PATH` unset the command refuses `RUN_ARCHIVE_PATH_UNSET` there, before the producer loads or any tool is looked up, and writes nothing. Then runs `../native-qualify.py` over the generation's own R wrapper: binds `bun`, `git`, `tar`, `ssh`, `scp` (found on the caller's `PATH`, the producer's one caller-environment read in its own code) and the existing `source-inputs.json` by `[dev, ino, uid, nlink, mode]` and sha256, plus the Source `[dev, ino]`, then runs the wrapper's own `verify_inputs`. The producer's own unset-`PATH` refusal, `NATIVE_QUALIFY:PATH_UNSET` before it runs the wrapper as its consumer or looks up any tool, bounds its own code; this command refuses an unset `PATH` earlier, as above. Its re-derivation reads Git objects and runs the archive step's `git` and `tar` as `generate` does; beyond those it runs no tool, and it writes only `--out`. |
| `attach-native` | `--repo --commit --generation DIR --native-acceptance FILE` | Re-checks the qualification against the same files, sets the wrapper's native record and pin, and leaves `source-inputs.json` in place (same inode). |
| `admit` | `--repo --commit --generation DIR --decisions FILE --out NEW_DIR` | Re-derives the generation from its recorded inputs and refuses unless every byte matches, then writes the admission proposal. It stays UNADMITTED; all seven gates stay UNESTABLISHED. |
| `prove` | `--repo --commit --generation DIR --admission DIR --test2-current DIR --semantic-review FILE --user-permission FILE --out NEW_DIR` | Runs the committed `../prove.py` and writes the seven `<kind>.proof.json` records and `provenance.json` (see Proofs). Writes only `--out`. |
| `seal` | `--repo --commit --generation DIR --admission DIR --proofs DIR` | Re-derives the admission, checks the seven `<kind>.proof.json` records against their existing predicates and `review-decisions.json`, re-runs `prove.py` on the recorded inputs, and writes the sealed runtime into `<generation>.sealed`: the populated authority, sealed TS and assembled prologue, with the kit `manifest.json` and `SHA256SUMS` re-pinned (AUTH_PIN and NATIVE_PIN are the wrapper's, set at generate and attach-native, and are not changed). It then reruns the 98304-byte populated command gate and the connected runtime-path check (the sealed SOURCE is the frozen Source and the native folder is the generation's own, with every pin). Anything missing or stale leaves the gates UNESTABLISHED. |
| `pin-observer-successor` | `--repo` | Run from this work tree, with `--repo` its absolute root. Reads no Git object and runs no observer, render or check. Writes the observer successor's `manifest.json` and `SHA256SUMS` over its checked-in, unrendered members, and its rows in `check-map.json` (`successor`, `registry.successor_controls`) and `check-map.md`. The only mode that writes in the work tree. |

Decision files (absolute path, at most 64 KiB) hold only MI decisions: `generate`/`observe` accept only
`{"window": {"start_utc", "end_utc"}}`, and `admit` accepts only
`{"mi": {"approval_reference_identifier", "recovery_after_window_end"}}`. Any other section or key, or a
derived or observed value typed there, is refused. `qualify-native --evidence` holds only
`{"external_evidence": {...}}` with the five `EXTERNAL_EVIDENCE` keys.

### Observations

The generator never runs an observer. It checks each input against the committed observer's route and
schema and records its fingerprint.

- `--dev2-facts` is a receipt directory of one run of the current R59 collector
  `M-qualification-a53d8130-r59/collector.py --capture` (`trusted-admin-configured-v1`): exactly
  `argv.json` (written before the run), `stdout`, `stderr` and `exit`. The argv must be exactly
  `["/usr/bin/python3", "-I", "-S", "-B", "<frozen Source>/tests/release-acceptance/test2/M-qualification-a53d8130-r59/collector.py", "--capture"]`,
  the exit `0`, stderr empty, the collector and its manifest the committed R59 ones, and the output's
  old-capture binding the M Source map. Output of the legacy ADMIN-DOMAIN route
  (`capture-facts.py`, `--attest-admin-domain-v1`) is refused (`LEGACY_ATTESTATION_ROUTE`).
- `--test2-observation` is the existing observer's document, one line in
  `M-test2-current-a53d8130-v2/mi-qualify.py observe` form. `mi-phase.py test2-observation` takes it
  from the `observation` member of the one R68 test2 receipt below, so no second test2 call is made.
  Only `host.boot_uuid` is consumed. The observer's fixed path targets are the reviewed M-residue
  absence checks, recorded as such, never R-current evidence.
- `prove --test2-current` is the receipt directory (`argv.json` written before the run, `stdout`,
  `stderr`, `exit`) of one run of `R-test2-current-r68/observe.py observe --mi-observe-once gmahoney-test2`.
  That is the unchanged existing one-call test2 body plus a fixed tail that adds only public metadata:
  `/usr/bin/docker` identity and SHA-256, the dpkg package listing it with its version, and lstat
  metadata of `/var/run/docker.sock` with its resolved path, plus the remote clock read at the end of the
  same call (`observed_utc`). It runs no docker command, never connects to the socket or a daemon, uses
  no root, reads no environment value or private config, and makes the same single SSH call through
  `ad-test-bastion`. The 16 runtime context calls stay unused.

### Proofs

`generate-bindings.py prove` runs the committed `prove.py` over the selected generation and admission,
the test2-current receipt, two decision files (Root's semantic review, MI's User-permission
selection) and the generation's derived `source/run-identity.json` (collab1 remote suffix from the
commit and the validated bootstrap nonce), and writes the seven `<kind>.proof.json` records plus
`provenance.json` (producer path and blob sha, every input path and sha). Each proof names
`tests/release-acceptance/prove.py@<sha>` as producer. No field is typed. `seal` re-runs the same
producer on the recorded inputs and refuses any proof that is not reproduced byte for byte
(`PROOF_NOT_REPRODUCED`), a provenance naming another producer (`UNRECORDED_PRODUCER`) or a missing
provenance (`PROOF_PROVENANCE_MISSING`).

### What stays missing

- `mi.approval_reference_identifier` and `mi.recovery_after_window_end` until MI decides them; `admit`
  takes them.
- The window, observations, bootstrap attempt and native qualification until their real inputs exist.
  The generation lists each one it lacks under `missing`.
- `source.lane_plan`: when any Source file `M-qualification-a53d8130-r59/source-pins.json` pins
  differs at the commit, the lane plan is not carried; a new reviewed lane plan is needed, and no
  R identity, capsule or kit derivative is derived.
- The frozen Source, when `generate` reads a commit that is not the checkout's HEAD:
  `native_paths.source` is `null`. With unchanged pins the generation still writes both qualification
  facts files (`qualification/lane-plan.json` and `qualification/source-pins.json`, bound to the commit),
  but no `kit/`, no kit output and no capsule or kit derivative. Without the local release tag it derives
  no release receipt and lists `source.identity` and `source.release_receipt` under `missing`. Every gate
  stays UNESTABLISHED and `operational` stays `HELD`.
- The consumer's tool lookup: the generation's own `run-native.py`, which `qualify-native` loads and the native
  run executes, resolves the called tools on the caller's `PATH` itself, outside the producer's own-code boundary
  above. That stays open and must be settled before any native admission.
- The seven proofs, until `prove` runs over the real test2-current receipt and the three decision files,
  and their `review-decisions.json`, until MI and Root review the produced proofs and write it.

## Shipped-byte guard

```sh
/usr/bin/python3 -I -S -B tests/release-acceptance/shipped-bytes.py select-main --repo "$PWD" \
  --ref refs/remotes/origin/main --out <absolute new receipt file>
/usr/bin/python3 -I -S -B tests/release-acceptance/shipped-bytes.py --repo "$PWD" \
  --formation-receipt <receipt file> --candidate <full 40-hex candidate> \
  --expect-readme-sha256 <reviewed README.md sha256> [--expect-version <version>]
```

`select-main` records the selected pre-conversion main once, and refuses a main that already holds the
test kit. The guard then compares candidate A, that main with the candidate's own `README.md`,
`CHANGELOG.md` and `package.json`, with candidate B, the candidate itself. It passes (exit 0) only when
every path in which they differ is provably outside the npm package and at least one differs under
`tests/`. Anything it cannot decide is STOP (exit 3): a base holding the kit or not an ancestor of the
candidate, a changed receipt, a changed package policy, an ignore file, an unsupported `files` pattern,
a key it does not model, unreviewed README bytes, an unreleased CHANGELOG, a CHANGELOG that is not
exactly publish step 1 applied to the selected main's (`CHANGELOG_NOT_MECHANICAL`), or a receipt whose
recorded `select-main` producer sha is not the candidate's committed `shipped-bytes.py`
(`SELECTION_PRODUCER_NOT_COMMITTED`). The actual `npm pack` and smoke of the candidate remain the
final gate.
