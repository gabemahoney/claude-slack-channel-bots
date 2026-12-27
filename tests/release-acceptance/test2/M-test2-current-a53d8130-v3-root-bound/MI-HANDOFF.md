# MI test2 current observation

This packet is the versioned, root-bound successor of `M-test2-current-a53d8130-v2`, its origin. Its argv files name no machine path: `mi-check.argv.json` and `mi-observe.argv.json` are templates whose `{PACKET_ROOT}` member `render-argv.py` renders for this packet's own physical folder. `manifest.json` and `SHA256SUMS` pin the unrendered templates.

Use this packet to collect finite current test2 data after Root's checks and fresh full review. It neither admits native work nor releases any R51 phase. Run only from MI's existing dev2 session, once per phase, and retain the sanitized stdout and exit status in a new durable receipt outside this immutable packet.

1. Run the local packet check. It validates nine member hashes, the SHA256SUMS rows, Python syntax and JSON syntax, without importing Source or contacting a host. `<PACKET_ROOT>` below is this packet's physical folder:

```sh
python3 -I -B <PACKET_ROOT>/mi-qualify.py check
```

The no-argument command is the same static check. `mi-check.argv.json` is its argv template; `python3 -I -B <PACKET_ROOT>/render-argv.py mi-check.argv.json` prints the exact rendered argv and its sha256. Independently pin `manifest.json` and `SHA256SUMS` from Root's accepted review receipt before executing this packet; an on-disk manifest alone is not an authenticity proof.

2. After review and existing route/trust authorization, run the independent host observation once:

```sh
python3 -I -B <PACKET_ROOT>/mi-qualify.py observe --mi-observe-once gmahoney-test2
```

`mi-observe.argv.json` is its argv template; `render-argv.py mi-observe.argv.json` prints the exact rendered argv. The script makes one SSH call, to alias gmahoney-test2 with explicit hostname gmahoney-test2.ov-agent-farm.svc.cluster.local, user horde and port 22 through ad-test-bastion. Both hops require BatchMode, strict host checking, no host-key update or agent forwarding, one connection attempt and ten-second connection timeout; connection multiplexing is disabled for this invocation. Existing config/auth/trust remain unchanged. No fallback, acceptance prompt, keyscan, staging, Source loading or retry is supported.

The remote Python body arrives only on stdin. It observes expected hostname, kernel boot UUID and account/UID/GID/groups; uses pinned directory descriptors and no-follow stat/open to examine only the four literal R51 target paths and their ancestors; records safe UID/GID/mode/device/inode metadata without listing directories; and reports advisory CPU/affinity/memory/disk/OS/architecture. A present Source target, including mode2775, is a collision with factual metadata, never permission to reuse or chmod it. Missing leaves and missing ancestors are bounded pre-prep facts: each retains existing ancestor metadata, first missing component and absent suffix, and collection continues. No mode, owner or identity is assigned to the missing suffix. Links, unsafe collisions, races and permission uncertainty still refuse. Disk data comes only from the deepest existing physical ancestor, with its metadata and an explicit EXISTING_ANCHOR_ADVISORY_NOT_FUTURE_SOURCE_FILESYSTEM label. This is no claim about a future Source mount. A future incoming leaf is not required or inspected.

Each producer's shape is validated before its data is retained or collection continues. Unknown or invalid resources emit `resources_unknown`, retain validated host and path observations, and stop before either utility, because resource uncertainty prevents completing this phase safely.

Two finite public utilities observe PID/PPID/comm candidates and visible lock PID/type/mode/basename. The process parser accepts bounded numeric PID/PPID and a remaining printable ASCII comm of at most 64 characters; it emits only exact allowlisted names. Other safe names, including names with spaces, parentheses or slashes, and unknown lock paths are withheld with counts. Malformed numeric fields, control bytes or banners refuse the inventory. No argv, environment, auth/login/config file, cache, directory population or lock contents are read. No lock is taken. Empty output proves neither stopped ownership nor a free lease. These are snapshots with visibility and race limits, not cross-host hardware proof.

Docker is a **separately held phase**. Neither the default check nor host observation invokes any Docker client. SSH to test2 does not prove Docker locality: inherited DOCKER_HOST, context or configuration could reach test3. MI/sysadmin must supply supported independent evidence establishing the actual client's endpoint locality before any Docker observation is designed/released. This packet does not read those settings, override an endpoint/socket/context, or query Docker to establish locality. CI/login all-state inventories and cscb-ci-base:v23 tag/ID listing remain unobserved. Presence/version/listing would remain advisory; no safe-wrapper location/closure or correct-release image proof is established. No raw inspect or retained inspect read is allowed.

Scheduler-current drain is also unobserved. MI must supply a supported local read-only current capture with its locality/no-host-contact contract established before release. No scheduler command runs here, and no private store/status/inspect fallback is proposed.

Observation limits are65 seconds/49,152 stdout/4,096 stderr bytes for SSH, and6 seconds/131,072 stdout/1,024 stderr bytes per utility, at most 4,096 input rows and 64 selected rows per utility. These bound read-only collection, not workload clocks. The capture can terminate only its own observer child. Unknown diagnostics are withheld; only exact recognized SSH refusal lines get safe reason codes. Refusal, timeout, oversize, parse/banner or unsafe stderr keeps validated partial data, exits 78 and means STOP/retain/no retry. Input errors exit 64; successful static or complete host-data checks exit 0. Every outcome is DATA_ONLY_NOT_ADMISSION with native_admission null; OBSERVED_DATA_ONLY means only that this limited host phase completed, while Docker remains held.

MI stays foreground responsible. An eventual admitted native background Bash task needs the existing output Monitor; relay every phase, immediate error and at least every 30 minutes. Sysadmin coverage and the current drain grant both end Dec 26 20:00 UTC; soak target is 22:00 UTC. Root checks and independent review must leave time for MI receipts before 19:00 UTC. No reboot; durable LAST-M report/STOP precedes R. No phase besides this read-only observation is released by these commands.

Keep the accepted R51 packet/seal/envelope and literal Source policy immutable. Origin, staged target and returned identities remain separately observed; matching bytes never rewrites original IDs. All actual Source/transfer/native/N3/runtime pins remain null. Existing resource caps, manual retirement, no auto-remove, grace/backstop and every full M/R/model/live/integration/review/acceptance gate remain unchanged. RECOVERY.md points to the new minimal recovery kit and its precise original early-owner producer gap. The kit implements independent custody, status and stop pieces, with the Root-approved external bridge and actual-admission guards; no available ID or recovery coverage is invented. Recovery for f6/BOTH-GS is not covered by these templates and remains separately unadmitted.
