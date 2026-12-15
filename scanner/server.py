#!/usr/bin/env python3
"""Stdlib-only dev server: landing page + /api/demo-scan JSON.
Run: python3 scanner/server.py  ->  http://localhost:8765
"""
import json
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).parent))
from sev_radar import format_telegram, load_csv, scan  # noqa: E402


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT / "site"), **kw)

    def do_GET(self):
        if self.path == "/api/demo-scan":
            sig = scan("GER40-DEMO",
                       load_csv(ROOT / "data/sample_htf_d1.csv"),
                       load_csv(ROOT / "data/sample_mtf_h4.csv"),
                       load_csv(ROOT / "data/sample_ltf_m15.csv"))
            body = json.dumps({"signal": sig.to_dict(),
                               "telegram_preview": format_telegram(sig)},
                              indent=2).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f"SEV Radar MVP at http://localhost:{port}  (demo scan: /api/demo-scan)")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
