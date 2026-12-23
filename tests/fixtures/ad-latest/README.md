Canned public bytes verified on 2026-12-23 for the published 0.22.0-rc.6
pin, never executed or installed by these tests. `install.sh.gz` is the unchanged
gzip-compressed installer source, also verified at commit
fa63abacab4a0d7b3c09e594be8af35154b22d0a (tag `v0.22.0-rc.6`) at
`gabemahoney/agent-director/skills/install-agent-director/install.sh`.
`agent-director.tgz.bin` is npm's agent-director 0.22.0-rc.6 tarball (the suffix
keeps the immutable fixture out of the release-tarball ignore rule). Its SHA-256 is
`cabb6c759d997bfbfec5a6a6a3f137a64371aa28e33869a0a49bdab8d8ebc04d`.
The SHA-256 and SHA-512 identities are pinned in
`test-helpers/agent-director-versions.ts`.

The runtime, admin and client hashes match release `SHA256SUMS`; the installer
is not listed there and matches source at the peeled tag commit. The client
also matches npm `dist.integrity` and `dist.shasum`. The installer SHA-256
remains `1c07ff25ffaaf78c5196cc7e79dfe8543ed382e51d4b1d4d5db915f19bcf2423`.
Metadata is reduced to the contract fields in `test-helpers/ad-latest.ts`.
