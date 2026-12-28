# MI phase sequence: R formation, kit landing, release gates, exact-R bootstrap, bindings, admission and sealing

## R116: fresh Source F, concurrent C-F and complete test2-R

For R116, use `precheck.py` and `release-pair.py` below. The historical `mi-phase.py`
sequence in the remaining sections stays compatible with its original records; its
`current_candidate()` selects the old candidate and is **not** the R116 next step.
All commands below remain HELD for MI. Writing this route authorizes no execution.
The proposal starts at package 0.20.0. Root's reviewed Source commit **F** is not the
mechanically formed, tagged metadata descendant **R** at 0.20.1.

Use full commit IDs from Git/receipts, and fresh absolute directories outside the checkout.
`REPO` below means the recorded b.ptr checkout; `C`, `FORMATION`, `PAIR`, `ADMISSION`
and `COLLECT` denote new run-specific absolute paths. These are argv slots, not shell
assignments or instructions to copy old successful evidence.

1. Root reviews and commits the complete Source proposal, obtaining F. With clean
   b.ptr/HEAD at F, run each of these fixed CLI verbs with
   `--repo REPO --commit F --lineage C`:

   ```text
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/precheck.py select --repo REPO --commit F --lineage C
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/precheck.py render --repo REPO --commit F --lineage C
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/precheck.py prepare --repo REPO --commit F --lineage C
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/precheck.py check-prepared --repo REPO --commit F --lineage C
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/precheck.py submit --repo REPO --commit F --lineage C
   ```

   Selection/prepare/check/submit require clean intended F. Submission seals the
   actual C job ID, original context/packet and selection; a lost response is never
   resubmitted. **C need only be submitted to begin test2; C green is a final gate.**

2. MI mechanically forms R using the checked-in `release-pair.py form` phase,
   rather than hand-editing metadata or invoking the stale candidate driver.
   Read-only `formation-command` prints the exact argv and its decision template:

   ```text
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py formation-command --repo REPO --source F --c-lineage C --decision FORMATION_DECISION --out FORMATION
   ```

   MI's decision records its actual reference, `approved:true`, the printed argv
   digest, concurrent C/test2 sequencing and the explicit deferred full Unit/full
   integration gates on exact R. The executable `form` command uses those same
   options. Its existing-guide preflights fetch/verify main at F, check AD release
   pins and host compatibility, npm/Bun authentication, canonical npm registry,
   unpublished 0.20.1 and frozen dependencies. It runs `npm version patch
   --no-git-tag-version`, the existing changelog rewrite, verifies exactly the two
   metadata files, commits `Release v0.20.1` with the Codex trailer, creates the
   annotated local tag, and derives `release-receipt.json` through the existing
   `generate-bindings.py release_receipt` algorithm. It neither publishes nor
   installs/releases anything. Main landing/synchronization at F and the exact
   MI formation decision are still prerequisites; no such action ran in the writer.

3. Using R from that receipt, derive the retained pack, source bundle, receipt and
   fresh finite R66 capsule/profile rebind. No C terminal-success dependency:

   ```text
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py prepare --repo REPO --source F --release R --c-lineage C --run RUN --out PAIR
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py commands --prepared PAIR --admission ADMISSION
   ```

   `commands` returns complete prepare/start/collect/stop argv and their hashes.
   The admission binds the submitted C lineage/job/F, R receipt, exact retained
   pack, new endpoint profile and all four vectors. Existing reviewed semantics,
   actual client/package/socket/interpreter facts and five capsule trust maps must
   qualify through the unchanged R60/R66 held-FD validator. Seven arbitrary
   `SEALED` booleans or hashes cannot replace that qualification. The new profile
   still needs its real Root/MI proofs, window/recovery choice and pgm monitor
   reference; the writer creates none. pgm owns the 30-minute account totals and
   $30/hour stop; MI monitors C notices and owns stop/recovery.

   `admission.reference`, formation `decision.reference` and pgm's
   `monitorReference` retain the literal actual record identifiers: nonempty,
   trimmed, one-line strings of at most 1024 UTF-8 bytes. Bare 40/64-hex values
   refuse. `recordSha256` and argv fingerprints remain separate strict hashes;
   running a command creates no approval or monitoring record.

