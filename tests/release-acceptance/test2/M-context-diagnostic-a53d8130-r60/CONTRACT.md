# R60 Docker-context diagnostic capsule contract (CLOSED)

Status: scratch preparation for review. Not an operational, released or
admitted Q1 route. No release manifest, admission record or execution entry is
issued. Root is the fact-origin and admission owner; MI admits exact commands.

## 1. Fixed scope

- Source M commit `a53d81300e9abe77d594042b0950b1e81d79bd4f`, tree
  `19ec21dd7e68c73040abff79cfe7deb8958d5a51`; R59 lane plan sha256
  `18c063cb50856904d68e038c1ef71ee0eac4036250155ec923b27de77bd0f5ed`.
- Exactly the four R59 required classes, in this order: native_base,
  ci_direct, heavy_direct, heavy_base_builder. ci_base_builder stays excluded
  by the fixed R59 static proof; a binding naming it refuses. The five-class
  inventory is unchanged.
- Only two argv vectors exist (`exact_argv`): V1 `[client, context, show]`,
  V2 `[client, context, inspect, --format, {{json .Endpoints.docker.Host}}]`.
  No other option, no user-supplied command, no `--context`/`-H`, no
  DOCKER_* name (the env schema allows only HOME, PATH, TMPDIR).
- Per attempt: at most 16 spawns (`_Budget`, checked before each spawn);
  2 s deadline per command, fixed immediately BEFORE the spawn and running to
  reap; 4096 bytes per pipe; stdin /dev/null; `shell=False`; `close_fds`;
  new session; no retry, fallback or daemon query.

## 2. Closed command line

`python3 -I -S -B <packet>/diagnostic.py` or `... --check` (static
descriptor): reads `manifest.json` and member bytes of this packet only,
verifies hashes and runs the closed-entry AST check (`_closed_entry_ok`) on
this module's own pinned source. That check scans everything that executes
when the module is loaded or run: every top-level statement that is not a def
or class (including the `__main__` block and module-level assignments), the
load-time parts of defs and classes (decorators, defaults, annotations,
bases, class-body statements), and, transitively, every top-level function
or class those parts or the CLI functions (`main`, `_static_check`,
`_refusal`, `_static_fail`, `_read_member`) name. None of it may name the
sampler, backend, validator, `RealSys` or a host module, name a
dynamic-dispatch builtin (`getattr`, `eval`, `globals` and similar), use a
dunder attribute, or import anything but `ast`, `hashlib`, `json`, `re` and
`sys`. It is a bounded check of a hash-pinned file, not a detector for
arbitrary hostile Python: a function nothing reaches is not scanned, and the
member pins remain the integrity boundary. Prints `STATIC_OK_CLOSED`. Every other argv
(including `--capture` and every execution-shaped option) prints the fixed
`REFUSED dispatch/ARGV` frame, exit 2, before any read, import or spawn, and
never echoes argv. `RealSys` is never constructed by the CLI.

Controls: `python3 -I -S -B <packet>/check-diagnostic.py` (stdout only; exit 0
only if all cases pass).

## 3. Binding and authority (pure validator)

`validate_binding(binding, trust=None, source_anchor=None)` checks exact keys and exact JSON types
of: schema `r60-context-binding-v2`; the three pins; client {path absolute
normalised, sha256, package, version}; expected_socket (absolute, at most 107
bytes); classes (exactly the four, ordered) each {cwd absolute, env with
exactly HOME, PATH, TMPDIR; no NUL}; authority {current_facts, mi_admission,
run_tuple, semantics_review, user_permission}, each a lowercase sha256
reference. It computes the public digest (canonical JSON of pins, client,
socket, argv tails, temporal scope, limits, per-class cwd and env NAMES;
never env values) and
requires every reference to be present in the trust anchor bound to that
digest. The capsule's sealed anchor is EMPTY, so with `trust=None` every
binding returns `BINDING_AUTHORITY_UNESTABLISHED`. A boolean, `'User'`,
`'MI'` or any non-reference string refuses as `BINDING_AUTHORITY_SHAPE`.
`ValidatedBinding` cannot be constructed outside the validator. The `trust`
parameter exists for the controls and for a future sealed release; it is not
authority by itself.

