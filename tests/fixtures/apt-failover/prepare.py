"""Assemble a fresh classic-builder context from this worktree's real helper."""
import argparse
import hashlib
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("context", type=Path, help="absolute path to a new context directory")
    args = parser.parse_args()
    fixture = Path(__file__).resolve().parent
    helper = fixture.parents[2] / "docker/ubuntu-apt-install.sh"
    if not helper.is_file() or helper.is_symlink():
        parser.error(f"missing or linked canonical helper: {helper}")
    if not args.context.is_absolute():
        parser.error("context must be an absolute path")
    if args.context.exists():
        parser.error("context must be fresh (destination already exists)")
    sources = {name: fixture / name for name in ("Dockerfile", "mirror.py", "verify.py", "run-scenario.sh")}
    sources[helper.name] = helper
    # Read all inputs before creating the context; never generate a second loop.
    contents = {name: source.read_bytes() for name, source in sources.items()}
    args.context.mkdir(parents=True)
    for name, content in contents.items():
        target = args.context / name
        target.write_bytes(content)
        target.chmod(0o644)
    digest = hashlib.sha256(contents[helper.name]).hexdigest()
    print(f"CSCB-APT-FIXTURE helper_sha256={digest} context={args.context}", flush=True)


if __name__ == "__main__":
    main()
