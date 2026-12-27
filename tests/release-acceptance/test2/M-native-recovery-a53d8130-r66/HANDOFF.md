# Native recovery kit r66 — handoff (HELD, unadmitted; pending Root review)

R66 is a copy of the immutable R64 kit (`M-native-recovery-a53d8130-r64`, manifest sha256
`051f13291200d33dc59e323cacb2ad6c9d3266ed16b2a8b477d801c859915b5c`) with one bounded change at the
held-client `Popen` seam described in "R66 changes" below (the first-pass selector refusal was removed
by Root's scope correction, `r66-records/root-scope-correction.md`). Everything else
in this handoff is the R64 text, still true for R66 unless that section says otherwise.

The R64 kit implements R63 design `r63-integration-design.md` (sha256
`37428991d481870be04c39208a86103e70790fa7c7d47243e72dddea0f097f0f`) with
reviews `r63-independent-recheck.md` and `r63-independent-final.md`. It grants
no native, gate, qualification or admission credit. Fake checks give no
acceptance credit.

## State

Every operational entry (prepare, launch, status, stop) is HELD. The sealed
authority in `authority.py` has all seven kinds UNESTABLISHED (semantics,
current_facts, admission, interpreter, socket, client, capsule_trust).
`recovery.command` and `bridge.owner` call `authority.gate` before any binding
read, host metadata, Source import or OS action, and refuse with
`authority-unestablished`. `native-api.ts` `main` runs `sealedGate` over the
same catalogue, generated from `authority.py` into
`sealed-authority.generated.ts`, before argv, clock, fs, uid, env, import or
spawn; the window is read from the sealed record only. No flag, environment
variable, argument or fallback enables an entry. Only a Root-reviewed sealing
change that replaces `SEALED` entries (and therefore the manifest pins and the
assembled prologue) can.

`FACTS_SNAPSHOT_REFERENCE` restates Root's 08:40Z owner-facts assessment
(sha256 `63b86a73…8e14`) as reference data only. No gate consults it. Its
semantics status is `PARTIAL_EXACT_VERSION_RESEARCH_ELIGIBILITY_UNRESOLVED`:
exact-version research is partial and eligibility is unresolved; S1–S10, T2
and T3 are not established as complete and stay UNESTABLISHED until Root's
reviewed exact-version record is plugged in.

## R66 changes (design `r66-design.md`, guide-exception addendum 2026/12/26, Root scope correction)

Changed members: `exec-prologue.py`, `prologue.assembled.py` (regenerated: header byte-identical, so
the frozen R60 capsule `94a04ab1…2f98`, the policy literal and `SEALED_JSON` are unchanged),
`check-fakes.py`, this file, `manifest.json` and `SHA256SUMS`. `authority.py`, the generated TS,
`native-api.ts`, `check-adapter.ts` and every other member are byte-identical to R64.

- `HeldFdSys.popen` refuses (`prologue-refused`, which the capsule's `run_bounded` turns into
  `SPAWN_FAILED` with no child) unless `argv` is a tuple of `str` equal to one of `CONTEXT_ARGV`:
  `(/usr/bin/docker, context, show)` or `(/usr/bin/docker, context, inspect, --format,
  {{json .Endpoints.docker.Host}})`, and the supplied mapping is a `dict` with exactly
  `HOME`, `PATH`, `TMPDIR`. It then passes a private copy of that mapping plus
  `DOCKER_CLI_OTEL_EXPORTER_OTLP_ENDPOINT=://` (`TELEMETRY_ENV`) as the child `env`. The supplied
  mapping, the prologue's own environment and the native exec environment are not changed. All other
  `Popen` arguments (held-fd `executable`/`pass_fds`, `shell=False`, stdio, session, close_fds,
  bufsize) and the capsule's 16-call/2 s/4096-byte/no-retry rules are unchanged.
- Two environments are distinct. The prologue process (the native owner, later exec'd as Bun with
  the same environment) inherits test2's login environment unchanged; it may contain any extra names,
  including Docker selector names; Bun, `bun install` and the ci-run parent inherit it too. The
  relevant Docker-running children are different: R63 integration design 2.2 shows Source
  `remoteMain` passes an explicit `PATH`/`HOME`/`TMPDIR` projection into `ci.main`, and the
  relevant Source Docker children derive from that same base plus Source-added non-selector names
  (S5: for example `CSCB_AD_SRC_DIR`, `CODEX_TEST_MODEL`, `CODEX_HOST_CONFIG_KEYS_ENV`,
  `CI_ANTHROPIC_*`). Only the diagnostic children get exactly the three keys (plus the one telemetry
  term above). Outer login extras reach neither kind of Docker child, and the prologue does not test
  for them. `start` keeps exactly one `ops.environ()` call and exactly the two private `PATH`/`HOME`
  getters, once each; it does no membership test, enumeration, other value read, serialization or
  hash of the environment. The R66 first-pass `SOURCE_SELECTORS` refusal is removed.
- `HOME` refusal, two paths, both before any client open or spawn and with no new value read: when
  the anchor is built (`T3_ci_cwd_equal` and `T2_heavy_tmpdir_irrelevant` sealed true), an empty or
  NUL-bearing `HOME` is refused first by the capsule's `SourceTupleAnchor` value check (`ValueError`,
  controlled exit 78 after frame 1, no frame 2), before `validate_binding` runs; a relative `HOME`
  passes the anchor's value check and is refused by `validate_binding` (`BINDING_TUPLE`, frame 2
  STOP). Without the anchor all three are refused by `validate_binding` (`BINDING_TUPLE`).