Private Source-tuple anchor (F1). The public digest deliberately omits
environment values, so a matching digest cannot bind HOME, PATH or TMPDIR.
`validate_binding(binding, trust, source_anchor)` therefore also requires a
separate `SourceTupleAnchor`: per required class, the cwd and the HOME, PATH
and TMPDIR values of the approved Source profile. The anchor copies its
input into immutable exact-type strings at construction; its repr is
redacted and pickle, copy and deepcopy are refused; it never hashes, prints
or serializes a value. After the authority check, the validator copies the
binding's cwd and env values once, compares them with the anchor privately
(all fields), and builds `ValidatedBinding` only from those copied values,
so a later edit of the binding cannot change what is spawned. Codes:
`source_anchor=None` uses this capsule's sealed anchor, which does not
exist, so `BINDING_SOURCE_TUPLE_UNESTABLISHED`; any object that is not a
`SourceTupleAnchor` (a plain profile dict, a boolean, a digest) is
`BINDING_SOURCE_ANCHOR_MALFORMED`; any differing value is
`BINDING_SOURCE_TUPLE_MISMATCH`. The anchor is never derived from the
binding inside the validator.

Limitation, stated plainly: a Python object proves nothing about where its
values came from. Constructing the anchor from the actual approved Source
profile (GAP-A1) is the future admitted invoker's external, separately
reviewed step; this capsule only enforces that the binding equals whatever
anchor it is given. No raw environment value and no digest of one appears in
any output, receipt or file.

## 4. Engine and qualification interval (PROPOSED temporal scope Q-T)

`qualify_attempt(validated_binding, sysif)` runs one fixed qualification
pass, entirely BEFORE any native work:

1. pre: for each class in order, V1 then V2 (8 spawns);
2. post: the same 8 spawns, immediately after, with nothing in between.

Any extra argument, positional or keyword (an external interval, a native
callback, even `None`), is refused as `EXTERNAL_INTERVAL_REJECTED` before
any spawn and is never invoked. There is no native launch, no interval
callback and no long-lived private-state holder. The temporal scope constant
`TEMPORAL_SCOPE = QUALIFICATION_PASS_ONLY_BEFORE_NATIVE_NOT_WHOLE_RUN` is
part of the public view and therefore of the authority digest, and is the
`interval` label of every result, beside `temporal_scope_confirmed: null`
and `whole_run_stability: null`.

One attempt per `ValidatedBinding` (S2). An accepted attempt (no extra
argument, a real `ValidatedBinding`) marks the binding consumed before its
first spawn. Any later `qualify_attempt` with that object refuses
`BINDING_CONSUMED` before any spawn, whether the first attempt succeeded,
stopped on a failure or was interrupted. A refused external argument is not
an accepted attempt and consumes nothing. This is a per-object guard inside
one process: calling `validate_binding` again builds another object, and
building another Python object is not fresh MI authority. Durable
once-only use across objects and processes needs a future release's
recorded intent and admission (GAP-R3), which this packet does not provide.

Q-T (for MI, before any release): this temporal scope is a proposal. It
proves only that the four classes resolved to the expected local endpoint,
with byte-identical private output, at the two ends of this short pass. It
proves nothing about endpoint stability during the later native run. All
existing native preflights, monitoring and trusted-administration
assumptions stay as they are; a new class, change or refusal stops. If MI
requires bracketing of the whole native run, a separately authorized,
Source-safe integration design is still needed; this capsule adds no Source
hook or controller. User permission and actual facts are still pending, so
this is preparation, not an admitted Q1 route.

Each V1 stdout must be valid UTF-8, exactly one line ending in one `\n` (no
CR), matching `[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}`. Each V2 stdout must be one
line holding a JSON string (NaN/Infinity rejected) equal to
`unix://<expected_socket>` (LOCAL_MATCH); anything else stops. Pre/post
stability compares the exact private stdout bytes per class and call.

