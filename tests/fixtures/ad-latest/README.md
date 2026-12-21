Canned public bytes downloaded and verified on 2026-12-21 for the published 0.22.0-rc.2
pin (t3.urd.a3.1c.dm), never executed or installed by these tests. `install.sh.gz` is
gzip-compressed source from commit 3a81c780b1fa0324d9acc52b660b9dffa5167496 (tag
`v0.22.0-rc.2`) at `gabemahoney/agent-director/skills/install-agent-director/install.sh`.
`agent-director.tgz.bin` is npm's agent-director 0.22.0-rc.2 tarball (the suffix
keeps the immutable fixture out of the release-tarball ignore rule). Their SHA-256 and
SHA-512 identities are pinned in `test-helpers/agent-director-versions.ts`.
The runtime, admin and client hashes match release `SHA256SUMS`; the installer
is not listed there and matches source at the peeled tag commit. The client
also matches npm `dist.integrity` and `dist.shasum`.
Metadata is reduced to the contract fields in `test-helpers/ad-latest.ts`.
