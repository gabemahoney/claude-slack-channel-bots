#!/usr/bin/env python3
"""Job-local change to docker/ad-client-check.sh (the copy in this image only).

The CSCB CI image pairs one agent-director version for both the npm client and
the binary. This job pairs CSCB's own pinned client with a candidate binary,
which CSCB's runtime gate accepts (binary >= PHASE1_FLOOR_VERSION). So the
release record carries the candidate binary as version/commit, and the pinned
client as client_version; steps 2 and 5 check each against its own field.
Every other step is unchanged. Each edit must match exactly once.

Version policy: every version form check this job runs takes an exact X.Y.Z
or a published X.Y.Z-rc.N (PUBLISHED_RELEASE_RE below), the current check's
own VERSION_RE. A tag's check that tests a version against its plain-only
PLAIN_RELEASE_RE gets that one test moved to the published pattern; its other
uses of PLAIN_RELEASE_RE (such as the package's Phase 1 floor) stay plain.
CSCB v0.18.1's check, which reads no client_version, gets the client_version
read, its runtime version test moved to the published pattern and a client
version test added on that pattern.

ad-gate-0172: CSCB v0.18.2's check already reads client_version itself (and
adds a binary_sha256 check in step 5); its runtime and client version tests
move to the published pattern.

b.nkw: CSCB v0.19.0's check (b.r6d) tests both versions against VERSION_RE,
which is the plain-release pattern unless the release record sets
candidate_overlay (/ci --ad-candidate-dist), which widens it to any
prerelease or build suffix and skips the --package pin check. The job pins
CANDIDATE=false, so the pin check always runs, and sets VERSION_RE to the
published pattern; the current check already assigns it, and reads only a
boolean candidate_overlay.
"""
import sys

# The one published AD version pattern: docker/ad-client-check.sh's VERSION_RE
# and filter-setup.ts's AD_RELEASE_VERSION_SOURCE (tests/ad-gate.test.ts pins
# all three equal).
PUBLISHED_RELEASE_RE = r'^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$'

PLAIN_DEFINITION = "PLAIN_RELEASE_RE='^[0-9]+\\.[0-9]+\\.[0-9]+$'\n"
PUBLISHED_DEFINITION = f"PUBLISHED_RELEASE_RE='{PUBLISHED_RELEASE_RE}'\n"
PLAIN_ASSIGNMENT = 'VERSION_RE="${PLAIN_RELEASE_RE}"\n'
PUBLISHED_ASSIGNMENT = f"VERSION_RE='{PUBLISHED_RELEASE_RE}'\n"
RUNTIME_PLAIN_TEST = '[[ "${AD_VERSION}" =~ ${PLAIN_RELEASE_RE} ]]'
CLIENT_PLAIN_TEST = '[[ "${AD_CLIENT_VERSION}" =~ ${PLAIN_RELEASE_RE} ]]'
RUNTIME_PUBLISHED_TEST = '[[ "${AD_VERSION}" =~ ${PUBLISHED_RELEASE_RE} ]]'
CLIENT_PUBLISHED_TEST = '[[ "${AD_CLIENT_VERSION}" =~ ${PUBLISHED_RELEASE_RE} ]]'

path = sys.argv[1]
text = open(path).read()


def apply(edits):
    """Each edit's old text must occur exactly once; the file is left as it was otherwise."""
    result = text
    for old, new in edits:
        n = result.count(old)
        if n != 1:
            sys.exit(f"ERROR: patch-client-check: expected 1 match of {old.strip()!r}, found {n}")
        result = result.replace(old, new)
    return result


published_definition = (PLAIN_DEFINITION, PLAIN_DEFINITION + PUBLISHED_DEFINITION)
LEGACY_RUNTIME_FAIL = ' \\\n    || fail \'2 (version)\' "the release record\'s version ${AD_VERSION} is not a plain major.minor.patch release"\n'
CLIENT_PUBLISHED_CHECK = (CLIENT_PUBLISHED_TEST + ' \\\n    || fail \'2 (version)\' "the release record\'s client_version'
                          ' ${AD_CLIENT_VERSION} is not an exact major.minor.patch or major.minor.patch-rc.N release"\n')
legacy_edits = [
    ('AD_TGZ_SHA256=$(record_field client_tarball_sha256)\n',
     'AD_TGZ_SHA256=$(record_field client_tarball_sha256)\nAD_CLIENT_VERSION=$(record_field client_version)\n'),
    (RUNTIME_PLAIN_TEST + LEGACY_RUNTIME_FAIL, RUNTIME_PUBLISHED_TEST + LEGACY_RUNTIME_FAIL + CLIENT_PUBLISHED_CHECK),
    ('[ "${CLIENT_VERSION}" = "${AD_VERSION}" ]',
     '[ "${CLIENT_VERSION}" = "${AD_CLIENT_VERSION}" ]'),
    published_definition,
]
native = [
    'AD_CLIENT_VERSION=$(record_field client_version)\n',
    RUNTIME_PLAIN_TEST,
    CLIENT_PLAIN_TEST,
    '[ "${CLIENT_VERSION}" = "${AD_CLIENT_VERSION}" ]',
]
native_edits = [
    (RUNTIME_PLAIN_TEST, RUNTIME_PUBLISHED_TEST),
    (CLIENT_PLAIN_TEST, CLIENT_PUBLISHED_TEST),
    published_definition,
]
overlay_native = [
    'AD_CLIENT_VERSION=$(record_field client_version)\n',
    '[[ "${AD_VERSION}" =~ ${VERSION_RE} ]]',
    '[[ "${AD_CLIENT_VERSION}" =~ ${VERSION_RE} ]]',
    '[ "${CLIENT_VERSION}" = "${AD_CLIENT_VERSION}" ]',
]
# The overlay read: v0.19.x's `// false` form, or the current boolean-only form.
OVERLAY_READS = ("CANDIDATE=$(jq -r '.candidate_overlay // false' \"${RELEASE_RECORD}\")\n",
                 "CANDIDATE=$(jq '.candidate_overlay == true' \"${RELEASE_RECORD}\")\n")
if text.count('candidate_overlay') > 0:
    if not (all(text.count(s) == 1 for s in overlay_native)
            and text.count(PLAIN_ASSIGNMENT) + text.count(PUBLISHED_ASSIGNMENT) == 1
            and text.count('[ "${CLIENT_VERSION}" = "${AD_VERSION}" ]') == 0
            and sum(text.count(read) for read in OVERLAY_READS) == 1 and text.count('candidate_overlay') == 1
            and text.count('VERSION_RE=') == 2):
        sys.exit("ERROR: patch-client-check: ad-client-check.sh reads candidate_overlay, but not in v0.19.0's form")
    edits = [(next(read for read in OVERLAY_READS if read in text), 'CANDIDATE=false\n')]
    if text.count(PLAIN_ASSIGNMENT) == 1:
        edits.append((PLAIN_ASSIGNMENT, PUBLISHED_ASSIGNMENT))
    open(path, 'w').write(apply(edits))
    print("patch-client-check: ad-client-check.sh pairs the record's client_version with the client; candidate overlay off, published version checks")
    sys.exit(0)
if all(text.count(s) == 1 for s in native) and text.count('[ "${CLIENT_VERSION}" = "${AD_VERSION}" ]') == 0:
    open(path, 'w').write(apply(native_edits))
    print("patch-client-check: ad-client-check.sh already pairs the record's client_version with the client; published version checks")
    sys.exit(0)
open(path, 'w').write(apply(legacy_edits))
print("patch-client-check: ad-client-check.sh pairs the pinned client with the candidate binary; published version checks")
