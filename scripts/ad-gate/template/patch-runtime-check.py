#!/usr/bin/env python3
"""Job-local change to the copied tests' check_ad_runtime (this image only).

Usage: patch-runtime-check.py <tests-root> <cscb-version>

The gate image's release record names the candidate binary's own version,
which may be a published X.Y.Z-rc.N, with no candidate_overlay. A shipped
tag's check_ad_runtime (tests/integration/lib/scenario.sh) tests that version
against a plain-only pattern, so every scenario that installs AD would refuse
an rc candidate. This moves that one ordinary-record version test to the
published pattern, as the current tests have it, and changes nothing else:
the overlay branch stays as shipped, since the gate record carries no overlay.

Known forms, matched by content (the version is diagnostic only):
- no check_ad_runtime at all (v0.18.0, v0.18.1): nothing to change;
- the inline test (v0.18.2 to v0.18.7): the test line gets a version_re
  defined just before it on the published pattern;
- the plain version_re (v0.19.0 to v0.19.5): its definition moves to the
  published pattern;
- the published version_re (current tests): already adapted.
Each edit must match exactly once inside the one check_ad_runtime; any other
form fails the build before the file is written.
"""
import pathlib
import re
import sys

# The one published AD version pattern: docker/ad-client-check.sh's VERSION_RE
# (tests/ad-gate.test.ts pins this copy equal to it).
PUBLISHED_RELEASE_RE = r'^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$'

IDENTITY_REST = ' && "${commit}" =~ ^[0-9a-f]{40}$ && "${digest}" =~ ^[0-9a-f]{64}$ ]] \\\n'
INLINE_TEST = '    [[ "${version}" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$' + IDENTITY_REST
VARIABLE_TEST = '    [[ "${version}" =~ ${version_re}' + IDENTITY_REST
PLAIN_DEFINITION = "    local version_re='^[0-9]+\\.[0-9]+\\.[0-9]+$'\n"
PUBLISHED_DEFINITION = f"    local version_re='{PUBLISHED_RELEASE_RE}'\n"
REFUSAL = '        || fail "${step}: runtime record has malformed identity fields"\n'
FUNCTION = re.compile(r"^check_ad_runtime\(\) \{\n.*?^\}\n", re.MULTILINE | re.DOTALL)


class PatchError(Exception):
    pass


def adapt(text):
    """Return (new text, form name) for scenario.sh text, or raise PatchError."""
    functions = FUNCTION.findall(text)
    if not functions:
        if "check_ad_runtime" in text:
            raise PatchError("check_ad_runtime is named but not defined in a known form")
        return text, "no check_ad_runtime"
    if len(functions) != 1:
        raise PatchError(f"expected one check_ad_runtime, found {len(functions)}")
    body = functions[0]
    if body.count('"${version}" =~') != 1 or body.count(REFUSAL) != 1:
        raise PatchError("check_ad_runtime's version test is not in a known form")
    counts = {name: body.count(s) for name, s in (("inline", INLINE_TEST), ("variable", VARIABLE_TEST),
                                                   ("plain", PLAIN_DEFINITION), ("published", PUBLISHED_DEFINITION))}
    if counts == {"inline": 1, "variable": 0, "plain": 0, "published": 0} and "version_re" not in body:
        new_body, form = body.replace(INLINE_TEST, PUBLISHED_DEFINITION + VARIABLE_TEST), "inline test"
    elif counts == {"inline": 0, "variable": 1, "plain": 1, "published": 0}:
        new_body, form = body.replace(PLAIN_DEFINITION, PUBLISHED_DEFINITION), "plain version_re"
    elif counts == {"inline": 0, "variable": 1, "plain": 0, "published": 1}:
        return text, "published version_re (already adapted)"
    else:
        raise PatchError("check_ad_runtime's version test is not in a known form")
    return text.replace(body, new_body, 1), form


def main():
    if len(sys.argv) != 3:
        sys.exit("Usage: patch-runtime-check.py <tests-root> <cscb-version>")
    version = sys.argv[2]
    path = pathlib.Path(sys.argv[1]) / "integration" / "lib" / "scenario.sh"
    try:
        text = path.read_text()
        new_text, form = adapt(text)
        if new_text != text:
            path.write_text(new_text)
    except (PatchError, OSError, UnicodeError) as error:
        sys.exit(f"ERROR: patch-runtime-check: CSCB {version}: {error}")
    print(f"patch-runtime-check: CSCB {version}: check_ad_runtime {form}; "
          "ordinary records take X.Y.Z or a published X.Y.Z-rc.N", flush=True)


if __name__ == "__main__":
    main()
