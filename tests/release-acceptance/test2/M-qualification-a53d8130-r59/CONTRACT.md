# R59 qualification packet contract — trusted-admin-configured-v1

Status: scratch design and implementation for review. Nothing here is released
for actual capture, observation, staging, Docker, SSH, jobs or native work. MI
admits exact reviewed commands later; until then every actual input is
UNESTABLISHED.

## 1. Trust model (MI-approved, R59 commission)

Trusted box/kernel administrators and the horde account are the administrative
boundary. The native test does not certify resistance to a malicious
administrator, privileged credential holders, retained kernel groups or future
grants. No universal or future negative is claimed, and no owner certificate is
needed. "Private group" means, at collection time:

- supported, fully parsed current configured membership: files-only NSS
  routing for passwd/group (optional initgroups exactly files), every
  /etc/passwd and /etc/group record parsed, no duplicate name/uid/gid, no
  unknown or duplicate explicit member, exactly one account with the caller's
  uid and primary gid, the matching group named after it, no other account with
  that primary gid or as an explicit member, and the group's public password
  field exactly `x`, `!` or `*`;
- actual caller real/effective/saved uid all equal and nonroot, and
  real/effective/saved gid all equal to that primary gid;
- held-FD checks on each 0020 parent: caller-owned, gid equal to that proven
  gid, fstatfs magic ext/XFS/tmpfs, and getxattr `system.posix_acl_access`
  failing with ENODATA.

Unchanged from v3: other-write 0002 refuses everywhere; root-owned 0020 never
qualifies; the strict bootstrap (root-owned non-022 ancestors including `/`,
root-owned public single-link leaves, 1 MiB) for the three account files; leaf
mask 07022, owner, regular-file, executable and link rules; three sealed old
pins and the original `source_identity`/`capture` ASTs; Source/map binding;
every ancestor identity and policy recheck; one-snapshot account recheck;
first-failure-preserving cleanup; byte/depth/output bounds; finite refusal
frames; terminal `os._exit`. `/proc` or ancestor churn remains a disclosed
conservative STOP risk, not owner-guaranteed quiescence.

## 2. Collector (collector.py)

Built from the v3 `capture-facts.py` code bytes by eight exact replacements.
Changed functions: `parent_safe`, `parse_private_group`,
`establish_private_group`, `check`, `main`; every other function AST is
identical to v3 (check-collector.py verifies this against the v3 hash).

- argv: `[]` or `['--check']` is STATIC (reads only packet manifest, member
  bytes and Python ASTs). `['--capture']` is the prospective actual form. Any
  other argv, including every old `--attest-admin-domain-v1` form, extra,
  duplicated or reordered words, refuses `dispatch/packet/ARGV` before any read.
- `DOMAIN_ATTESTED` is removed from the membership and parent checks.
- Success schema is exactly v2 (`DATA_ONLY_NOT_ADMISSION`, `UNACCEPTED`,
  `accepted=null`, `native_admission=null`, `dev2`, `tools`, `old_capture`).
  The policy lives in the sealed `manifest.json` (`policy`) and this contract,
  never in a consumer field.

`--capture` is HELD. The conditional command for MI, not run and not released:
`python3 -I -S -B <packet>/collector.py --capture`. Quiescence and STOP rules
of v3 MI-HANDOFF still apply (pause writes to traversed ancestors, preserve
both streams and exit, never retry).

## 3. Consumer limits

A capture is a collection predicate on dev2 only. It cannot fill an admission
pin, accept a binding, certify the frozen native reader, recovery or
exec-prologue, or say anything about test2. Old consumer schemas omit gid; no
transitive guarantee is claimed.

## 4. Source plan versus current facts

`lane-plan.json` is Root's plan derived from archived Source TEXT pinned in
`source-pins.json` (commit a53d8130, tree 19ec21dd; nine files plus the
audited dependency and swept helper files). It keeps a five-class INVENTORY
(native_base, ci_direct, ci_base_builder, heavy_direct, heavy_base_builder)
with citations, the planned layout (ROOT, ROOT/tree, ROOT/kit/base, ROOT/tmp,
fresh heavy stage) and a gateway inventory. The three formerly uncovered
modules (sched-lanes/plan.ts `commitModules`, codex-login.ts, ci-verdict.ts)
are statically audited from the independent reviewer sidecar
(`audited_modules`); every Docker path maps to the five inventory classes.
Closure is STATIC only; source reading is not Source execution.

