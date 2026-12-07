"""Swing mode, end to end: the desk's default. Only swing plans are traded automatically, and a new trade is held.

The Deep Analysis gate needs the Claude agent, which the local test server does not have, so it is switched off here;
its decision rule is unit-tested (tests/unit/deepmap.test.mjs).
"""
import json, unittest
from lib import *


class SwingMode(DeskTest):
    def setUp(self):
        clean(mode="swing")

    def test_swing_is_the_default_mode_with_the_debate_gate(self):
        s, _ = api("PUT", "/config", {"reset": True})
        c = get("/config")
        self.assertEqual((c["config"]["desk_mode"], c["config"]["swing_requires_deep"], c["mode"]), ("swing", True, "swing"))
        self.assertIn("Swing mode", c["summary"])
        self.assertEqual(sorted(c["day_screens"]), ["crypto", "flow", "ml", "monitor", "replay"])
        self.assertEqual(sorted(c["intraday_slots"]), ["midday", "open", "power", "premarket", "preopen"])

    def test_a_day_trade_plan_is_not_traded_but_a_swing_plan_is(self):
        market("SW1", 100); market("SW2", 100)
        run_brief([pick("SW1", 100.5, 99.0, 104, setup="Pullback to VWAP", horizon="day"),
                   pick("SW2", 100.5, 97.0, 112, setup="Pullback to the rising 20-day average", horizon="swing")], slot="swing")
        self.assertEqual(orders("SW1"), [], "a day-trade plan must not be traded in swing mode")
        o = orders("SW2")
        self.assertEqual(len(o), 1, self.reasons())
        self.assertEqual((o[0]["exit_mode"], o[0]["source"]), ("hold", "auto"))
        # a swing stop is at least 2 x daily ATR (4.00) from where the trade starts, the target at least 3R
        p = positions("SW2")[0]
        self.assertLessEqual(p["stop"], p["entry"] - 2 * 4.0 + 0.01)
        self.assertGreaterEqual(p["target"], p["entry"] + 3 * (p["entry"] - p["stop"]) - 0.02)

    def test_red_flag_check_is_on_by_default_and_the_gate_record_is_reported(self):
        api("PUT", "/config", {"reset": True})
        self.assertTrue(get("/config")["config"]["swing_redflag"])
        d = get("/deep")  # creates the tables
        self.assertEqual(d["redflags"], [])
        sql("DELETE FROM deep_gate_log")
        for sym, dec, r10 in (("GA", "approved", 6.0), ("GB", "debate", 1.0), ("GC", "redflag", -4.0)):
            sql("INSERT INTO deep_gate_log (brief_id, symbol, day, decision, reason, price, r10, b10, r20, b20) VALUES ('t1', ?, date('now', '-30 days'), ?, 'test', 100, ?, 2.0, 0, 0)", (sym, dec, r10))
        rec = get("/deep")["scorecard"]["gate_record"]
        by = {g["label"]: g for g in rec["groups"]}
        self.assertEqual(by["Let through"]["d10"]["avg_excess"], 4.0)
        self.assertEqual(by["Stopped by the red-flag check"]["d10"]["avg_excess"], -6.0)
        self.assertIn("Too early", rec["verdict"])
        sql("DELETE FROM deep_gate_log")

    def test_range_forecast_is_made_for_swing_picks_and_acts_only_with_a_record(self):
        def quiet(sym):  # 120 daily bars: enough history for the built-in range
            set_prices({sym: daily(100, 4, n=120) + flat(100)})
        sql("DELETE FROM kronos_runs") if one("SELECT name FROM sqlite_master WHERE name = 'kronos_runs'") else None
        quiet("RG1")
        run_brief([pick("RG1", 100.5, 92.0, 140, setup="Pullback to the rising 20-day average", horizon="swing")], slot="swing")
        f = one("SELECT data FROM kronos_runs WHERE symbol = 'RG1' AND interval = '1d' AND status = 'done'")
        self.assertIsNotNone(f, "a 20-session built-in range is made for every swing pick")
        d = json.loads(f["data"])
        self.assertEqual((d["pred_len"], len(d["up_q"]), len(d["down_q"])), (20, 5, 5))
        self.assertEqual(len(orders("RG1")), 1, "without a record the range changes no trade: " + self.reasons())
        # 30 scored built-in forecasts give the range a record: now a target that is out of reach is not traded
        band = json.dumps({"model": "built-in bootstrap", "interval": "1d", "pred_len": 20, "last_close": 100, "p10": [95], "p90": [105]})
        for i in range(30):
            sql("INSERT INTO kronos_runs (id, symbol, interval, pred_len, status, data, actual_move_pct, hit, evaluated_at, created_at) VALUES (?, 'ZZ', '1d', 20, 'done', ?, ?, 1, 1, datetime('now', '-40 days'))", (f"seed{i:03d}", band, (i % 9) - 4))
        self.assertEqual(get("/kronos")["range"]["source"], "Built-in")
        quiet("RG2")
        run_brief([pick("RG2", 100.5, 92.0, 140, setup="Pullback to the rising 20-day average", horizon="swing")], slot="swing")
        self.assertEqual(orders("RG2"), [], "a +40% target on a stock that moves 2% is out of reach")
        self.assertTrue(any(r["action"] == "range" for r in risk_log("RG2")), risk_log("RG2"))
        config(range_adjust=False)
        quiet("RG3")
        run_brief([pick("RG3", 100.5, 92.0, 140, setup="Pullback to the rising 20-day average", horizon="swing")], slot="swing")
        self.assertEqual(len(orders("RG3")), 1, "with the setting off the range changes nothing: " + self.reasons())
        sql("DELETE FROM kronos_runs")

    def test_a_manual_order_is_held_by_default(self):
        market("SW3", 100)
        s, r = api("POST", "/paper/orders", {"symbol": "SW3", "side": "long", "type": "market", "qty": 3, "stop": 95, "target": 110})
        self.assertEqual(s, 200, r)
        self.assertEqual(positions("SW3")[0]["exit_mode"], "hold", "in swing mode a new trade is not flattened at the close")
        s, r = api("POST", "/paper/orders", {"symbol": "SW3", "side": "long", "type": "market", "qty": 1, "stop": 95, "exit_mode": "eod"})
        self.assertEqual(s, 200, r)  # an explicit choice is still honoured

    def test_day_trading_mode_brings_day_plans_back(self):
        config(desk_mode="full")
        market("SW4", 100)
        run_brief([pick("SW4", 100.5, 99.0, 104, setup="Pullback to VWAP", horizon="day")])
        self.assertEqual(len(orders("SW4")), 1, self.reasons())
        self.assertEqual(orders("SW4")[0]["exit_mode"], "eod")


if __name__ == "__main__":
    unittest.main()
