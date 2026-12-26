"""Replay and ML training against a price feed that misbehaves: bad symbols, rate limits, refused lookbacks, no bars.
The mock feed refuses an intraday range past Yahoo's limit with HTTP 422, as Yahoo does."""
import math, random
from lib import *

STOCKS = ["SPY", "QQQ", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "NFLX", "JPM", "XOM", "BAC", "WMT", "KO", "DIS", "INTC", "CSCO", "PFE", "BA", "CAT", "V", "UNH", "HD", "CRM", "ORCL", "COST", "PLTR", "SOFI"]


def walk(seed, n=420):
    rnd, p, out = random.Random(seed), 100.0, []
    for k in range(n, 0, -1):
        c = p * math.exp(rnd.gauss(0, 0.012)); out.append([k * 1440, round(p, 4), round(max(p, c) * 1.004, 4), round(min(p, c) * 0.996, 4), round(c, 4)]); p = c
    return out


class FeedErrors(DeskTest):
    def setUp(self):
        with open(PRICES) as fh:
            self.before = fh.read()

    def tearDown(self):
        with open(PRICES, "w") as fh:
            fh.write(self.before)
        for t in ("ml_runs", "ml_models"):  # the screens keep showing a failed training: leave none for the browser tests
            try:
                sql(f"DELETE FROM {t}")
            except sqlite3.OperationalError:
                pass  # not created yet

    def test_replay_five_and_one_minute_history_is_inside_yahoos_limits(self):
        set_prices({"SPCX": [[m, 100, 101, 99, 100.5] for m in range(9 * 1440, 0, -5)]})
        for iv in ("5m", "1m"):
            s, d = api("GET", f"/replay/days?symbol=SPCX&interval={iv}")
            self.assertEqual(s, 200, d); self.assertTrue(d["days"], iv)
            s, day = api("GET", f"/replay/day?symbol=SPCX&interval={iv}&day={d['days'][-1]['day']}")
            self.assertEqual(s, 200, day); self.assertGreater(day["day_bars"], 11)

    def test_replay_says_what_is_wrong(self):
        set_prices({"NOBARS": [], "_errors": {"BADSYM": [404, "No data found, symbol may be delisted"], "SLOWDN": [429, ""], "OLDSYM": [422, "5m data not available"]}})
        for sym, status, words in (("BADSYM", 404, "no data for BADSYM"), ("SLOWDN", 503, "limiting requests"), ("OLDSYM", 502, "5m data not available")):
            s, d = api("GET", f"/replay/days?symbol={sym}&interval=5m")
            self.assertEqual(s, status, d); self.assertIn(words, d["detail"])
        s, d = api("GET", "/replay/days?symbol=NOBARS&interval=5m")
        self.assertEqual((s, d["days"]), (200, []))
        s, d = api("GET", "/replay/day?symbol=NOBARS&interval=5m&day=2026-01-05")
        self.assertEqual(s, 404); self.assertIn("No 5m bars for NOBARS", d["detail"])

    def test_training_fails_loudly_and_keeps_the_model(self):
        train = lambda: api("POST", "/ml/train", {"task": "direction", "market": "stocks", "fast": True}, timeout=120)
        last = lambda: get("/ml")["runs"][0]
        watch = get("/settings")["watchlist"]
        set_prices({s: walk(i) for i, s in enumerate(dict.fromkeys(STOCKS + watch))} | {"PFE": [], "_errors": {"BA": [404, "No data found"]}})
        s, d = train()
        self.assertEqual(s, 200, d)
        self.assertRegex(d["note"], r"Left out of the training: PFE \(no bars\); BA \(unknown symbol\)")
        self.assertEqual(last()["ok"], 1)
        model = one("SELECT id FROM ml_models WHERE task = 'direction' AND active = 1")["id"]
        for errors, words in (({"*": [429, ""]}, "SPY.*could not be loaded.*limiting requests"), ({s: [503, ""] for s in STOCKS[1:]}, "stopped loading after 1 of .*not available"),
                              ({s: [404, ""] for s in STOCKS[1:]}, r"Only \d+ of \d+ symbols.*unknown symbol")):
            set_prices({"_errors": errors})
            s, d = train()
            self.assertEqual(s, 400, d); self.assertRegex(d["detail"], words); self.assertIn("The model in use was not changed", d["detail"])
            r = last(); self.assertEqual(r["ok"], 0); self.assertEqual(r["note"], d["detail"])
            self.assertEqual(one("SELECT id FROM ml_models WHERE task = 'direction' AND active = 1")["id"], model)


if __name__ == "__main__":
    unittest.main()