4. With the exact admission and the required API key in MI's environment only,
   run the vectors printed above. The common concrete forms are:

   ```text
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py prepare --prepared PAIR --admission ADMISSION
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py start --prepared PAIR --admission ADMISSION
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py collect --prepared PAIR --admission ADMISSION --out COLLECT
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py stop --prepared PAIR --admission ADMISSION
   ```

   The admitted collect `--out` is a **snapshot root**, not a one-use leaf. Reuse
   that exact full argv for monitoring: each call creates the next fresh
   `snapshot-0001` ... `snapshot-0128`, preserves every earlier byte, and returns
   the actual snapshot path. Responses carry observed time, current phase, error,
   owner and newly known process/container identities. MI follows the accepted
   monitoring plan with no more than 30 minutes between observations, observes
   C notices, and stops on failure. Acceptance checks the bound observation
   history and every start/interior/stop coverage gap (maximum 30 minutes), without extra context
   calls. A working snapshot never consumes the next collect opportunity.
   Successful short runs need no minimum-duration wait; terminal collection may
   happen after the recorded stop, with no post-stop coverage requirement.

   Transport is the recorded `horde@gmahoney-test2.ov-agent-farm.svc.cluster.local:22`
   route **via ad-test-bastion**, host-key checks on, no agent forwarding and one
   connection attempt. Key presence/shape is checked before start intent; thereafter
   a lost response is collect-only. The key crosses private stdin/environment, never
   argv or files. No OAuth/Enterprise fallback exists. This profile uses the AD core
   already verified in the /ci base; no host AD installation or override is required.
   The unchanged HOST invariant's read-only AD list probe receives a temporary
   public core exported by a recorded, capped base container, verified against
   Source's `AD_SHA256` and rechecked before use. Its directory is removed during
   cleanup; no host AD configuration or PATH is installed or changed.

   Original scheduler stdout stays byte-identical. C collection remains supported
   after metadata-only R advances HEAD: use `precheck.py collect` with the original
   F/C and `--phase status`, `wait`, then `results`, followed by `retain` and
   `validate`. Those evidence verbs bind immutable F, original selection and seals;
   they do not demand that HEAD still be F or import C2.

   Test2 executes the **unfiltered full Unit suite**, ordinary full `/ci` (reader
   `full-pass`), its separately required Test 78 (`selective-pass` retained), every
   heavy version/script/model/runtime-latest variant with only repeat trials 2/3
   removed, then the actual Codex/API-Claude live pair. No product timeout is
   shortened. Unit's raw JUnit population must match every committed test file;
   documented environment-dependent skip identities retain their actual counts.
   The new combined classification is `FULL_POPULATION_PASS`, not an old
   `SCHED-LANES PASS` or repeated-heavy matrix credit. All legs install/carry the
   same retained pack SHA256, and the live installed-member inventory checks bytes.

   Unit runs physically on test2 in an owned local Docker container from the
   committed canonical bootstrap recipe. A fresh derived context exports the
   actual three command receipts, logs and JUnit before private `/out` scratch
   cleanup. Canonical input and its seal remain intact; the derived context has
   a separate seal. Its proof is `LOCAL_TEST2` with no scheduler authority.
   Docker uses the qualified host tuple; Unit receives no secret mounts or env.
   The fixed container name and run labels are recorded before create, with
   4 CPUs, 12 GiB memory/swap, the canonical 4096-PID Unit budget and networking
   disabled. An uncertain create/start is recovery-only. Recovery verifies ownership, stops with the 30-second
   grace, joins and confirms removal. Acceptance checks exact-R Source, both
   context seals, derived entry bytes and image/container custody. Both Dockerfiles
   are retained, checked against their inventories and compared for the exact
   binding COPY addition. Raw `unit.log`
   and `unit.xml` use the existing 1-GiB artifact bound; JSON receipts retain
   their 16-MiB bound.

   Native/model work starts only within the admitted window. Expiry stops and joins
   owned in-flight children (Unit included), applies the 30-second TERM/KILL grace,
   and retires recorded containers. The 16-call OTEL override remains confined to
   the approved context show/inspect diagnostics. No other Docker/native child
   receives it or a new endpoint selector. Selector-bearing ambient environments
   refuse before qualification; Source/recovery use the same qualified tuple.

5. Revalidate both branches of evidence together; a test2-only verdict is not release PASS:

   ```text
   /usr/bin/python3 -I -S -B REPO/tests/release-acceptance/release-pair.py accept --prepared PAIR --collected TERMINAL_SNAPSHOT --c-authority C/authority.json --out NEW_AUTHORITY
   ```

   Acceptance recalculates C-F, verifies start/admission binding, exact pair IDs,
   raw full Unit/integration and all-once heavy evidence, pack/native identity,
   correlation, provider, retained sessions and mandatory cleanup. Only
   `C_AND_TEST2_PASS` meets this combined gate. It performs no publish/install action.

