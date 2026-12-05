"""Mock Yahoo chart API: prices.json = {SYM: [[minutes_ago, o, h, l, c], ...]} newest last."""
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote
STATE = sys.argv[2]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        sym = unquote(self.path.split("/chart/")[1].split("?")[0]) if "/chart/" in self.path else ""
        bars = json.load(open(STATE)).get(sym, []); now = (int(time.time()) + int(__import__('os').environ.get('CLOCK_SHIFT', '0'))) // 60 * 60
        q = {"open": [b[1] for b in bars], "high": [b[2] for b in bars], "low": [b[3] for b in bars], "close": [b[4] for b in bars], "volume": [1000] * len(bars)}
        last = bars[-1][4] if bars else None
        body = json.dumps({"chart": {"result": [{"meta": {"regularMarketPrice": last, "chartPreviousClose": bars[0][4] if bars else None}, "timestamp": [now - b[0] * 60 for b in bars], "indicators": {"quote": [q]}}], "error": None}}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
