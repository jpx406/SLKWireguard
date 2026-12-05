"""The read endpoints the screens are built on answer with the expected shape, and the desk config can be read,
changed, clamped and reset through GET/PUT /api/config."""
import math, random
from lib import *

DESK_DEFAULTS = {"max_trades_per_day": 10, "max_concurrent": 5, "max_entries_per_symbol_per_day": 2, "cooldown_after_stop_min": 30, "daily_loss_halt_pct": 1, "weekly_loss_halt_pct": 3,
                 "crypto_autotrade": False, "kronos_gate": False, "candle_grades_allowed": ["A"], "signal_blackout_ny": ["09:30-10:30"], "max_chase_atr": 0.3, "risk_min_pct": 0.25,
                 "max_notional_pct": 20, "stop_slippage_pct": 0.05, "sources_off": [], "exit_model": "scale", "copy_hold_days": 10}
SOURCES = ["routine", "copy", "chart_signal", "chart_plan", "deep", "strategy"]


def pair_prices(seed=5, n=420):
    """Two cointegrated daily series (log A = 0.3 + 1.5 log B + a reverting spread) and one unrelated walk."""
    rnd = random.Random(seed); lb, s, lc = math.log(50), 0.0, math.log(80); a, b, c = [], [], []
    for k in range(n, 0, -1):
        lb += rnd.gauss(0, 0.012); s = 0.9 * s + rnd.gauss(0, 0.01); lc += rnd.gauss(0, 0.012)
        for out, v in ((a, math.exp(0.3 + 1.5 * lb + s)), (b, math.exp(lb)), (c, math.exp(lc))):
            out.append([k * 1440, round(v, 4), round(v * 1.004, 4), round(v * 0.996, 4), round(v, 4)])
    return a, b, c


class Config(DeskTest):
    def test_get_config_shape_and_defaults(self):
        c = get("/config")
        for k in ("config", "defaults", "bounds", "sources", "effective", "summary"):
            self.assertIn(k, c)
        for k, v in DESK_DEFAULTS.items():
            self.assertEqual(c["defaults"][k], v, k); self.assertEqual(c["config"][k], v, f"{k} after a reset")
        self.assertEqual([s["id"] for s in c["sources"]], SOURCES)
        self.assertTrue(all(isinstance(s["label"], str) and s["off"] is False for s in c["sources"]))
        for k, (lo, hi) in c["bounds"].items():
            self.assertLessEqual(lo, c["defaults"][k]); self.assertLessEqual(c["defaults"][k], hi)
        e = c["effective"]
        self.assertEqual((e["max_trades_per_day"], e["max_concurrent"], e["min_score"], e["risk_pct"]), (10, 5, 70, 1))
        self.assertIn("at most 10 entries a day, 5 open at once, 2 per symbol", c["summary"])
        self.assertIn("1% of equity at risk per trade", c["summary"])

    def test_put_config_changes_what_get_returns(self):
        s, body = api("PUT", "/config", {"config": {"max_concurrent": 3, "crypto_autotrade": True, "sources_off": ["deep"], "signal_blackout_ny": ["09:30-10:00", "bad"], "candle_grades_allowed": ["A", "B", "Q"]}})
        self.assertEqual(s, 200, body)
        c = get("/config")
        self.assertEqual(c["config"]["max_concurrent"], 3); self.assertTrue(c["config"]["crypto_autotrade"])
        self.assertEqual(c["config"]["sources_off"], ["deep"]); self.assertEqual(c["config"]["signal_blackout_ny"], ["09:30-10:00"]); self.assertEqual(c["config"]["candle_grades_allowed"], ["A", "B"])
        self.assertEqual(c["config"]["max_trades_per_day"], 10, "what the patch leaves out is kept")
        self.assertEqual({x["id"]: x["off"] for x in c["sources"]}["deep"], True)
        self.assertEqual(c["defaults"]["max_concurrent"], 5, "the defaults do not move")
        self.assertEqual(c["effective"]["max_concurrent"], 3)
        # stored, not only cached in the worker
        row = one("SELECT value FROM settings WHERE key = 'desk_config'")
        self.assertIsNotNone(row); self.assertEqual(json.loads(row["value"])["max_concurrent"], 3)

    def test_put_config_clamps_and_ignores_junk(self):
        c = config(max_concurrent=999, max_trades_per_day=0, stop_slippage_pct=-5, risk_min_pct="abc", exit_model="martingale", crypto_autotrade="yes", nonsense=1)
        self.assertEqual((c["max_concurrent"], c["max_trades_per_day"], c["stop_slippage_pct"], c["risk_min_pct"], c["exit_model"], c["crypto_autotrade"]), (50, 1, 0, 0.25, "scale", False))
        self.assertNotIn("nonsense", c)

    def test_reset_restores_the_defaults(self):
        config(max_concurrent=1, sources_off=SOURCES)
        s, body = api("PUT", "/config", {"reset": True})
        self.assertEqual(s, 200)
        for k, v in DESK_DEFAULTS.items():
            self.assertEqual(body["config"][k], v, k)

    def test_writes_must_be_json(self):
        req = urllib.request.Request(BASE + "/api/config", data=b"max_concurrent=1", method="PUT", headers={"Content-Type": "application/x-www-form-urlencoded"})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=20)
        self.assertEqual(cm.exception.code, 415)
        self.assertEqual(api("GET", "/no-such-route")[0], 404)


