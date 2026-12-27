# Conditional explicit passwd/group proof v3 — repair review required

MI commissions a new parent policy, tightened by the latest clarification to ALL
captured input parents: old code pins, source map, boot, and every tool. This is
not a claim of unchanged v2 policy. Every ancestor, including /, must be a
physical directory owned by root or the caller. Other-write 0002 always refuses.
Group-write 0020 qualifies only for a caller-owned parent whose actual gid equals
the proven caller primary/effective private gid. Root-owned 0020 never qualifies.
Setgid alone does not confer write. Existing leaf mask 07022, ownership, regular
file, executable, link, byte/hash, Source2775 and map single-link policies remain.
No permission, executable route or Source change is made.

## Necessary owner fact, not inferred by this program

The parser proves only explicit /etc/passwd and /etc/group entry exclusivity.
It does not establish all configured grants or every actual possible writer.
The capture-host box sysadmin must independently establish a pre-call
ADMIN-DOMAIN-v1 record, with host/boot, scope, observation time and accountable
owner, covering Linux local POSIX DAC and these separate premises:

- gshadow/newgrp/sg membership and password grants; pam_group rules;
- sudo run-as group grants; systemd Group= and SupplementaryGroups= grants;
- setgid executables, credential brokers and other privilege/capability delegation;
- old/saved kernel gid holders, including inherited groups predating the databases;
- namespaces/idmaps, remote principals and other non-account routes to this gid;
- ACL/mount/filesystem semantics without another effective-writer mechanism;
- trusted administration preserving these premises and NSS/database stability
  through the capture interval.

These are premises, not observed host facts. No private files are read to prove
them. Trusted uid administration already underlies v2's caller-owned paths; the
new requirement concerns additional gid holders and ACL/mount semantics. The
acceptable evidence is a sysadmin-owned, independently established record whose
exact bytes MI hashes before the call, never a digest created as a substitute
for that investigation. Actual record: UNESTABLISHED.

The sole capture form requires --attest-admin-domain-v1=<lowercase64>, exactly
64 lowercase hexadecimal SHA256 characters. MI binds that digest AND the exact
argv in its separate receipt; no field is added to the v2 success schema.
The argument is an assertion referencing the record, not proof or record lookup.
Plain capture, missing/bare/malformed digest, reordered or extra arguments refuse
before account reads. Default and --check remain static. Review does not release
actual collection. If the owner cannot establish the domain, STOP.

## Nonrecursive bootstrap and explicit entries only

Only /etc/nsswitch.conf, /etc/passwd and /etc/group are read for account proof;
no pwd/grp/NSS enumeration, shadow, authentication or private config reads.
Each fixed path must be physical, with root-owned non-022 ancestors INCLUDING /
and a root-owned regular public-readable single-link leaf with no 07022 bits.
These reads never depend on a private group, even after a proof exists.
A bootstrap group/world writable / or /etc, symlink, unknown owner, unreadable,
oversize or raced file refuses. It cannot borrow the normal parent exception.

The bounded internally parsed ASCII snapshot requires passwd/group and optional
initgroups routing to exactly files; missing initgroups uses group. Duplicates,
actions, continuation, unsupported/partial/remote/compat/systemd sources refuse.
All passwd/group records are parsed (up to 1 MiB per file), rejecting malformed
records, duplicate uid/gid/name, unknown/duplicate explicit members. Caller
real/effective/saved uid agree and are nonroot; real/effective/saved gid agree with the sole
passwd primary gid. The unique matching group has the account's name, and no
other account has that primary gid or is explicitly in that group. No equality
of gid and uid is assumed. The caller group's public password field must be
EXACTLY x, ! or *; empty, hash, prefix or unknown forms refuse. These values do
not establish absence of gshadow/newgrp/sg grants. No password value is emitted
or used as a credential. Other passwd password fields are ignored. Exclusivity
is only over explicit passwd/group entries, conditional on ADMIN-DOMAIN-v1;
getpwall/getgrall/gr_mem/getgroups or names alone cannot establish the domain.

## ACLs, descriptors and observed races

For each qualifying 0020 parent, fstatfs on its held descriptor must identify a
Linux ext filesystem (0xef53), XFS or tmpfs, and getxattr on THAT descriptor for
system.posix_acl_access must fail with ENODATA. Any actual value (including empty
or granting named users), unsupported/error/unknown filesystem or ACL result
refuses. No external getfacl or private config is read. Filesystem magic is a
bounded implementation check, not independent evidence of ADMIN-DOMAIN-v1 or
all mount semantics. Nonwritable parents retain their stricter bit/owner checks.
The helper checks Linux with 64-bit pointer/long ABI, not an architecture-name
allowlist; unknown magic refuses.

Every normal reader retains all acquired ancestor FDs through its read/recheck,
compares dev/ino/uid/gid/mode/link/size/timestamps for named/opened identities,
then rechecks parent policy/ACL before closing every owned descriptor once.
Acquisition is recorded before a following operation can fail. First failure is
preserved through every close, including first-close failure and uncertain
close; no close retry. One public-account snapshot is established before any
normal captured input; identity plus complete bytes/identities are reread before
success. Detected changes refuse. No atomic global snapshot, race immunity,
historical identity or hostile-root guarantee is claimed.

MI and Root MUST pause writes to relevant ancestor directories for the once-only
capture, including /home/horde, c9-resume and de-ptr12 where applicable, and avoid
creating receipt files there during the read interval. Every existing nlink,
size, mtime and ctime comparison remains. Unrelated entry creation or owner
background writers can conservatively refuse. Quiescence is a prerequisite,
not proof of race immunity; any refusal means STOP without retry.

## Consumer reconciliation and limits

The success schema is EXACTLY v2: DATA_ONLY_NOT_ADMISSION, UNACCEPTED,
accepted=null, native_admission=null, dev2/tools/old_capture. No new proof field
is injected into old consumers. UID/gid checks are internal; receipt argv and
this sealed invariant identify the conditional policy. Original source_identity
and capture function ASTs and all three old pins remain unchanged. Source itself
keeps its existing owner/non-worldwrite/identity contract, separately from the
new reader's captured-file ancestor policy. This does not strengthen the sealed
Source path walk or claim it establishes private-group safety for Source itself.

LOCAL reader proof is a collection predicate. The frozen native reader checks
physical parents but lacks this owner/mode/private-group proof; recovery and
exec-prologue reject world-write but do not prove a private group. They still
must independently validate actual file/tool/Source bindings, maps, hashes,
identity and all admission evidence. A v3 capture cannot fill an admission pin,
accept a binding, release recovery/native work, or certify those consumers.
Their existing identity schemas omit gid; no transitive guarantee is claimed.

Public files/tools remain bounded 128 MiB, boot 128 bytes; account files 1 MiB,
path depth at most 128 parents, success output 32768 bytes, finite safe refusal.
Default/--check reads only packet code/manifest/ASTs, never host proof metadata.
Static self-check is not a safe bootstrap of the interpreter or this already
executing script: existing trusted MI code/interpreter provenance is required.
Frozen packets, actual receipts, Source, guides and existing artifacts unchanged.
