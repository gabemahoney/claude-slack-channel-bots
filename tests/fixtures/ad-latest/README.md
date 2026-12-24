Canned public bytes downloaded and verified on 2026-12-21 for the published 0.22.0-rc.3
pin (t3.urd.g8.vn.i6), never executed or installed by these tests. `install.sh.gz` is
gzip-compressed source from commit e420dd8ecb0ec605f7347c6febb22245048a4345 (tag
`v0.22.0-rc.3`) at `gabemahoney/agent-director/skills/install-agent-director/install.sh`.
`agent-director.tgz.bin` is npm's agent-director 0.22.0-rc.3 tarball (the suffix
keeps the immutable fixture out of the release-tarball ignore rule). Their SHA-256 and
SHA-512 identities are pinned in `test-helpers/agent-director-versions.ts`.

The runtime, admin and client hashes match release `SHA256SUMS`; the installer
is not listed there and matches source at the peeled tag commit. The client
also matches npm `dist.integrity` and `dist.shasum`. The installer SHA-256
remains `1c07ff25ffaaf78c5196cc7e79dfe8543ed382e51d4b1d4d5db915f19bcf2423`.
Metadata is reduced to the contract fields in `test-helpers/ad-latest.ts`.

The separately retained `rc6/agent-director.tgz.bin` is the published 0.22.0-rc.6 client from pinned main bd69c7cc, with SHA-256 `cabb6c759d997bfbfec5a6a6a3f137a64371aa28e33869a0a49bdab8d8ebc04d`. Its immutable identity is `AD_LATEST_RC6_RELEASE`. The installer bytes are unchanged at release commit `fa63abacab4a0d7b3c09e594be8af35154b22d0a` and share the root fixture. Both byte controls remain independent of future CI pin moves.