Nothing here observes test2, the installed client, its build or the current Source profile. All seven
sealed kinds stay UNESTABLISHED and every operational entry stays HELD.

## MI admission contract (Root option A, `r64-admission-root-choice.md`)

The admission owns the binding; the binding carries no admission reference.
The sealed admission value has exactly these keys:

| Key | Meaning |
| --- | --- |
| `argv_sha256` | map `{prepare, launch, status, stop}`: sha256 of each exact canonical operator command |
| `operator_python` | absolute, normalized dev2 operator Python path |
| `mi_reference` | sha256 of the UTF-8 stable public MI approval-reference identifier (not a final-packet digest) |
| `window_start_utc`, `window_end_utc` | the admission window (`YYYY-MM-DDTHH:MM:SSZ`) |
| `recovery_after_window_end` | MI's explicit boolean choice; no default |

The entry's `record_sha256` is sha256 of the canonical value JSON (sorted keys,
`,`/`:` separators, ASCII escapes, UTF-8); every gate recomputes it. It is not
embedded in the binding and authenticates no external service; Root's sealing
review checks that the MI record at the reference approves the four vectors.

Canonical vector per verb, from the one catalogue in `authority.py`
(`OPERATOR_OUTER_FLAGS`, `OPERATOR_VERBS`), encoded as UTF-8 NUL-joined strings
plus a trailing NUL:

```
[operator_python, '-I', '-S', '-B', <kit>/<entry>, <verb>, <flag>, <binding abs path>, <binding sha256>]
prepare: native-launch.py --prepare-identity   launch: native-launch.py --launch-native
status:  native-status.py --read-only          stop:   native-stop.py --stop-recorded-only
```

- Operator CLI (`recovery.command`): after the sealed gate and before the
  static check, binding read or host call, the ACTUAL `sys.orig_argv` must hash
  to the sealed sha for its verb and equal the canonical vector, and its B/P
  must equal the parsed arguments. `orig_argv` is a code-level test seam only.
  The static check / no-argument call is offline and exempt.
- Internal launch descendants (`bridge.owner`, `native-api.ts main`): after the
  gate (always the launch window) and before reading the binding, recompute the
  operator LAUNCH vector from the received B/P, the fixed kit entry and the
  SEALED operator Python, and compare with the sealed launch sha. Their own
  runtime arguments (fd numbers, attestation sha, Source run id) keep the
  existing derivations and assertions.
- Window: prepare, launch and every internal launch descendant always require
  `start <= now < end`. Status and stop may run after `end` only when the sealed
  `recovery_after_window_end` is `true`, and never before `start`; every
  binding, Source/tool/boot/start/argv/ownership/full-container-ID guard and
  recorded-only effect still applies. `false` closes every verb at `end`. The
  bit never permits a launch and changes no stop/reap/grace clock. `Host`
  receives the caller's verb (no default) so its re-gate applies the same rule.

Order for a future sealing: independent original inputs → complete binding →
four vectors and hashes → actual MI approval and reference → admission value
and digest → sealed catalogue and manifest → fresh checks and review → MI
verifies the final packet and runs only the exact approved argv. `binding.authority`
and `binding.native` are original Source bootstrap/native qualification inputs
and must not pin this kit's manifest or sealed catalogue.

## Static check (dev2-local, effect-free)

