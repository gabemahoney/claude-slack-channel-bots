"""Loopback-only deterministic 404 and silent apt endpoints; no upstream proxy."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading


class Mirror(BaseHTTPRequestHandler):
    def do_GET(self):
        prefix = self.path.split("/", 2)[1]
        print(f"MIRROR request prefix={prefix} path={self.path}", flush=True)
        if prefix == "stalled":
            threading.Event().wait()  # Accept the request and never send any bytes.
        else:
            self.send_error(404)
            print(f"MIRROR response prefix={prefix} status=404 path={self.path}", flush=True)

    def log_message(self, *_args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ready", required=True, type=Path)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", 18080), Mirror) as server:
        # HTTPServer binds and listens before this file is published.
        args.ready.write_text("ready\n")
        server.serve_forever()


if __name__ == "__main__":
    main()