class ReadEndpoints(DeskTest):
    def test_sources(self):
        d = get("/sources")
        self.assertEqual(d["days"], 90)
        self.assertEqual([r["id"] for r in d["rows"]], SOURCES, "one row per part of the desk, even with no trades")
        for r in d["rows"]:
            for k in ("label", "off", "switchable", "trades", "wins", "pnl", "avg_r", "r_low", "r_high", "verdict"):
                self.assertIn(k, r)
            self.assertEqual((r["trades"], r["verdict"]), (0, "too few trades to judge"))
        self.assertEqual(d["all"]["trades"], 0)
        self.assertEqual(get("/sources?days=7")["days"], 7); self.assertEqual(get("/sources?days=9999")["days"], 365)

    def test_sources_and_tradelog_after_trades(self):
        market("AP1", 100)
        run_brief([pick("AP1", 100.5, 99.8, 101)])
        p = positions("AP1")[0]
        set_prices({"AP1": daily(100, 4) + flat(99, open_=100, high=100, low=98)})
        rewind("paper_positions", p["id"], 10); tick()
        market("AP1", 100)
        self.assertEqual(api("POST", "/paper/orders", {"symbol": "AP1", "side": "long", "type": "market", "qty": 10, "stop": 95})[0], 200)
        market("AP1", 101)
        self.assertEqual(api("POST", f"/paper/positions/{positions('AP1', status='open')[0]['id']}/close", {})[0], 200)
        d = get("/sources"); by = {r["id"]: r for r in d["rows"]}
        self.assertEqual(d["rows"][0]["id"], "manual", "manual trades get a row once there are some")
        self.assertEqual((by["routine"]["trades"], by["routine"]["wins"], by["manual"]["trades"], by["manual"]["wins"]), (1, 0, 1, 1))
        self.assertAlmostEqual(by["routine"]["avg_r"], -1.04, places=2)  # stopped out, 0.05% slippage on top of 1R
        self.assertFalse(by["manual"]["switchable"]); self.assertTrue(by["routine"]["switchable"])
        self.assertEqual(d["all"]["trades"], 2)
        t = get("/tradelog")
        self.assertEqual(t["days"], 120); self.assertEqual(len(t["trades"]), 2); self.assertEqual(t["stats"]["trades"], 2)
        auto = [x for x in t["trades"] if x["source"] == "routine"][0]; man = [x for x in t["trades"] if x["source"] == "manual"][0]
        for k in ("id", "symbol", "side", "qty", "entry", "exit", "pnl", "r", "source", "source_label", "plan", "exit_reason", "opened_at", "closed_at", "day", "note"):
            self.assertIn(k, auto)
        self.assertEqual((auto["symbol"], auto["qty"], auto["entry"], auto["exit"], auto["exit_reason"], auto["source_label"]), ("AP1", 199, 100, 98.55, "stop", "Scan routines"))
        self.assertAlmostEqual(auto["r"], -1.04, places=2)
        self.assertEqual((man["exit_reason"], man["exit"], man["pnl"]), ("manual", 101, 10)); self.assertAlmostEqual(man["r"], 0.2, places=2)
        # a note on a trade is stored with it
        self.assertEqual(api("PUT", "/tradelog/note", {"id": auto["id"], "note": "chased it"})[0], 200)
        self.assertEqual([x for x in get("/tradelog")["trades"] if x["id"] == auto["id"]][0]["note"], "chased it")
        self.assertEqual(api("PUT", "/tradelog/note", {"id": "zzzzzzzz", "note": "x"})[0], 404)

    def test_tradelog_empty(self):
        t = get("/tradelog")
        self.assertEqual(t["trades"], []); self.assertEqual(t["stats"]["trades"], 0)

    def test_exits(self):
        d = get("/exits")
        for k in ("policy", "defaults", "bounds", "learned", "edge"):
            self.assertIn(k, d)
        want = {"day_stop_atr": 0.35, "swing_stop_atr": 2, "day_min_rr": 1.5, "swing_min_rr": 3, "swing_hold_days": 20, "swing_long_only": True, "edge_guard": True, "auto_learn": True}
        self.assertEqual(d["defaults"], want)
        for k, v in want.items():
            self.assertEqual(d["policy"][k], v, k)
        self.assertEqual(set(d["policy"]["source"]), {"day", "swing"})
        self.assertEqual(set(d["edge"]), {"day", "swing"})
        for h in ("day", "swing"):
            self.assertEqual((d["edge"][h]["paused"], d["edge"][h]["n"], d["edge"][h]["horizon"]), (False, 0, h))
        self.assertEqual(d["bounds"]["day_stop_atr"], [0.2, 1])

    def test_put_exits_changes_the_stop_floor_used_by_the_auto_trader(self):
        s, body = api("PUT", "/exits", {"policy": {"day_stop_atr": 0.5, "day_min_rr": 2, "auto_learn": False}})
        self.assertEqual(s, 200, body); self.assertEqual((body["policy"]["day_stop_atr"], body["policy"]["day_min_rr"]), (0.5, 2))
        market("AP2", 100)
        run_brief([pick("AP2", 100.5, 99.8, 101)])
        p = positions("AP2")
        self.assertEqual(len(p), 1, self.reasons())
        self.assertAlmostEqual(p[0]["stop"], 98.0, places=2); self.assertAlmostEqual(p[0]["target"], 104.0, places=2)  # 0.5 x ATR 4 = 2.00; 2R
        self.assertEqual(api("PUT", "/exits", {"policy": {"day_stop_atr": 99}})[1]["policy"]["day_stop_atr"], 1, "clamped to its bounds")
        self.assertEqual(api("PUT", "/exits", {"reset": True})[1]["policy"]["day_stop_atr"], 0.35)

    def test_invest(self):
        d = get("/invest")
        for k in ("day", "headline", "ideas", "market", "account", "evidence", "rules", "disclaimer"):
            self.assertIn(k, d)
        self.assertEqual(d["day"], ny_date())
        self.assertIsInstance(d["headline"], str); self.assertGreater(len(d["headline"]), 10)
        self.assertEqual((d["account"]["equity"], d["account"]["open_positions"], d["account"]["risk_pct"]), (CASH, 0, 1))
        self.assertIsInstance(d["ideas"], list); self.assertGreater(len(d["ideas"]), 0, "the default watchlist is judged")
        for i in d["ideas"]:
            for k in ("symbol", "action", "label", "score", "factors"):
                self.assertIn(k, i)
            self.assertIn(i["action"], ("buy", "consider", "wait", "avoid"), "long side only: never a short")
            self.assertTrue(0 <= i["score"] <= 100)
            for f in i["factors"]:
                self.assertIn(f["says"], ("for", "against", "neutral")); self.assertIn(f["weight"], ("counted", "small", "not counted"))
            if i["action"] == "buy":
                self.assertGreaterEqual(i["score"], 68)
        self.assertEqual([i["score"] for i in d["ideas"]], sorted((i["score"] for i in d["ideas"]), reverse=True), "best idea first")
        for e in d["evidence"]:
            self.assertEqual(set(e) >= {"name", "status", "text"}, True)
        self.assertEqual(orders(), [], "reading the Invest screen places no order")

    def test_strategies(self):
        d = get("/strategies")
        self.assertEqual(set(d) >= {"strategies", "intervals", "custom"}, True)
        self.assertGreaterEqual(len(d["strategies"]), 10); self.assertEqual(d["custom"], [])
        self.assertEqual(d["intervals"], ["5m", "15m", "60m", "1d"])
        ids = [s["id"] for s in d["strategies"]]
        self.assertEqual(len(ids), len(set(ids)), "strategy ids are unique")
        for s in d["strategies"]:
            self.assertIsInstance(s["name"], str); self.assertIn("params", s)

    def test_pairs(self):
        a, b, c = pair_prices()
        set_prices({"PRA": a, "PRB": b, "PRC": c, "PRS": a[-100:]})
        d = get("/pairs?a=PRA&b=PRB")
        for k in ("a", "b", "swapped", "days", "from", "to", "corr", "hedged", "engle_granger", "ou", "kalman", "rule", "signal", "tradable", "z_now", "tests", "series", "verdict"):
            self.assertIn(k, d)
        self.assertEqual({d["a"], d["b"]}, {"PRA", "PRB"}); self.assertEqual(d["days"], 420)
        eg = d["engle_granger"]
        self.assertTrue(eg["passes"]); self.assertLessEqual(eg["t"], eg["critical"]["p05"]); self.assertTrue(d["hedged"])
        self.assertAlmostEqual(eg["beta"], 1 / 1.5 if d["swapped"] else 1.5, delta=0.15)
        self.assertTrue(2 <= d["ou"]["half_life"] <= 20, d["ou"])
        self.assertEqual(d["rule"]["entry"], 2); self.assertIn(d["signal"]["action"], ("long spread", "short spread", "flat", "wait", "stand aside"))
        self.assertEqual(set(d["tests"]) >= {"static_oos", "kalman_oos", "kalman_all", "oos_from"}, True)
        self.assertEqual(len(d["series"]["day"]), len(d["series"]["z"]))
        # rule parameters arrive from the query string
        self.assertEqual(get("/pairs?a=PRA&b=PRB&entry=1.5&exit=0.25")["rule"]["entry"], 1.5)
        # an unrelated pair is analysed too, and fails the test
        u = get("/pairs?a=PRA&b=PRC")
        self.assertFalse(u["tradable"])
        if not u["engle_granger"]["passes"]:
            self.assertEqual(u["signal"]["action"], "no trade")

    def test_pairs_errors(self):
        a, b, c = pair_prices()
        set_prices({"PRA": a, "PRS": a[-100:]})
        s, body = api("GET", "/pairs?a=PRA&b=PRA"); self.assertEqual(s, 400); self.assertIn("different", body["detail"])
        s, body = api("GET", "/pairs?a=PRA&b=bad!symbol"); self.assertEqual(s, 400); self.assertIn("Bad symbol", body["detail"])
        s, body = api("GET", "/pairs?a=PRA"); self.assertEqual(s, 400)
        s, body = api("GET", "/pairs?a=PRA&b=PRS"); self.assertEqual(s, 400); self.assertIn("at least 250", body["detail"])

    def test_paper_summary(self):
        d = get("/paper")
        for k in ("account", "settings", "positions", "orders", "trades", "daily", "curve", "ny_date", "session"):
            self.assertIn(k, d)
        self.assertEqual((d["account"]["equity"], d["account"]["cash"], d["session"]["phase"]), (CASH, CASH, "regular"))
        self.assertTrue(d["settings"]["auto_trade"])


if __name__ == "__main__":
    main()