```sh
python3 -I -S -B /home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-native-recovery-a53d8130-r66/native-launch.py check
```

`native-status.py check` and `native-stop.py check` run the same check, and so
does a call with no arguments. The check reads only kit bytes. It verifies:

- manifest shape and member hashes;
- in-memory compile of every `.py` member;
- the embedded capsule and policy hashes (complete uncompressed bytes literals);
- that `prologue.assembled.py` ends with `exec-prologue.py`;
- that the sealed constants equal `authority.sealed_prologue_constants(SEALED)`;
- that `sealed-authority.generated.ts` is byte-equal to a fresh
  `assemble.sealed_ts(authority.py)`;
- the fully serialized argv size gate (every single string <= 98,304 bytes).

It reports `operational: HELD` and the list of unestablished kinds. An
on-disk manifest is not an authenticity proof; compare it with Root's
independent accepted receipt.

## Fake controls (no credit)

- `check-fakes.py`: Python. An audit hook refuses opens outside the kit
  allowlist and every subprocess, exec, spawn, fork, socket, ctypes, xattr,
  listing, chmod, rename, link, remove, mkdir or env-write event. Audit hooks
  do not see `os.stat`/`fstat`, `getcwd`, `getuid`, `pipe`, `select` or
  `pwd`/`socket` lookups; those are controlled only where the tested scope's
  `os` (or module) is replaced: FakeKernel for recovery, remote-read and bridge
  scopes (or a deny-all `os` for bridge paths that must not touch the OS), and
  fake `os`/`pwd`/`shutil`/`socket` for the real `OS.identity`. Prologue
  entry paths run over `ProOps`, not the real `OS` class.
- `check-adapter.ts`: Bun. Imports only `native-api.ts` (and through it the
  generated sealed data). Its single subprocess is the kit's own pure
  `assemble.py`/`authority.py` mirror, run with an empty env and a 10 s
  timeout before the guards are installed; the gate/argv/digest vectors reach
  it on stdin because together they exceed one argv string. `main` runs over
  instrumented dependencies; no real spawn, publish or timer is exercised.

- R66 cases in `check-fakes.py`: `F10` (seam vs `RealSys.popen`, child env, 18 argv/mapping
  refusals with zero `Popen`), `F10-TEL` (full prologue over the actual `HeldFdSys.popen` with a fake
  `subprocess`: 16 exact argv, child env, held fd, exec unchanged), `F10-CAP` (first failure stops,
  no retry; capsule-built argv outside the two classes or another client path refused at the seam),
  `F10-XTRA` (positive: each of the six Docker selector names and one unrelated opaque name, with an
  opaque or empty fake value, present in the outer mapping gives the same connected success, byte-equal
  frames, actions, 16 child envs and exec as without it; never tested, read or forwarded) and
  `F10-HOME`. `F7`'s static env shape pins no membership test on `env` in `start`, no
  `SOURCE_SELECTORS` constant and the `TELEMETRY_ENV` literal. `EnvProbe` allows only the
  `PATH`/`HOME` getters; membership, enumeration, copy, other gets and writes are violations.
- R66 checks: first pass under `r66-telemetry-evidence/`; the corrected projection under
  `r66-binding-evidence/run-check.sh`, whose `mutation-controls.py` runs eight `exec-prologue.py`
  mutants plus a baseline, including `extra-key-forward` (reads `DOCKER_HOST` and forwards it into
  each diagnostic child).

`check-adapter.ts` takes a second argument, the stdout of a completed
`check-fakes.py` run, whose `ATTEST-PY` attestation bytes feed the TS parser
control. In R64 both ran through `r64-b2-repair-evidence/run-check.sh`, which keeps
a kit before-image and raw stdout/stderr/exit for each attempt. Its
`mutation` mode runs `b2-mutation-controls.py` (Python source mutants and
hand-edited generated TS); `run-tsmut.sh` runs one `native-api.ts` mutant in a
private kit copy.

## Files and interfaces

