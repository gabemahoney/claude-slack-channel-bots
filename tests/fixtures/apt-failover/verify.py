"""Assert real-helper evidence for control, rotation and per-file fall-through."""
import argparse
from pathlib import Path

REAL = "http://archive.ubuntu.com/ubuntu"
BAD = "http://127.0.0.1:18080/404"
STALLED = "http://127.0.0.1:18080/stalled"


def records(path):
    return [dict(field.split("=", 1) for field in line.split()[1:] if "=" in field)
            for line in path.read_text().splitlines() if line.startswith("CSCB-APT ")]


def require(value, message):
    if not value:
        raise SystemExit(message)


def verify(rows, scenario, elapsed, update, install, local, mirror_log):
    orders = {"control": [[REAL]],
              "rotation": [[BAD, STALLED, REAL], [STALLED, REAL, BAD], [REAL, BAD, STALLED]],
              "per-file": [[BAD, REAL]]}[scenario]
    starts = [(i, row) for i, row in enumerate(rows) if "order" in row]
    require(len(starts) == len(orders), "unexpected number of attempt starts")
    for attempt, ((_, row), order) in enumerate(zip(starts, orders), 1):
        require(row.get("attempt") == str(attempt) and row.get("phase") == "update"
                and row.get("mirror") == order[0] and row["order"] == ",".join(order),
                f"incorrect priority rotation for attempt {attempt}")
    failures = [(i, row) for i, row in enumerate(rows) if row.get("result") == "failed"]
    if scenario == "rotation":
        require(len(failures) == 2, "rotation needs exactly two timeout failures")
        for attempt, (_, row) in enumerate(failures, 1):
            require(row.get("attempt") == str(attempt) and row.get("phase") == "update"
                    and row.get("exit") == "124", f"attempt {attempt} did not time out with exit 124")
        require(starts[0][0] < failures[0][0] < starts[1][0] < failures[1][0] < starts[2][0],
                "timeout and rotation records were out of order")
    else:
        require(not failures, f"{scenario} must succeed without a failed phase or timeout")
    winner = str(len(orders))
    success = [(i, row) for i, row in enumerate(rows) if row.get("result") == "success"]
    require(len(success) == 1 and success[0][1].get("attempt") == winner
            and success[0][1].get("mirror") == orders[-1][0],
            "missing or unexpected winning attempt/priority-1 mirror")
    # With mirror+file, the per-file winner is still labelled mirror=BAD:
    # it names the attempt's priority-1 mirror, not the actual download host.
    # Failed updates must never reach local recovery or either install step.
    # The install phase is the network download; install-local applies the debs.
    install_phases = [(i, row) for i, row in enumerate(rows)
                      if row.get("phase") in {"configure", "install", "install-local"}
                      and row.get("result") is None]
    require([row.get("phase") for _, row in install_phases]
            == ["configure", "install", "install-local"],
            "expected exactly one configure/download/local-install sequence")
    require(all(row.get("attempt") == winner and row.get("mirror") == orders[-1][0]
                for _, row in install_phases)
            and starts[-1][0] < install_phases[0][0]
            and install_phases[-1][0] < success[0][0],
            "winning attempt did not reach configure/download/local-install in order")
    require(all(row.get("attempt", winner) in {str(i) for i in range(1, len(orders) + 1)}
                for row in rows), "unexpected extra attempt")
    require(not any(row.get("result") in {"invalid", "exhausted", "stalled"} for row in rows),
            "cap-driven probe reported invalid/exhausted/stalled")
    # Rotation burns two full update bounds before a real mirror leads.
    lower = 2 * update - 1 if scenario == "rotation" else 0
    upper = len(orders) * (update + 5) + 2 * (local + 5) + install + 5 + 15
    require(lower <= elapsed <= upper, f"elapsed={elapsed}s outside [{lower},{upper}]s")
    if scenario != "control":
        require(any(line.startswith("MIRROR response prefix=404 status=404 ")
                    for line in mirror_log), "local 404 endpoint did not return a 404")
        stalled = any(line.startswith("MIRROR request prefix=stalled ") for line in mirror_log)
        require(stalled == (scenario == "rotation"), "unexpected/missing stalled endpoint request")
    return lower, upper


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=("control", "rotation", "per-file"))
    parser.add_argument("elapsed", type=int)
    parser.add_argument("update", type=int)
    parser.add_argument("install", type=int)
    parser.add_argument("local", type=int, help="cap for each of configure and install-local")
    parser.add_argument("--logs", type=Path, required=True)
    args = parser.parse_args()
    mirror_log = [] if args.scenario == "control" else (args.logs / "mirror.log").read_text().splitlines()
    lower, upper = verify(records(args.logs / "helper.log"), args.scenario, args.elapsed,
                          args.update, args.install, args.local, mirror_log)
    print(f"CSCB-APT-FIXTURE PASS scenario={args.scenario} elapsed={args.elapsed}s "
          f"window={lower}..{upper}s", flush=True)


if __name__ == "__main__":
    main()
