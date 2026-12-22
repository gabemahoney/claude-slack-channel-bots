# Verbatim agent-director 0.22.0-rc.3 installer argument parsing/validation only.
# Source: skills/install-agent-director/install.sh; no installation actions.
BINARY_SRC=""
ADMIN_SRC=""
FROM_RELEASE=0
FROM_RELEASE_TAG=""
SHA256_EXPECTED=""
ADMIN_SHA256_EXPECTED=""
SYMLINK_DIR=""
SYMLINK_DEFAULT=""
NO_SYMLINK=0
REGISTER_MCP=0
NO_HOOKS=0
KEEP_PRIOR=0
SCHEDULE=0
JOURNAL_MAINTENANCE=0
JOURNAL_ROOTS_COMPLETE=0
JOURNAL_ROOTS=()
JOURNAL_BACKUP=""
JOURNAL_FLAGS_GIVEN=0
CHECK_HOLDERS=0

# GitHub repo slug used by --from-release. Matches go.mod's module path
# and the /release skill's asset naming.
readonly RELEASE_REPO_SLUG="gabemahoney/agent-director"

# Pick a sensible default symlink dir: ~/.local/bin if on PATH.
if [[ ":${PATH}:" == *":${HOME}/.local/bin:"* ]]; then
    SYMLINK_DEFAULT="${HOME}/.local/bin"
fi

# The arguments as given, for the schedule warning's re-run advice (b.wur).
ORIG_ARGS=("$@")
ORIG_PWD="$PWD"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --binary)
            BINARY_SRC="$2"; shift 2 ;;
        --admin-binary)
            ADMIN_SRC="$2"; shift 2 ;;
        --from-release)
            FROM_RELEASE=1
            # Optional tag argument: accept only if the next arg
            # doesn't look like another flag.
            if [[ $# -ge 2 && -n "${2:-}" && "${2:-}" != -* ]]; then
                FROM_RELEASE_TAG="$2"; shift 2
            else
                shift
            fi
            ;;
        --sha256)
            SHA256_EXPECTED="$2"; shift 2 ;;
        --admin-sha256)
            ADMIN_SHA256_EXPECTED="$2"; shift 2 ;;
        --symlink-dir)
            SYMLINK_DIR="$2"; shift 2 ;;
        --no-symlink)
            NO_SYMLINK=1; shift ;;
        --register-mcp)
            REGISTER_MCP=1; shift ;;
        --no-hooks)
            NO_HOOKS=1; shift ;;
        --keep-prior)
            KEEP_PRIOR=1; shift ;;
        --journal-maintenance-window)
            JOURNAL_FLAGS_GIVEN=1; JOURNAL_MAINTENANCE=1; shift ;;
        --journal-roots-complete)
            JOURNAL_FLAGS_GIVEN=1; JOURNAL_ROOTS_COMPLETE=1; shift ;;
        --journal-legacy-root)
            JOURNAL_FLAGS_GIVEN=1; JOURNAL_ROOTS+=("$2"); shift 2 ;;
        --journal-backup)
            JOURNAL_FLAGS_GIVEN=1; JOURNAL_BACKUP="$2"; shift 2 ;;
        --check-holders)
            CHECK_HOLDERS=1; shift ;;
        --schedule)
            SCHEDULE=1; shift ;;
        -h|--help)
            # Help must also work before any external command is available.
            { IFS= read -r help_line || true
              while IFS= read -r help_line; do
                  [[ -n "$help_line" ]] || break
                  help_line="${help_line#\#}"
                  printf '%s\n' "${help_line# }"
              done
            } <"$0"
            exit 0 ;;
        *)
            echo "install.sh: unknown flag: $1" >&2
            exit 2 ;;
    esac
done

[[ -z "$SYMLINK_DIR" && "$NO_SYMLINK" -eq 0 ]] && SYMLINK_DIR="$SYMLINK_DEFAULT"

if [[ "$FROM_RELEASE" -eq 1 && -n "$BINARY_SRC" ]]; then
    echo "install.sh: --from-release and --binary are mutually exclusive" >&2
    exit 2
fi
if [[ -n "$SHA256_EXPECTED" && "$FROM_RELEASE" -eq 0 ]]; then
    echo "install.sh: --sha256 only applies with --from-release" >&2
    exit 2
fi
if [[ -n "$SHA256_EXPECTED" && ! "$SHA256_EXPECTED" =~ ^[0-9a-f]{40,}$ ]]; then
    echo "install.sh: --sha256 must be 64 lowercase hex characters" >&2
    exit 2
fi
if [[ "$FROM_RELEASE" -eq 1 && -n "$ADMIN_SRC" ]]; then
    echo "install.sh: --from-release and --admin-binary are mutually exclusive" >&2
    exit 2
fi
if [[ -n "$ADMIN_SHA256_EXPECTED" && "$FROM_RELEASE" -eq 0 ]]; then
    echo "install.sh: --admin-sha256 only applies with --from-release" >&2
    exit 2
fi
if [[ -n "$ADMIN_SHA256_EXPECTED" && ! "$ADMIN_SHA256_EXPECTED" =~ ^[0-9a-f]{40,}$ ]]; then
    echo "install.sh: --admin-sha256 must be 64 lowercase hex characters" >&2
    exit 2
fi
# --sha256 and --admin-sha256 go together (b.vqr): asking to verify one
# asset must not install the other unverified.
if [[ -n "$SHA256_EXPECTED" && -z "$ADMIN_SHA256_EXPECTED" ]]; then
    echo "install.sh: --sha256 without --admin-sha256 would install agent-director-admin unverified; refusing to install." >&2
    echo "  Pass --admin-sha256 <hex> too (the sha256 of the agent-director-admin release asset), or neither flag to skip verification." >&2
    exit 2
fi
if [[ -n "$ADMIN_SHA256_EXPECTED" && -z "$SHA256_EXPECTED" ]]; then
    echo "install.sh: --admin-sha256 without --sha256 would install agent-director unverified; refusing to install." >&2
    echo "  Pass --sha256 <hex> too (the sha256 of the agent-director release asset), or neither flag to skip verification." >&2
    exit 2
fi