Recovery is independently usable by sysadmin from the durable dev2 start/stdout,
`dev2-identity.json` and collected `status.json` identities. The remote fixed stop
invokes the checked-in `release-recovery.ts stop BINDING` with the provenance-bound
Bun leaf, existing `ci-verdict` stop/grace, full kernel argv/PID/start/boot checks,
and safe inspection plus stops of recorded names/labels only. Its read-only `status`
verb exposes liveness, not acceptance. Recovery never treats wrapper exit as proof
of child/container cleanup. Preserve failed runs for recovery; do not relaunch.

Full-suite duration is unmeasured until the authorized real test2 run. The actual
Unit/integration/heavy population can require hours; admission must cover it.
The writer ran only bounded offline controls and made no C/test2/model/release call.

## Historical fixed phase route

MI runs these after review, one phase per command, in the order below. No Child Agent or Root runs them.
Every phase is one call of the committed driver, with nothing to substitute:

```sh
/usr/bin/python3 -I -S -B /home/horde/projects/claude-slack-channel-bots-project/.worktrees/b.ptr/claude-slack-channel-bots-main/tests/release-acceptance/mi-phase.py <phase>
```

`mi-phase.py list` prints the fixed order and each phase's record state, read-only. The driver derives
every identity itself: SEL from the formation receipt, P and R from its own earlier results, and every
attempt, receipt, output and decision from the fixed paths in its source. After the original npm PASS,
`successor-adopt` selects the reviewed descendant for C, D and release through `current_candidate()`;
the original P and npm evidence keep their original meanings.

Rules the driver enforces for every phase:

- It refuses unless every earlier phase has a passing latest result. An intent without a result
  (UNCERTAIN), or a failed result, blocks other phases. Under R113b, the same phase may simply be rerun
  when its latest result is `STOP_BEFORE_EFFECT` and its intent is absent. The new numbered record names
  its immediate predecessor in `retry_of`; every failed file stays unchanged. There is no one-use limit
  or operator hash argument. Intent-present, post-effect or unknown/incomplete custody refuses rerun.
- It writes `R-phases/<phase>.intent.json` (argv, cwd, the pre-state it checked, the driver's own sha256)
  with O_EXCL and fsync before the phase's one effect, runs one fixed argv with no shell, then writes
  `<phase>.result.json` (exit, stdout and stderr digests, post-check, derived values), with stdout and
  stderr kept beside it.
- Capture phases write their receipt directory instead: `argv.json` before the run, then `stdout`,
  `stderr` and `exit`. The driver exits with the child's own status.
- A phase whose decision file does not exist yet is HELD: nothing is recorded and the same phase may be
  called again once the file exists. A failed pre-state check is STOP_BEFORE_EFFECT: its result is
  recorded, no intent or effect follows, and later phases refuse until a passing safe rerun. Exit 3 is STOP or HELD, 4 a
  driver error, and any other non-zero exit is the child's own.
- Children run with MI's existing environment and routing unchanged (`npm`, `node` and `bun` are resolved
  to absolute paths through it); the driver emits and records no environment value.

Commit messages are checked-in data under `tests/release-acceptance/commit-messages/`. Each ends with one
blank line and `Co-authored-by: Codex <noreply@openai.com>`, exactly once. Git runs with the existing
configuration and hooks; the driver never changes config, forces or bypasses a hook.

## Decisions (written only by their owners, never by the driver)

All under `/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/`:

| File | Owner | Holds | Needed by |
|---|---|---|---|
| `R-successor-decision.json` | MI | `kind: R_SUCCESSOR_ADOPTION_V1`, `approval_reference`, `guide_approval_reference` and `bindings` from the read-only preview below | `successor-adopt` |
| `R-user-ok-guide-432ef932.json` | User, recorded by MI | `{"user_ok": {"patch_sha256": "432ef93214acda1d149dd34c3e39adbcc819a2a204d08a228ee7355c3508caba", "reference": "<the actual User OK record>"}}` | `guide-apply` |
| `R-window-decision.json` | MI | `{"window": {"start_utc": "YYYY-MM-DDTHH:MM:SSZ", "end_utc": "YYYY-MM-DDTHH:MM:SSZ"}}`, start not before the bootstrap run ended | `generate` |
| `R-native-evidence.json` | MI | `{"external_evidence": {...}}` with exactly `source_exact_M`, `physical_host_separation`, `drain_and_residual_stop`, `operator_route`, `whole_run_window_and_cleanup_plan`, each an actual review record identifier | `qualify-native` |
| `R-mi-decision.json` | MI | `{"mi": {"approval_reference_identifier": "<actual review reference>", "recovery_after_window_end": true or false}}`; a digest-shaped reference is refused | `admit` |
| `R-root-semantic-review.json` | Root | the `r68-root-semantic-review-v1` record: reviewer `Root`, decision, reference, decided_utc, the observed client version and every semantic item | `prove` |
| `R-mi-user-permission.json` | MI | the `r68-mi-user-permission-v1` record: `selected_by` `MI`, the granted User permission reference, decided_utc | `prove` |
| `R-proofs-01/review-decisions.json` | MI and Root | one review row per produced proof, naming its exact digest | `seal` |