Observation interval named: the qualification covers only the two sampling
instants per class (pre and post) at the ends of this one pass. It claims
nothing about the time between them, before pre, after post or during the
native run, and no future-wide stability. Private bytes live only in the `qualify_attempt`
frame (`_Private`, redacted repr, unpicklable) and are never hashed,
printed, logged or serialized.

## 5. Bounded backend (`run_bounded`)

The single 2 s deadline is fixed BEFORE `popen` (F2), so spawn and setup
time count: a spawn that returns at or after the deadline stops `DEADLINE`
at once (owned group killed, no read) and can never succeed. Then
select-driven non-blocking reads; each read requests at most
`PIPE_CAP + 1 - len(buffer)` bytes, so no buffer exceeds 4097 bytes, and a
read returning more than requested is `BACKEND_ERROR`. stdout reaching 4097
bytes stops `STDOUT_CAP`. The first nonempty stderr read stops
`STDERR_NONEMPTY` immediately (F3), ahead of any later stdout cap or
deadline; since at most 4096 stderr bytes are read before that stop,
`STDERR_CAP` is retired (unreachable) and the stderr cap is enforced by the
read bound. Exit is awaited with the remaining time; completion at or after
2 s is `DEADLINE`. Precedence is the order of first observation: spawn
failure, deadline after spawn, then whichever of stderr byte, stdout cap or
deadline is observed first while reading, deadline on exit, signal, nonzero
exit, then parsing, then stability. No `communicate`, `capture_output`,
`run` or `check_output` exists (AST control).

OS limitation: a blocking OS call (the spawn itself, or a wait) is checked
only when it returns. There is no timeout observer and no universal
wall-time guarantee; a late return can only be refused, never turned into
success.

Cleanup invariant (diagnostic-specific, needs future MI admission): on any
stop before the direct child is reaped, send SIGKILL to the child's own
process group (pgid = child pid from `start_new_session`) only; the unreaped
child keeps that pid reserved. Then wait at most `CLEANUP_WAIT_S` = 1.0 s.
After a reap no signal is sent. Any kill error other than ESRCH, an unreaped
child after the bound, a still-open pipe after reap, or a close error gives
cleanup `INCOMPLETE`. The first failure is never replaced; a clean call with
incomplete cleanup stops `CLEANUP_INCOMPLETE`. No universal termination is
claimed: a group member that left the group, or a stuck process, may remain.
No existing native/test clock, grace, backstop, assertion or reaping code is
changed or used.

Controlled interruption (F4), decided as a controlled rethrow, not a fixed
refusal: once `popen` has returned the owned child, a KeyboardInterrupt,
SystemExit or other BaseException that is not an Exception, raised anywhere
in setup, reading or waiting, goes through the same cleanup above (same
owned-only signal, same single 1.0 s reap bound, no retry, no new clock).
Each cleanup step (kill, reap wait, selector close, stdout close, stderr
close) still runs once when an earlier step raised; an interruption raised by
a cleanup step makes cleanup `INCOMPLETE` and does not skip the rest. The
first interruption is then rethrown as the same object (a SystemExit keeps
its code), so no outcome is returned: no success, no STOP, no next call.
Before the rethrow the backend clears its private stdout/stderr buffers,
sets the locals holding argv, cwd, env, the child and the injected
interfaces to None, and drops the interruption's original traceback and
chained exceptions. The rethrow itself creates new Python traceback frames
for `run_bounded`, `_one_call` and `qualify_attempt`; before each re-raise
those functions set their env, tuple, binding and interface locals to None,
and `qualify_attempt` clears its private pre bytes. An interruption before
or inside `popen` is rethrown the same way, with nothing signalled or
closed because no owned child is known. Nothing formats or prints the
exception. This is not memory zeroisation: immutable copies of values may
remain in process memory until collected, and no promise is made about the
frames of callers above `qualify_attempt`. A future release entry must catch
the interruption privately (GAP-E1).