Root selected FOUR required observation classes: native_base, ci_direct,
heavy_direct, heavy_base_builder. ci_base_builder is excluded by one fixed
static proof: under the unchanged three-name projection {PATH, HOME, TMPDIR}
CSCB_AD_SRC_DIR is absent, so checkBaseBuildPrerequisites refuses
(ci-run.ts:10445-10446, 10515-10516) before startBaseBuildStep. A required
base found absent is a preparation failure, not an override or an automatic
base-building route. heavy_base_builder stays required because Bun
undefined-env semantics are pending. A newly discovered class means STOP and
a new specification.

Runtime-pending, not sysadmin requests: physical/runtime binding of the pinned
bytes to the code Bun loads, Bun import.meta.dir/realpath, TMPDIR and
undefined-env semantics, actual branch selection, installed client identity
and endpoint semantics. Plans
are not observations: actual paths, inodes, stage names, tool identities,
endpoints and service topology come only from separately admitted preparation
and current observations. No selector or environment change is introduced.

## 5. Record reducer (qualification-records.py)

A pure function over untrusted JSON-like data. It validates and cross-binds
collector frame, source plan, service facts, per-class pre/post selection rows
and User/MI authority references.

- Source plan: exact keys; `classes` equals the four required classes;
  `lane_plan_sha256` equals the reducer constant `LANE_PLAN_SHA256`, the
  sha256 of the finalized `lane-plan.json` (superseded plans refuse). There is
  no input exclusions field; a `ci_base_builder` or other class row refuses.
  This is current-packet binding only, not authentication of a record's origin.
- Coverage: exactly the four classes x pre/post.
- Socket stat integers: `0 <= dev < 2**64`, `0 < ino < 2**64` (unsigned
  64-bit Linux ABI shape bounds, not proof of a real socket).
- `collector.tools` and `collector.old_capture` are OPAQUE objects: only
  their JSON-object type is checked. Their content, the actual dev2/target
  roles and provenance stay in Root's separate origin review. A legitimate
  different opaque object or valid alternative string may stay
  CONSISTENT_UNADMITTED with null admission; that is consistency, not trust.
  No dev2/test2 name difference is required as a stand-in for origin binding. Missing or foreign host/boot, client,
socket, plan, coverage, stability or authority gives `UNESTABLISHED` with
codes. A fully consistent set gives `CONSISTENT_UNADMITTED`; `admission` is
always null. Every record is normalised to exact JSON types (dict, list, str,
int, never bool-as-int or float-as-int) before field access, so any wrong
type at any depth yields a finite code, never an exception or traceback. It reads no files, evaluates no code, echoes no values, and a
record saying "local" proves nothing without origin review.

## 6. Own controls and receipts

- `check-collector.py`: connected fakes through the real `main` and terminal
  AST. Every host interface (fs, ids, xattr, hostname, streams, `os._exit`) is
  faked before calls; in-function `import ctypes` is dispatched to a fake
  module. Plus a sealed-AST comparison with v3. stdout only; exit 0 only when
  all pass.
- `qualification-records.py --self-check`: fake record controls, including
  malformed top-level and nested types, stdout only.
- Receipts: the first writer's harness wrote `../r59-writer/` and the repair
  harness `../r59-writer-fix/` (both kept unchanged). The review-repair
  harness alone writes `../r59-writer-review-fix/` (corrected copy of the
  reviewer controls run against the before image and the packet, stdout,
  stderr, exits, counts, packet-pins.json).

## 7. Not established by this packet

Actual dev2 capture; test2 host/boot/account; installed Docker client identity
and version-specific context semantics; daemon/socket topology; endpoint
selection per class; conditional-branch reachability; class equivalence;
runtime binding of the statically audited Source; CI worktreeRoot == ROOT/tree;
User permission for the endpoint diagnostic (USER-ASK.md); MI admission.
