#!/usr/bin/env python3
"""Apply reviewed test-fixture fixes to the gate image's copied tests only.

Usage: patch-gate-fixtures.py <tests-root> <cscb-version> <by9b-diff> <bqzj-diff>

The checked-in diffs come from these CSCB commits, restricted to these paths:
  b.y9b: bd4d9395030e09a8a4a96728745a6c91673a2f0e
    tests/integration/fixtures/stub-claude.sh
  b.qzj: 59def465fe750656c67bdcc839d596ff9e9b22a7
    tests/integration/fixtures/displayed-states.ts
    tests/integration/test-14-fmk-kill-fails.sh
Each is `git diff <commit>^ <commit> -- <paths>`, not the whole fixed file.

Content selects each patch; the version is diagnostic only. Preflight both
whole diffs before writing, refuse unknown/partial states, and verify the
pause handlers even when both fixes were already present. This is a check of
known fixture source, never agent screen text or a general shell interpreter.
"""
import pathlib
import re
import subprocess
import sys


class PatchError(Exception):
    pass


def git_apply(parent, patch, *flags):
    try:
        return subprocess.run(
            ["git", "-C", str(parent), "apply", "-p1", *flags, str(patch)],
            capture_output=True,
            check=False,
        ).returncode
    except OSError as error:
        raise PatchError(f"{patch.name}: could not run git apply (errno {error.errno})") from error


def check_pause(stub):
    try:
        source = stub.read_text()
    except (OSError, UnicodeError) as error:
        raise PatchError("b.y9b pause postcheck: cannot read stub-claude.sh") from error
    # Compare anchored, reviewed source blocks. Commented-out spellings must
    # not satisfy the check; a changed implementation requires another review.
    source = "\n".join(line for line in source.splitlines() if not line.lstrip().startswith("#"))
    tty = "\n".join([
        "if [[ -t 0 ]]; then",
        "    stty -icanon -echo -isig -icrnl -inlcr -igncr min 1 time 0",
        "    exec < <(exec cat)",
        "    KEY_READER_PID=$!",
        "fi",
    ])
    clear = r'''        $'\025'|$'\003')
            composer=""
            (( REPORTED )) && draw_composer
            ;;'''
    submit = r'''        *)
            composer+="$1"
            if [[ "${composer}" == *$'\e[13u' ]]; then
                local submitted="${composer%$'\e[13u'}"
                composer=""
                handle_line "${submitted}"
            fi'''
    handlers = re.findall(r"^handle_key\(\) \{\n.*?^\}", source, re.MULTILINE | re.DOTALL)
    checks = [("ISIG-off terminal reader", source, tty)]
    if len(handlers) != 1:
        raise PatchError("b.y9b pause postcheck: expected one handle_key function")
    checks.extend([("C-u/C-c composer clear", handlers[0], clear),
                   ("CSI-u Enter submission", handlers[0], submit)])
    for name, body, block in checks:
        if len(re.findall("^" + re.escape(block) + "$", body, re.MULTILINE)) != 1:
            raise PatchError(f"b.y9b pause postcheck: missing or ambiguous {name}")


def patch_fixtures(root, version, patches):
    if root.name != "tests" or not root.is_dir():
        raise PatchError("preflight: tests-root must name the copied tests directory")
    planned = []
    for name, patch in patches:
        if not patch.is_file():
            raise PatchError(f"{name} preflight: missing diff {patch}")
        forward = git_apply(root.parent, patch, "--check")
        reverse = git_apply(root.parent, patch, "--check", "--reverse")
        if forward != 0 and reverse != 0:
            raise PatchError(f"{name} preflight: unsupported or partially patched fixtures "
                             f"(forward={forward}, reverse={reverse})")
        if forward == 0 and reverse == 0:
            raise PatchError(f"{name} preflight: ambiguous patch applicability")
        planned.append((name, patch, forward == 0))

    for name, patch, needed in planned:
        if needed and git_apply(root.parent, patch) != 0:
            raise PatchError(f"{name} apply: git apply failed")
        if git_apply(root.parent, patch, "--check", "--reverse") != 0:
            raise PatchError(f"{name} verification: reverse check failed")
        print(f"patch-gate-fixtures: CSCB {version}: {name}: "
              f"{'applied' if needed else 'already present'}", flush=True)
    check_pause(root / "integration" / "fixtures" / "stub-claude.sh")
    print(f"patch-gate-fixtures: CSCB {version}: pause postcheck passed "
          "(ISIG off, C-u/C-c clear, CR/CSI-u Enter submit)")


def main():
    if len(sys.argv) != 5:
        sys.exit("Usage: patch-gate-fixtures.py <tests-root> <cscb-version> <by9b-diff> <bqzj-diff>")
    version = sys.argv[2]
    try:
        patch_fixtures(pathlib.Path(sys.argv[1]).resolve(), version, [
            ("b.y9b", pathlib.Path(sys.argv[3]).resolve()),
            ("b.qzj", pathlib.Path(sys.argv[4]).resolve()),
        ])
    except (PatchError, OSError) as error:
        sys.exit(f"ERROR: patch-gate-fixtures: CSCB {version}: {error}")


if __name__ == "__main__":
    main()