The interruption also supersedes a failure already recorded for that call, because no outcome is returned; it never replaces one with
success. `RealSys.killpg` refuses (as ESRCH) to signal a group whose leader
`Popen` has already reaped, because `Popen.wait` handles KeyboardInterrupt
by waiting briefly, possibly reaping, and re-raising. Not covered: SIGKILL of
the diagnostic itself, an interruption while `popen` or another blocking OS
call has not returned (no owned child is known yet, or the call is in the
kernel), and an interruption landing between individual instructions, such
as between a reap returning and its being recorded, or a repeated
interruption inside the cleanup handlers themselves.

## 6. Output

Fixed keys only: kind, schema `r60-context-result-v2`, status
`DATA_ONLY_NOT_ADMISSION`, outcome (`CONSISTENT_LOCAL_MATCH_UNADMITTED` or
`STOP`), stop {code, phase, class, call} or null, rows (per class:
context_syntax VALID, endpoint LOCAL_MATCH, pre_post STABLE) or null,
calls_made, cleanup (`NOT_NEEDED`/`COMPLETE`/`INCOMPLETE`), interval label
(`TEMPORAL_SCOPE`), temporal_scope_confirmed and whole_run_stability (both
null), the three pins, and accepted, admission, native_admission,
user_permission all null. Stop codes: EXTERNAL_INTERVAL_REJECTED,
BINDING_UNVALIDATED, BINDING_CONSUMED, BUDGET_EXCEEDED, ARGV_MISMATCH, SPAWN_FAILED, DEADLINE,
STDOUT_CAP, SIGNALED, NONZERO_EXIT, STDERR_NONEMPTY, STDOUT_NOT_UTF8,
STDOUT_SHAPE, CONTEXT_SYNTAX, ENDPOINT_JSON, ENDPOINT_NOT_STRING,
ENDPOINT_OTHER, CONTEXT_CHANGED, ENDPOINT_CHANGED, CLEANUP_INCOMPLETE,
BACKEND_ERROR, INTERNAL. Retired: STDERR_CAP (see section 5) and
INTERVAL_FAILED (no interval callback exists). Validator codes add
BINDING_SOURCE_TUPLE_UNESTABLISHED, BINDING_SOURCE_ANCHOR_MALFORMED and
BINDING_SOURCE_TUPLE_MISMATCH. Exceptions are never echoed.

## 7. Future Source-shell integration (not implemented, not commissioned)

The existing Source shell is `collab1.ts:92-96`: `nohup bash -lc` with
`umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun
.../collab1-remote.ts`. `remoteMain` builds the child projection
`{PATH, HOME, TMPDIR=ROOT/tmp}` (`collab1-remote.ts:23-25, 243`) and spawns
with `cwd: tree` (`:246-252`); the classes run inside that one process
(`:282`, `:301-306`, `:332`).

Where the pass could sit is not settled. In the pinned Source, `startCollab`
runs the ROOT/tree unpack (archived `collab1.ts:88-89`), the scp of the kit
(`:90`), the caller-supplied `beforeLaunch` (`:84`, `:98`; supplied at
`collab1-part.ts:53`) and the launch (`:99`) back to back in one dev2
process. So Source does have a hook in that same call, `beforeLaunch`, but
using it for this capsule needs a Source caller change, which is not
commissioned here; and no pause point exists between unpack and launch for
a separately run invocation without such a change. This increment is
therefore a CLOSED prepared algorithm, not an operational route. Root owns
the finite later integration design and, if no supported route exists,
reports the bounded scope or permission ask; this packet implements no
Source hook, caller change or transport. Named gaps:

- GAP-I2 insertion seam: no admitted insertion seam or caller adaptation
  exists yet (for example a reviewed use of `beforeLaunch`); the pass has no
  place in the run until Root designs one and it is admitted.
- GAP-X1 deployment and invocation: how the capsule and an interpreter
  reach test2, and the exact SSH invocation that runs the pass, are unbound
  and unadmitted.
- GAP-E1 future-entry cancellation duty: the future release entry must catch
  a rethrown interruption privately, emit no exception, traceback or
  arguments, keep an UNCERTAIN/STOP receipt and never retry.
- GAP-R3 once-only use: the per-object `BINDING_CONSUMED` guard (section 4)
  is not durable; a release needs recorded once-only intent and admission.

