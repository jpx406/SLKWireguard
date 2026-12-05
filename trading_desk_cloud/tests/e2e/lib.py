"""Helpers for the end-to-end tests: the API, the local D1, the mock price feed and the scheduled job.

The tests talk to the server started by tests/start.sh (wrangler dev on port 8787 with DEV_NO_AUTH=1, so every
request is the admin) and to nothing else. Prices come from tests/mock_yahoo.py, which re-reads prices.json on every
request: a test "moves the market" by rewriting that file. Bars are [minutes_ago, open, high, low, close], so they slide
forward with the clock; to make bars count as "after" an order the tests move the order's last_checked back with SQL.
"""
import datetime, glob, json, os, sqlite3, subprocess, tempfile, time, unittest, urllib.error, urllib.request, zoneinfo

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
STATE = os.environ.get("TD_TEST_DIR") or os.path.join(os.environ.get("TMPDIR") or "/tmp", "trading-desk-test")
BASE = os.environ.get("TD_BASE", "http://127.0.0.1:8787")
PRICES = os.path.join(STATE, "prices.json")
CRON = "/cdn-cgi/handler/scheduled?cron=*+*+*+*+1-5"


# ------------------------------------------------------------------------------------------------ HTTP
def api(method, path, body=None, timeout=60):
    """Call the API. Returns (status, parsed JSON or text). Non-GET requests are sent as JSON, as the server requires."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + "/api" + path, data=data, method=method, headers={"Content-Type": "application/json"} if method != "GET" else {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw, status = r.read(), r.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, raw.decode("utf-8", "replace")


def get(path):
    status, body = api("GET", path)
    assert status == 200, f"GET {path} -> {status}: {str(body)[:300]}"
    return body


def server_up():
    try:
        return api("GET", "/me", timeout=5)[0] == 200
    except Exception:
        return False


# ------------------------------------------------------------------------------------------------ local D1
def _db_file():
    files = [f for f in glob.glob(os.path.join(STATE, "state", "**", "d1", "miniflare-D1DatabaseObject", "*.sqlite"), recursive=True) if not f.endswith("metadata.sqlite")]
    return max(files, key=os.path.getmtime) if files else None


def sql(query, params=()):
    """Run one statement on the local D1 and return the rows as dicts.

    The database is the SQLite file wrangler dev keeps under the state directory; it is opened directly (fast, and
    SQLite's own locking makes it safe next to the running server). TD_SQL=wrangler uses `wrangler d1 execute` instead.
    """
    f = None if os.environ.get("TD_SQL") == "wrangler" else _db_file()
    if f is None:
        return _sql_wrangler(query, params)
    for attempt in range(20):
        try:
            con = sqlite3.connect(f, timeout=10)
            try:
                con.row_factory = sqlite3.Row
                rows = [dict(r) for r in con.execute(query, params).fetchall()]
                con.commit()
                return rows
            finally:
                con.close()
        except sqlite3.OperationalError as e:
            if "locked" not in str(e) and "busy" not in str(e) or attempt == 19:
                raise
            time.sleep(0.2)


def _sql_wrangler(query, params=()):
    def lit(v):
        return "NULL" if v is None else str(v) if isinstance(v, (int, float)) else "'" + str(v).replace("'", "''") + "'"
    parts = query.split("?")
    assert len(parts) == len(params) + 1, "parameter count"
    q = "".join(p + (lit(params[i]) if i < len(params) else "") for i, p in enumerate(parts))
    out = subprocess.run([os.path.join(ROOT, "node_modules", ".bin", "wrangler"), "d1", "execute", "DB", "--local", "--persist-to", os.path.join(STATE, "state"), "--json", "--command", q],
                         cwd=ROOT, capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(out.stderr[-600:] or out.stdout[-600:])
    return json.loads(out.stdout[out.stdout.index("["):])[0].get("results", [])


def one(query, params=()):
    rows = sql(query, params)
    return rows[0] if rows else None


# ------------------------------------------------------------------------------------------------ clock
def shift():
    try:
        with open(os.path.join(STATE, "shift")) as fh:
            return int(fh.read().strip())
    except Exception:
        return 0


def now():
    """The server's clock in unix seconds (real time plus the shift start.sh chose)."""
    return int(time.time()) + shift()


def ny_date():
    return get("/paper")["ny_date"]


# ------------------------------------------------------------------------------------------------ prices
def daily(px, atr, n=45):
    """n daily bars with a constant true range, so the daily ATR(14) is exactly `atr`. Oldest first."""
    return [[k * 1440, px, round(px + atr / 2, 4), round(px - atr / 2, 4), px] for k in range(n, 0, -1)]


def flat(px, n=20, first=1, high=None, low=None, open_=None):
    """One-minute bars from `first + n - 1` minutes ago to `first` minutes ago, all the same."""
    o = px if open_ is None else open_
    return [[m, o, max(o, px) if high is None else high, min(o, px) if low is None else low, px] for m in range(first + n - 1, first - 1, -1)]


def set_prices(symbols, keep=True):
    """Write bars for some symbols ({SYM: [[minutes_ago, o, h, l, c], ...]}, oldest first). Other symbols are kept."""
    cur = {}
    if keep and os.path.exists(PRICES):
        try:
            with open(PRICES) as fh:
                cur = json.load(fh)
        except ValueError:
            cur = {}
    cur.update(symbols)
    fd, tmp = tempfile.mkstemp(dir=STATE, suffix=".json")
    with os.fdopen(fd, "w") as fh:
        json.dump(cur, fh)
    os.replace(tmp, PRICES)  # atomic: the feed never reads half a file


def market(symbol, px, atr=4.0, **bars):
    """A quiet market: 45 daily bars with ATR `atr` and 20 fresh one-minute bars at `px`."""
    set_prices({symbol: daily(px, atr) + flat(px, **bars)})


# ------------------------------------------------------------------------------------------------ scheduled job
def tick(settle=0.5, until=None):
    """Run the every-minute job once and wait until it has finished.

    The handler may answer before its work is done (it runs under waitUntil), so the end is detected from the database:
    first `until()` must be true (when given), then the job has finished once nothing has been written for a short while."""
    req = urllib.request.Request(BASE + CRON)
    with urllib.request.urlopen(req, timeout=60) as r:
        r.read()
    f = _db_file()
    if f is None:
        time.sleep(3)
        return
    if until is not None:
        end = time.time() + 30
        while time.time() < end and not until():
            time.sleep(0.05)
    def stamp():
        return max((os.path.getmtime(p) for p in (f, f + "-wal") if os.path.exists(p)), default=0)
    deadline, last, quiet = time.time() + 30, stamp(), time.time()
    time.sleep(0.15)
    while time.time() < deadline:
        s = stamp()
        if s != last:
            last, quiet = s, time.time()
        elif time.time() - quiet >= settle:
            return
        time.sleep(0.05)


# ------------------------------------------------------------------------------------------------ briefs
_seq = [0]


def brief(picks, slot="open", label=None, day=None, market_note=None):
    """Insert a finished scan brief with these picks, as the scan itself would have stored it. Returns its id."""
    _seq[0] += 1
    bid = f"t{int(time.time() * 1000) % 10**10:010d}{_seq[0]:03d}"
    data = {"picks": picks}
    if market_note:
        data["market"] = market_note
    sql("INSERT INTO briefs (id, day, slot, label, status, data, finished_at) VALUES (?, ?, ?, ?, 'done', ?, datetime('now'))",
        (bid, day or ny_date(), slot, label or f"Test scan {slot}", json.dumps(data)))
    return bid


def pick(symbol, entry, stop, target=None, setup="Pullback to VWAP", score=90, **more):
    p = {"symbol": symbol, "bias": "long", "score": score, "entry": entry, "stop": stop, "setup": setup}
    if target is not None:
        p["targets"] = [target]
    p.update(more)
    return p


def run_brief(picks, **kw):
    """Insert a brief and run the scheduled job once. Returns the brief id."""
    bid = brief(picks, **kw)
    tick(until=lambda: (one("SELECT auto_done FROM briefs WHERE id = ?", (bid,)) or {}).get("auto_done") == 1)
    return bid


def rerun_brief(bid):
    """Offer the same finished brief to the auto-trader again (as if it had not been handled yet)."""
    sql("UPDATE briefs SET auto_done = NULL WHERE id = ?", (bid,))
    tick(until=lambda: (one("SELECT auto_done FROM briefs WHERE id = ?", (bid,)) or {}).get("auto_done") == 1)


# ------------------------------------------------------------------------------------------------ state
AUTO = {"auto_trade": True, "auto_min_score": 70, "auto_max_positions": 5, "auto_valid_min": 120, "sizing": "risk", "risk_pct": 1, "max_position_pct": 25, "target": "t1", "commission": 0,
        "auto_flat": True, "auto_slots": [], "auto_side": "both", "auto_min_rr": 0, "auto_min_price": 0, "auto_blocked": [], "auto_start": "07:00", "auto_end": "15:30", "auto_max_trades_day": 10,
        "auto_max_daily_loss": 0, "kill_switch": False, "max_drawdown_pct": 15,
        # the market-regime multiplier would make sizes depend on the mock index data: off, so sizes are exact
        "regime_sizing": False}
CASH = 100000


def clean(settings=None, cash=CASH, mode="full"):
    """A fresh desk: empty paper account with auto-trade on, default desk limits and exit policy, no briefs, no logs."""
    s, _ = api("POST", "/paper/reset", {"starting_cash": cash})
    assert s == 200, "reset failed"
    s, _ = api("PUT", "/config", {"reset": True})
    assert s == 200, "config reset failed"
    # The desk's default is swing mode with the Deep Analysis gate. These tests exercise the whole engine (day trades
    # included), so they run in "day trading and swing" mode unless a test asks for swing (see test_swing_mode.py).
    s, _ = api("PUT", "/config", {"config": {"desk_mode": mode, "swing_requires_deep": False}})
    assert s == 200, "could not set the desk mode"
    api("PUT", "/exits", {"reset": True})
    s, body = api("PUT", "/paper/settings", {"settings": {**AUTO, **(settings or {})}})
    assert s == 200 and body["auto_trade"] is (settings or {}).get("auto_trade", True), body
    for t in ("briefs", "risk_log", "pick_outcomes", "pick_exits", "strategy_versions", "alert_outbox", "broker_outbox"):
        try:
            sql(f"DELETE FROM {t}")
        except Exception:
            pass  # a table that does not exist yet has nothing to clean
    try:
        sql("UPDATE paper_accounts SET peak_equity = NULL")
        sql("DELETE FROM settings WHERE key IN ('exit_policy_learned', 'learn_playbook')")
    except Exception:
        pass


def config(**patch):
    s, body = api("PUT", "/config", {"config": patch})
    assert s == 200, body
    return body["config"]


def orders(symbol=None, **where):
    q, p = "SELECT * FROM paper_orders WHERE user = 'admin'", []
    if symbol:
        q += " AND symbol = ?"; p.append(symbol)
    for k, v in where.items():
        q += f" AND {k} = ?"; p.append(v)
    return sql(q + " ORDER BY created_at, rowid", p)


def positions(symbol=None, **where):
    q, p = "SELECT * FROM paper_positions WHERE user = 'admin'", []
    if symbol:
        q += " AND symbol = ?"; p.append(symbol)
    for k, v in where.items():
        q += f" AND {k} = ?"; p.append(v)
    return sql(q + " ORDER BY opened_at, rowid", p)


def risk_log(symbol=None):
    try:
        return sql("SELECT * FROM risk_log WHERE user = 'admin'" + (" AND symbol = ?" if symbol else "") + " ORDER BY id", (symbol,) if symbol else ())
    except sqlite3.OperationalError:
        return []


def rewind(table, row_id, minutes):
    """Pretend an order or position is `minutes` older, so the bars of those minutes count as having come after it."""
    back = minutes * 60
    if table == "paper_orders":
        sql("UPDATE paper_orders SET created_at = created_at - ?, last_checked = last_checked - ? WHERE id = ?", (back, back, row_id))
    else:
        sql("UPDATE paper_positions SET opened_at = opened_at - ?, last_checked = last_checked - ? WHERE id = ?", (back, back, row_id))


def equity():
    return get("/paper")["account"]["equity"]


class DeskTest(unittest.TestCase):
    """Base class: skips with a clear message when the server is not running, and starts every test from a clean desk."""
    maxDiff = None
    settings = None

    @classmethod
    def setUpClass(cls):
        if not server_up():
            raise unittest.SkipTest(f"no test server at {BASE}: run `bash tests/start.sh` first (or `npm run test:e2e`)")
        # The tests assume a regular session with room before the close (start.sh sets the clock to 10:30 New York).
        d = datetime.datetime.fromtimestamp(now(), zoneinfo.ZoneInfo("America/New_York")); m = d.hour * 60 + d.minute
        if d.weekday() > 4 or not (9 * 60 + 35 <= m <= 15 * 60):
            raise RuntimeError(f"the test server's clock is {d:%a %H:%M} New York: the tests need a weekday between 09:35 and 15:00. Start it again with `bash tests/start.sh` (the clock restarts at 10:30).")

    def setUp(self):
        clean(self.settings)

    def reasons(self, symbol=None):
        return " | ".join(r["reason"] for r in risk_log(symbol))


def main():
    unittest.main(verbosity=2)