| File | Role |
| --- | --- |
| `trusted_admin_policy.py` | R59 collector semantic closure (trusted-admin-configured-v1): actual IDs, configured private group, held-fd ACL, fstatfs, strict 0002, caller-private 0020, `read_public` bootstrap, establish/recheck. The narrow `SYS` seam defaults to real calls bound lazily. Adds `vector`, `ensure_proof`, `held_parent`, `finish`, `ancestors`. |
| `authority.py` | Sealed public authority plug: `KINDS`, `SEALED`, operator catalogue (`OPERATOR_OUTER_FLAGS`, `OPERATOR_VERBS`, `RECOVERY_VERBS`, `ADMISSION_KEYS`), `gate(authority, now, *, purpose)`, `window_open` (launch window), `admission_digest`, `mi_reference`, `argv_bytes`/`argv_sha256`, `operator_argv`, `admit_operator`, `admit_launch`, `sealed_prologue_constants`. |
| `sealed-authority.generated.ts` | Generated by `assemble.sealed_ts` from `authority.py` (kinds, established token, semantic items, capsule authority kinds, admission keys, operator catalogue, `SEALED`); data only. Regenerate, never edit. |
| `exec-prologue.py` | Two-frame remote prologue: `HOME`/`PATH` read once at entry and passed privately to identity (`shutil.which(path=)`) and qualify; R66: `HeldFdSys.popen` admits only `CONTEXT_ARGV` with the exact 3-key mapping and adds `TELEMETRY_ENV` to a private child copy; interpreter self-pin frame 1 → durable GO1 → bounded capsule qualification → public frame 2 → GO2 → close control FDs once → exec original Bun (same pid/env). `HeldFdSys` restates the capsule `Popen` and adds only `executable`/`pass_fds` and the R66 child-env term. A BaseException entry runs cleanup and exits 78. |
| `assemble.py` | Pure assembler (capsule pin `94a04ab1…2f98`), `sealed_ts` generator, `bridged` Python mirror, `argv_sizes`. |
| `prologue.assembled.py` | Generated sealed literal: header (uncompressed `CAPSULE`/`POLICY` bytes literals, their sha256 pins, `SEALED_JSON`) + `exec-prologue.py`. |
| `recovery.py` | Identity schema v2 (no v1 migration), policy-checked `physical_dir`, producers, status/stop, `static_check`, `command`, `entry`. |
| `bridge.py` | dev2 bridge: `owner` gates on the sealed authority first; policy ancestor bracket around original `verify_inputs`; `helper-attestation.json` (sha passed in argv); `accept_frame`/`accept_frame2`; producer gated until committed frame 2 and written GO2 (`last` = GO2 time). |
| `host.py`, `remote-read.py` | Host ops (`Host(..., purpose=)` re-gates with the caller's verb; exact binding shape without an admission field) and the remote reader (policy from embedded source; `present-exec-unconfirmed` is never living). |
| `native-api.ts` | Original API composition: `makeTransfer` launch latch, `bridged`, BigInt `parseAttestation`/`sameVector`, `makeChecked`, two-frame `handshake`, single 90 s `capped` cap (late frames get no GO), `sealedGate(cat, now, purpose)` (TS mirror of `authority.gate`), `admissionDigest`, `argvBytes`, `operatorArgv`, `admitLaunch`, `windowOpen` (launch window from the sealed admission only), `makeHandshake({spawn, publish, timers})`, `main(args, deps, authority)` with `realDeps()` defaults. |
| `binding.template.json` | v2 binding template; no admission field; every fact null. |
| `native-launch.py`, `native-status.py`, `native-stop.py`, `SOURCE-GAP.md` | Unchanged from v1. |

## R-rebinding (data only)

The D-to-R binding, vector and admission builder lives outside this kit in
`../R-bindings-r66/` (`rebind_builder.py`, `check_rebind.py`, `HANDOFF.md`), described in
`../r66-binding-implementation.md`.
It is not a kit member, not an operational entry and creates no R. Any future R derivative of this
kit is a NEW own-scratch copy whose allowlisted identity literals it rewrites; this M kit is unchanged.

## Remaining before any admission

1. Root-reviewed records for every authority kind. These are:
   - exact-version semantics S1–S10/T2/T3;
   - run-bound current facts;
   - MI admission value as in the table above, including MI's explicit
     `recovery_after_window_end` choice (it is never inferred);
   - interpreter path/sha pin;
   - socket;
   - client;
   - capsule trust digests.

   After they land, regenerate `prologue.assembled.py` and
   `sealed-authority.generated.ts`, then re-pin.
2. Filled accepted binding (dev2 host/boot, test2 boot, tool pins, original
   Source bootstrap authority and native qualification paths), completed
   before the four operator vectors and the MI approval.
3. Test2 account-file read admission for the remote policy's `read_public`.
4. Fresh independent review of this kit. Then, separately, MI-admitted live
   qualification, which these fakes do not replace.

No operational argv is given here for execution.
