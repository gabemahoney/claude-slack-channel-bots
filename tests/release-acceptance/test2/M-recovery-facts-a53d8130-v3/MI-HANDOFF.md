# NEW v3 conditional collector — not released for capture

Root repair review plus a fresh independent Droid review must finish first.
Actual capture remains HELD because the pre-call capture-host sysadmin
ADMIN-DOMAIN-v1 record is absent/UNESTABLISHED. Code review cannot establish it.
MI alone may authorize a new once-only capture after that record exists and is
independently established, as INVARIANT.md requires. Do not manufacture
that fact from files-only NSS or a fake pass. No v1/v2 retry is authorized.

Packet directory:
/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-recovery-facts-a53d8130-v3

Exact static/fake commands (do not invoke old controls):
```sh
python3 -I -S -B /home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-recovery-facts-a53d8130-v3/capture-facts.py --check
python3 -I -S -B /home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-recovery-facts-a53d8130-v3/check-capture-facts.py
```

Conditional NEW MI command, PROPOSED ONLY, not run or released by this writer:
```sh
python3 -I -S -B /home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-recovery-facts-a53d8130-v3/capture-facts.py --capture --attest-admin-domain-v1=<LOWERCASE_64_SHA256_OF_PRECALL_SYSADMIN_RECORD>
```
This is CONDITIONAL ARGV notation, not a currently executable shell command.
The angle-bracket digest placeholder must be replaced in the reviewed argv
array, not pasted into a shell. MI records the independent record reference,
exact-byte digest, full argv and reviewed packet pins separately; the output
schema stays exactly v2. Missing/bare/malformed digest, plain --capture and extra
arguments refuse before account reads. Unsupported NSS/filesystem/ACL or strict bootstrap
can still refuse even when MI establishes the administrative domain. No
permission/config/trust change or alternate executable path is authorized.

QUIESCENCE REQUIRED: MI and Root pause writes to relevant ancestor directories
through the entire once-only capture. This includes /home/horde, c9-resume and
de-ptr12 where traversed. Arrange receipt destinations and open stream handles
before the interval; do not create files in those ancestors mid-read. Parent
nlink/size/mtime/ctime checks are unchanged. Background/unrelated writers can
still cause conservative refusal: STOP, never retry or weaken a check.

Success requires exit 0, one complete JSON frame explicitly flushed to stdout,
empty stderr. It remains DATA_ONLY_NOT_ADMISSION / UNACCEPTED / null acceptance.
Preserve BOTH streams and exact exit. Any refusal/nonzero/partial/unframed output,
transport uncertainty or missing owner fact means STOP; never retry, observe,
launch native/recovery or patch a pin. stdout may be partial after a write
attempt; neither stream can be rolled back. Short writes/flush failures refuse
without retry; terminal os._exit prevents shutdown reflush. A parseable frame
alone is not credit. Refusal contains fixed stage/role/predicate only, never raw
path/config/account lists/environment/private exception data or traceback.

SHA256SUMS pins packet members plus manifest; r56-cw-fix/packet-pins.json separately
pins SHA256SUMS. Review all members, not only this handoff. No extra proof fields
are emitted: see INVARIANT.md for exact local/consumer reconciliation, scope and
unestablished domain fact. Original sealed function ASTs remain unchanged.

Q1 is separately proposed-only and UNESTABLISHED; no Docker/client/daemon/SSH
call is released by this packet. All M/R/f6 BOTH GS/all15/heavy/model/integration/
review/acceptance gates remain; M Unit10 and Bootstrap unchanged. Approved test2
drain AND sysadmin end Dec26 22UTC/14PT; no extension without asking. Soak must
finish Dec27 00UTC/16PT or MI tells pgm. Tready remains unestablished. No reboot;
LAST-M STOP. Root owns acceptance/release/records and launches fresh Droid only
after this writer stops.
