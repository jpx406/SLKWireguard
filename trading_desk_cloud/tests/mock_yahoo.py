"""Mock Yahoo chart API: prices.json = {SYM: [[minutes_ago, o, h, l, c], ...]} newest last.
Two more things behave like the real service: an intraday range past Yahoo's limit is refused with HTTP 422, and
"_errors" in prices.json ({SYM or "*": [status, description]}) makes a symbol, or every symbol, answer with that error."""
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit
STATE = sys.argv[2]
LIMIT = {"1m": 8, "5m": 60, "15m": 60, "60m": 730}
NAMED = {"1mo": 30, "3mo": 90, "6mo": 180, "1y": 365, "2y": 730, "5y": 1825, "10y": 3650}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        sym = unquote(self.path.split("/chart/")[1].split("?")[0]) if "/chart/" in self.path else ""
        prices = json.load(open(STATE)); q = parse_qs(urlsplit(self.path).query); iv, rng = q.get("interval", ["1d"])[0], q.get("range", ["1d"])[0]
        days = NAMED.get(rng) or int(rng.rstrip("d")); errors = prices.get("_errors", {}); err = errors.get(sym) or errors.get("*")
        if not err and days > LIMIT.get(iv, 10**6): err = [422, f"{iv} data not available for range={rng}."]
        if err: return self.answer(err[0], {"chart": {"result": None, "error": {"code": "Error", "description": err[1]}}})
        bars = prices.get(sym, []); now = (int(time.time()) + int(__import__('os').environ.get('CLOCK_SHIFT', '0'))) // 60 * 60
        q = {"open": [b[1] for b in bars], "high": [b[2] for b in bars], "low": [b[3] for b in bars], "close": [b[4] for b in bars], "volume": [1000] * len(bars)}
        last = bars[-1][4] if bars else None
        self.answer(200, {"chart": {"result": [{"meta": {"regularMarketPrice": last, "chartPreviousClose": bars[0][4] if bars else None}, "timestamp": [now - b[0] * 60 for b in bars], "indicators": {"quote": [q]}}], "error": None}})
    def answer(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