Running a command never creates approval, and no reference is a digest.

The successor's guide patch is the separate external file `R-successor-guide.patch`, approved by the
User's fact-only authority and named by `guide_approval_reference`. It is never applied or written by
adoption. To obtain the decision's `bindings`, the owner runs the committed driver with
`successor-bindings FULL_COMMIT`. This read-only preview accepts only a complete 40-character commit ID
and writes JSON to stdout. Before printing, it applies the selected patch with adoption's unchanged
strict `apply_unified` parser and requires the exact resulting committed guide bytes. It accepts standard
Git full-index and plain unified patches. Wrong paths, unsupported metadata, incorrect index identities,
wrong context or a different resulting guide refuses before any new decision is created. It derives the original SEL/G/README/P identities, the successor
commit/tree
and every recursive entry's mode/type/object ID/path, all 38 original phase-file digests, every file in
both frozen handoff folders and the separate patch digest. The owner supplies the two actual approval
references; neither may be a digest. The driver never writes this decision.

## R113a/b pre-effect reruns and adoption

Every phase can be rerun after its latest intent-free `STOP_BEFORE_EFFECT`. Call the ordinary phase name:
no recovery flag or hash is required. Nonrepeat phases retain their unnumbered first record and create
`.2`, `.3`, and so on. Repeated polling phases retain `.1`, `.2`, and so on and the existing successful
poll budget; pre-effect stops spend no poll. A new intent/result's `retry_of` names its immediately prior
failed record. There is no once-only limit. A later STOP or UNCERTAIN supplies no fallback to an earlier
success. Completion, derived values and intent consumers use the legitimate latest record.

The existing `R-successor-guide.patch` stays byte-identical. Standard
`git diff --binary --full-index` and plain unified inputs use the single `apply_unified` consumer in
preview and adoption. Exactly one file is allowed: both the Git prologue's and unified headers' a/b
paths must be `docs/testing-guide.md`. Optional full index hashes must match the Git pre-image and
post-image blob identities. Rename, old/new mode, binary, new/deleted file metadata, additional files,
wrong context/counts or missing final LF refuse. No patch renderer or manual stripping is needed.

For the committed R113 descendant, after Root review and checks, use the committed driver with
`/usr/bin/python3 -I -S -B` and this checkout's `tests/release-acceptance/mi-phase.py`:

1. `successor-freeze-v3 FULL_COMMIT` creates
   `r68-mi-handoff-v3-attempt-2/provenance.json` and `frozen-files.sha256` exclusively. It automatically
   binds the latest pre-effect failure, full committed tree/entries, selected Source bytes, original
   history, v1/v2 and all retained failed-input/old-v3 bytes. It reads Git modes only, never on-disk
   permission/ownership values, and performs no build acceptance. Old `r68-mi-handoff-v3/` stays
   never-adopted evidence; its old Source rows are not compared to the descendant's working tree.
2. `successor-bindings FULL_COMMIT --next-attempt` validates the unchanged original Git patch and prints
   complete bindings, including the next decision path, automatically derived by Source. For the first
   rerun it is `/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/R-successor-decision.attempt-2.json`.
   Later pre-effect failures advance that suffix. No old file is rebound or overwritten.
3. MI writes a NEW owner decision at that generated path: `kind: R_SUCCESSOR_ADOPTION_V1`, the two actual
   approval references and the complete unedited preview object as `bindings`. The driver creates no
   approval or decision. Original failed patch, decision, result and absent intent keep their meanings.
4. `successor-adopt` uses the next numbered record and decision automatically. Both new records name the
   prior failed record. All old historical/npm/prior-phase, uncertainty and successful-replay guards
   remain. The original 38-file historical population remains exact; when a historical phase legitimately
   reruns, its selected population is checked with the same 38-file shape and all prior attempts are
   retained in bindings rather than discarded.

`list`, completion and `current_candidate()` use the latest attempt. C/D re-read its intent, decision,
patch, complete bindings and new freeze. Follow the existing C through D route and stop; no new native
or release authority is added.