- Q-T temporal scope: MI must confirm the qualification-pass-only scope
  (section 4) before any release. It replaces the former GAP-I1 interval
  holder; whole-run bracketing would need a separate authorized design.
- GAP-A1 anchor origin: the `SourceTupleAnchor` values must be constructed
  by the future admitted invoker from the actual approved Source profile,
  independently of the binding; this capsule cannot authenticate that origin.
- GAP-T1 PATH value: the run's PATH comes from the `bash -lc` login startup
  plus the `$HOME/.local/bin` prefix; obtaining that exact value without an
  environment read or an invented clean environment is unsolved.
- GAP-T2 heavy TMPDIR: heavy classes use a runtime-allocated
  `mkdtemp` stage (`real-agent-matrix.ts:592`) that does not exist at pre;
  only SEMANTICS-PLAN S6 proving TMPDIR irrelevant could allow ROOT/tmp.
- GAP-T3 ci_direct cwd: `resolve(import.meta.dir, '..')` is runtime-pending.
- GAP-S omitted names (CODEX_TEST_MODEL, the CODEX_HOST_CONFIG_KEYS_ENV
  variable, CSCB_AD_SRC_DIR, GH_TOKEN): calls are allowed per class only
  after Root proves irrelevance (SEMANTICS-PLAN).
- GAP-C1 client identity: the client sha256 is a bound public pin, but the
  capsule does not hash or open the binary (a probe is barred), so the
  executed file is not tied to the pin. A release needs an admitted check
  that does not reopen the TOCTOU window.
- GAP-R1 trust anchor: a release packet must replace the empty
  `_sealed_trust` with reviewed references and be re-reviewed.
- GAP-R2 entry: a release needs a new, exact argv form constructing
  `RealSys`, reviewed and admitted by MI; this packet adds none.
- GAP-K1 cleanup bound: the 1.0 s post-SIGKILL reap bound and the INCOMPLETE
  state are diagnostic-only and need future MI admission. Invariant: after
  SIGKILL to the owned, unreaped group, wait at most 1.0 s for the direct
  child; otherwise STOP with cleanup INCOMPLETE, never success. It changes no
  native/test grace and grants the client no time beyond its 2 s deadline.
  Also named: the Python stdlib `Popen.wait`, on a SIGINT-raised
  KeyboardInterrupt, itself waits up to 0.25 s more for the child (bounded
  by the remaining timeout) before re-raising. This comes from reading the
  stdlib source; it is not a current test2 Python observation and not an
  extra native grace.
- GAP-O1 blocking OS calls: a spawn or wait that blocks is only checked on
  return (section 5); no observer is added and no wall-time promise made.
  Controlled interruption is cleaned only on the common path section 5
  names; the limits listed there are not covered. The same stdlib
  `Popen.wait` interrupt wait of up to 0.25 s (GAP-K1) applies inside
  `RealSys.wait`, and the future entry's cancellation duty is GAP-E1.
- Endpoint spelling: exact string equality only; an equivalent but different
  socket path spelling stops ENDPOINT_OTHER (conservative).

## 8. What remains for sealing

Current test2 facts (sysadmin facts 1-6), Root's version semantics (all S
items in SEMANTICS-PLAN), the actual run tuple per class from admitted
preparation, User permission for the AGENTS.md diagnostic exception, MI
confirmation of Q-T, the externally built private Source-tuple anchor
(GAP-A1), an admitted insertion seam and invocation (GAP-I2, GAP-X1), the
future entry's cancellation handling (GAP-E1), durable once-only admission
(GAP-R3), admission of the final argv and of GAP-K1/R2, and a new sealed
release packet with fresh review. Until then nothing here may run against a host.

Guide-rule waiver (S6). V2 is `docker context inspect --format ...`, and
AGENTS.md (Agent diagnostics) and the engineering guide's Security section
forbid raw Docker inspection, including with `--format`. Before any release,
the owned ticket must carry an actual dated User entry under
`## Guide exceptions` naming that raw Docker inspection rule. A
caller-supplied `user_permission` digest in a binding is not enough on its
own. While that entry is pending: no call, and no waiver is assumed or
invented.