Writer checks are `bun run typecheck`, then
`/usr/bin/python3 -I -S -B tests/release-acceptance/python-static.py` with every changed/new Python path
(including itself), then `bun test tests/release-acceptance/test2/adoption-recovery.test.ts`, then
`bun test tests/release-acceptance/test2/bootstrap-regressions.test.ts`. Python compiles bytes in memory
without importing/executing inputs or writing pycache. Tests use scratch HOME/state and the unchanged
process-group owner. These are development evidence. Under R113c, Root reviews directly and its local
post-commit checks are typecheck, the new driver tests and bootstrap regressions only; the one C job
supplies the full run. A qualifying infrastructure fix retains its failed receipts, adds a discriminating
regression and receives a new numbered check namespace; product failures and possible live effects stop.

## 1. Formation and candidate P

| Phase | Effect and checks |
|---|---|
| `fetch-main` | `git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main` in the frozen Source checkout. |
| `select-main` | Only when the main checkout is on `main`, clean (no tracked, staged or untracked change) and exactly at the just-fetched origin/main. `shipped-bytes.py select-main --ref refs/remotes/origin/main` writes `R-formation-receipt.json` once (selected main commit, tree, path-map digest and the selection producer's own sha256). Refuses a main that already holds the kit; the recorded commit must be the just-fetched main. |
| `guide-apply` | HELD until the User OK file exists (checked first, before any guide effect). In the main checkout (`/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main`), not b.ptr: requires it on `main`, clean and exactly at SEL, and the last fetched origin/main still SEL; checks the patch is the reviewed bytes `432ef932…caba` for one path and that it applies there (`git -C <main checkout> apply --check --index`), and freezes in the intent the path's mode, current blob and the expected post-apply blob and bytes digest, derived by strict application to the main checkout's indexed bytes. Then `git -C <main checkout> apply --index`; the staged diff must be exactly that one blob change with the mode unchanged, HEAD still SEL, and the work-tree bytes must match. |
| `guide-commit` | Requires local main still exactly SEL, origin/main still SEL and the main checkout's index to still hold exactly the frozen guide change and nothing else; commits there with `guide.txt`. The commit G must be local main's HEAD with sole parent SEL, its diff from SEL exactly that change, the checkout clean and origin/main still SEL. Records `G`. G is not pushed: main is published only once, SEL to P, by `push-main`. |
| `ff-bptr` | `git merge --ff-only G` on b.ptr, G from `guide-commit`'s own result, only when b.ptr is an ancestor of SEL and local main is still exactly G (clean, sole parent SEL) with origin/main still SEL. b.ptr must then be G. |
| `readme-commit` | Requires b.ptr at G and local main still G with origin/main SEL. Checks README.md is the reviewed bytes `7f4ddf4d…f21ef`, `scripts/sched-lanes/collab1-part.ts` is the reviewed bytes `0900ad86…e3fa` and `tests/sched-lanes.test.ts` the reviewed bytes `a5d166b0…9680` (both modified in place), and that nothing but those three and untracked kit files is dirty, commits README.md alone; the landing must be exactly one commit on G, `M README.md` with its mode unchanged. |
| `kit-stage` | Before the effect, freezes in the intent the complete expected kit set `[mode, blob, path]` (every untracked, non-ignored file under the route and the three test files, hashed as Git will stage it) and the two tracked changes `[old mode, old blob, new mode, new blob, path]` of `scripts/sched-lanes/collab1-part.ts` and `tests/sched-lanes.test.ts` (unshipped: package.json `files` omits `scripts/sched-lanes` and `tests`); STOP if either is not the reviewed bytes, changes mode, or anything else is dirty, untracked or a symlink. Then `git add --` the kit paths and those two; the staged `--raw` diff must equal exactly that set, the kit added and the two modified, with those modes and blobs. |
| `kit-commit` | Requires the index to still equal the frozen set (kit, helper and test), commits with `kit.txt`, and requires the commit's diff from the README commit to equal it exactly and the tree to be clean. |
| `candidate-p` | No effect. Records `P` = b.ptr (the kit commit) when the tree is clean, local main is still G with origin/main SEL, and the chain is exactly SEL → G → README → kit: kit's sole parent the README commit, README's G, G's SEL, three commits from SEL to P. P must also carry the guide patch's link target `tests/release-acceptance/test2/README.md` as an ordinary committed file (blob, mode 100644 or 100755); absent, a directory, a symlink or a gitlink is `GUIDE_LINK_TARGET_NOT_IN_P`. |
| `npm-unpublished` | `npm view claude-slack-channel-bots versions --json --registry=https://registry.npmjs.org/` must exit 0 with an answer of at most 1 MiB of UTF-8 JSON (accepted bytes, checked after the whole answer is captured; the bound does not limit capture) that is a non-empty list of version strings (or npm's single string for one version) without 0.20.1. 0.20.1 present is `VERSION_ALREADY_PUBLISHED`; any non-zero exit (including E404, network, auth or registry errors), malformed JSON, a non-string or non-version entry, or oversize output is STOP. An error is never read as absence. |
| `successor-adopt` | No operational effect or child. Runs after the original npm PASS, with safe pre-effect reruns as above, through the same prior-result, STOP/UNCERTAIN and replay checks. Requires the decision to equal the complete computed bindings, b.ptr clean at a strict descendant of original P, main still clean at G and origin still SEL. The delta may contain only ordinary acceptance/test additions or same-mode modifications and the guide bytes obtained by strict application of the separately approved patch to original P. The running driver must be committed in the descendant and the guide link target must exist. Writes only its new intent/result; preserves all old records, the original npm PASS and v1/v2. Every C/D/release selection rechecks the adopted decision and full bindings. |

The guide patch is never edited here. Without the User's OK, `guide-apply` stays HELD, so G, P, the kit
landing and R are not formed.

From `guide-commit` until `main-verify` passes (or a STOP), local main holds G, which is not on origin:
this is one coordinated, unpublished integration. MI keeps the main checkout quiet for that interval (no
commit, checkout, pull, reset or push there by anyone). The guide's reviewed test-route link target exists
in the b.ptr candidate and so in P; it is not copied or linked into main, and main is first published at P,
where the link resolves. Every later phase until `local-main` refuses if local main is not exactly G (clean,
sole parent SEL) or the fetched origin/main is not SEL; the driver never repairs a moved main.

## 2. Commit-bound scheduler precheck at P

Here and below, P means the successor selected by the one `current_candidate()` function; original
formation and npm records still name original P. No completed phase or npm query is replayed.

The same committed `bootstrap.py` phases as the exact-R bootstrap, bound to this P, attempt
`R-precheck-attempt-01` and authority `R-precheck-authority-01.json`:

`pre-render`, `pre-prepare`, `pre-check-prepared`, `pre-submit`, `pre-wait` (repeat until its result is
terminal), `pre-status`, `pre-results`, `pre-retain`, `pre-validate`.

prepare writes prepare-intent before any effect; check-prepared re-runs submit's own `check_prepared`;
submit writes submit-intent before transport and is never retried (an uncertain submission is STOP). The
job is `jobsched submit --notify all` to the bot and channel in `bootstrap.py`, with network off,
4 CPUs, 12 GiB, 10 GiB disk, 60 minutes and `--avoid-host gmahoney-test2`; the scheduler's one-exclusive
admission is unchanged. Its Unit run is the unchanged all-tests dispatch of the pinned v5 templates,
which is the complete-population oracle (`unit_population_basis`). The committed Unit entry
(`bootstrap/templates/unit-entry.py`) installs the frozen lockfile in the image, then runs typecheck,
`check:mocks` and the full `bun test`, and `validate` requires all three exits to be 0. So the fresh
committed precheck at P closes the stale local ADrc.3 compile question only when its actual validated
result is green; until that run exists the question stays pending, and nothing waives it. No local or dev2
`bun install`, typecheck, mock or Unit run is made. The precheck authority is review evidence for P only
and is never passed on.

## 3. Land P on main, then the release gates at P

| Phase | Effect and checks |
|---|---|
| `main-guard` | Requires local main clean and exactly G. Fetches main again; STOP unless origin/main is still SEL and local main still G. No merge or rebase. |
| `local-main` | `git merge --ff-only P` in the main checkout, only when it is on `main`, clean (no tracked, staged or untracked change), its HEAD and `refs/heads/main` are exactly G (sole parent SEL), origin/main is still SEL, and G is an ancestor of P. The main checkout must then be at P and clean. |
| `push-main` | `git push origin refs/heads/main:refs/heads/main`, a normal fast-forward push SEL → P (no force), only when local main is P and clean and the fetched origin/main is SEL. A rejected push is STOP. |
| `main-verify` | Fetches main; STOP unless origin/main, local main and b.ptr are all P. |
| `npm-auth` | CONTRIBUTING preflight gate 4 (SR-2.4, `scripts/preflight.sh`), pinned to the canonical registry: `npm whoami --registry=https://registry.npmjs.org/`, only when b.ptr, local main and the fetched origin/main are all P and the tree is clean (P and origin/main recorded in the intent). Exit 0 with one non-empty line passes; any non-zero exit is STOP with that exit. No login, config write or credential read. |
| `npm-registry` | SR-2.4a as `scripts/preflight.sh` runs it: `npm config get registry` (read-only), under the same P binding. With every whitespace character removed the answer must be exactly `https://registry.npmjs.org/` or `https://registry.npmjs.org`; anything else is `NPM_REGISTRY_NOT_CANONICAL`, and any non-zero exit is STOP with that exit. Only the answer's byte count and sha256 are recorded; no stdout or stderr file is kept. |
| `bun-whoami` | SR-2.4b as `scripts/preflight.sh` runs it: `bun pm whoami` (read-only), under the same P binding. Exit 0 passes; any other exit is STOP with that exit. |
| `host-ad` | Before any effect, the installed client the check resolves, `node_modules/agent-director/package.json` in the b.ptr worktree, must name `agent-director` at exactly the version P pins in both `package.json` and `bun.lock` (workspace dependency and resolved entry); otherwise STOP_BEFORE_EFFECT `INSTALLED_AD_NOT_LOCKED:<package_pin, lock_pin, installed_missing, installed_malformed or installed_version>`, and the intent freezes the three versions and the path. Nothing is installed: the client installed now is 0.22.0-rc.3 while the current pins are 0.22.0, so unless the frozen dependency is in place by then this phase is an honest STOP. Then CONTRIBUTING preflight gate 6 (SR-2.5) as `scripts/preflight.sh` runs it for the `patch` bump: `bun scripts/ad-version-check.ts patch` in the frozen Source checkout, under the same P binding. Exit 0 with its one `SR-2.5 (preflight): host agent-director …` pass line passes (a NOTE on stderr is allowed); exit 15 (`AD_VERSION_CHECK_FAIL_EXIT_CODE`) or any other status is STOP with that exit. A host agent-director the client does not accept is an honest STOP; nothing is installed or waived. |

## 4. Form R (publish step 1 metadata, no push, no publish)

| Phase | Effect and checks |
|---|---|
| `release-version` | `npm version patch --no-git-tag-version`; package.json must then hold 0.20.1. |
| `release-changelog` | The `scripts/publish-prepare.sh` SR-3.1 node transformation, copied unchanged, for 0.20.1 and today's UTC date (recorded in the intent); the change set must be exactly ` M CHANGELOG.md` and ` M package.json`. |
| `release-stage` | Requires the change set to be exactly ` M CHANGELOG.md` and ` M package.json`, then `git add -- package.json bun.lock CHANGELOG.md`; staged must be exactly those two files as modifications with mode 100644 unchanged, and nothing left unstaged. |
| `release-commit` | Requires exactly those two staged modifications, commits with `release.txt`; its parent must be P and the tree clean. |
| `release-tag` | `git tag -a v0.20.1 -m "Release v0.20.1"` (local only); records `R`. |
| `shipped-guard` | Requires R's sole parent to be the same `current_candidate()` selected for C, D and release metadata. Then `shipped-bytes.py` over the original formation receipt and R, with the README digest and 0.20.1. Candidate A is SEL with R's README.md, CHANGELOG.md and package.json; candidate B is R. STOP on any shipped difference, a CHANGELOG that is not exactly publish step 1 of SEL's (`CHANGELOG_NOT_MECHANICAL`), or a selection producer that is not R's committed `shipped-bytes.py`. |

R is not pushed or published, and nothing is restarted. bun.lock holds no root version, so it is
unchanged.

## 5. Exact-R bootstrap

`r-render`, `r-prepare`, `r-check-prepared`, `r-submit`, `r-wait` (repeat until terminal), `r-status`,
`r-results`, `r-retain`, `r-validate`, as in section 2, bound to R with attempt `R-bootstrap-attempt-01`
and authority `R-bootstrap-authority-01.json`. Validate requires the public scheduler image identity
(`IMAGE_ID_MISSING` otherwise) and its consistency across status and results; the generator copies it
into `generation.json`. The generator re-runs this validation itself, so the authority file is for review
only.

## 6. Current observations

| Phase | Effect and checks |
|---|---|
| `dev2-capture` | Receipt `R-dev2-receipt-01`: the R59 collector `/usr/bin/python3 -I -S -B <frozen Source>/tests/release-acceptance/test2/M-qualification-a53d8130-r59/collector.py --capture`. Python/ssh/bash facts only, never Docker. |
| `test2-capture` | Receipt `R-test2-current-01`: `/usr/bin/python3 -I -S -B <frozen Source>/tests/release-acceptance/test2/R-test2-current-r68/observe.py observe --mi-observe-once gmahoney-test2`, one SSH call through `ad-test-bastion` to test2 only. |
| `test2-observation` | No host contact. Writes `R-test2-observation.json`, the existing observer's own document from the `test2-capture` receipt, for the generator's boot binding. |

The test2 observation contract: the existing pinned one-call body runs unchanged, followed by a fixed
tail that records only `/usr/bin/docker` identity and SHA-256 (read with O_NOFOLLOW), the one installed
dpkg package listing it with its version, lstat metadata of `/var/run/docker.sock` with its resolved
path, and the remote clock at the end of the same call. It runs no docker command, never connects to the
socket or a daemon, uses no root, sudo or systemd bus, reads no environment value or private config, and
makes no other SSH call. The 16 runtime context calls stay unused. test3 is never contacted.

## 7. Generation, native qualification, admission, proofs and sealing

| Phase | Effect and checks |
|---|---|
| `generate` | HELD until the window decision exists. `generate-bindings.py observe` to `R-generation-01` with the R bootstrap attempt, the window, the dev2 receipt and the test2 observation. `source-inputs.json` is written here and never recreated or moved. |
| `qualify-native` | HELD until the native evidence exists. Writes `R-native-qualification.json`; no tool runs. |
| `attach-native` | Attaches it in place (same `source-inputs.json` inode); expects `NATIVE_ATTACHED_UNADMITTED`. |
| `admit` | HELD until the MI decision exists. Re-derives the generation byte for byte and writes `R-admission-01`; the proposal stays UNADMITTED and the seven gates UNESTABLISHED. |
| `prove` | HELD until the Root semantic review and MI User-permission selection exist. `generate-bindings.py prove` runs the committed `prove.py` over the generation (including its derived `source/run-identity.json`), admission, test2-current receipt and the two decisions and writes the seven proofs plus `provenance.json` to `R-proofs-01`. |
| `seal` | HELD until MI and Root have reviewed the produced proofs and written `R-proofs-01/review-decisions.json`. Re-derives the admission, checks every proof and decision, re-runs `prove.py` on the recorded inputs (`PROOF_NOT_REPRODUCED` on any edit), writes `R-generation-01.sealed` with the kit `manifest.json` and `SHA256SUMS` re-pinned, then reruns the 98304-byte populated command gate and the connected runtime-path check. AUTH_PIN and NATIVE_PIN are the native wrapper's, set at generate and attach-native; seal does not change them. |

Run identity: `generate` derives the collab1 remote suffix from R and the validated bootstrap nonce
(`sha256("cscb-r68-run-suffix-v1\0" + commit + "\0" + nonce)`, first 16 hex) and writes
`source/run-identity.json` `{commit, suffix, remote, treeHash, derivation}`; `treeHash` is the Source
`treeDigest` (`cscb-tree-v2`) of an actual local extraction as `archiveCommit` makes it: `git archive
--format=tar` piped to `tar -x` with Source `preparationEnv`, 128 MiB and 120 s per command, hashing the
extracted modes and bytes as found. Nothing sets a umask or normalizes a mode, so generate must run under
the same profile (umask, Git configuration) as the Source run. The kit's `native-api.ts`
passes that suffix to `runCollabPart` as its fourth argument, which validates it before any effect and
refuses a `--resume` whose saved remote differs. Its `runAPI` reads Source's saved `collab1-state.json`
before every transfer and the launch handshake, the first transfer included, and refuses unless it names
that commit, remote and `treeHash`; transfer argv are passed unchanged. `prove` binds the capsule
`run_tuple` reference and the public digest to that record, and `seal` recomputes the suffix, checks the
kit passes it and carries that guard, and sizes the command gate with that remote. No run-tuple file is typed or supplied.

Both attempts' `context/` folders stay as evidence: bootstrap validation and every generate, admit and
seal re-derivation read them, and the driver has no deletion phase. Any later retirement is outside this
route, at the applicable kit's actual retirement boundary after its last consumer.

## Final R release gates (not run here; none is claimed)

These remain required before R is published and are owned by the later publish run (`npm-auth`,
`npm-registry`, `bun-whoami` and `host-ad` above run before `release-version` at P; the publish run's own preflight repeats them): main
equal to origin/main, full `/ci`, heavy, live and GS runs, model-verdict closure (CONTRIBUTING "TLA+ model checks": every merged change
since the last release has a verdict), the SR-2.8 pinned public release and base provenance recheck,
the actual `npm pack` and smoke of R, and publish itself. The recorded R-only decision applies: the M
campaign is dropped.
