"""The one risk gate for automatic entries, end to end: desk limits from GET/PUT /api/config, read by every
automatic path. A limit stops NEW automatic entries only; manual orders are never gated.

Every symbol is a $100 stock with a daily ATR of 4.00; a "pullback" pick at the market fills at once (199 shares,
stop 98.60), which is the quickest way to make an automatic entry.
"""
from lib import *


def enter(symbol, score=90, **kw):
    """One pullback pick for `symbol` in its own brief; returns the brief id."""
    return run_brief([pick(symbol, 100.5, 99.8, 101, score=score)], **kw)


def close_all(symbol):
    for p in positions(symbol, status="open"):
        s, body = api("POST", f"/paper/positions/{p['id']}/close", {})
        assert s == 200, body


class Limits(DeskTest):
    def test_max_entries_per_symbol_per_day(self):
        self.assertEqual(get("/config")["config"]["max_entries_per_symbol_per_day"], 2)
        market("RG1", 100); market("RG1B", 100)
        enter("RG1"); close_all("RG1")
        enter("RG1"); close_all("RG1")
        self.assertEqual(len(orders("RG1", status="filled")), 2, self.reasons())
        enter("RG1")
        self.assertEqual(len(orders("RG1")), 2, "a third entry in the same symbol on the same day is refused")
        self.assertIn("RG1 already entered 2 times today (limit 2)", self.reasons("RG1"))
        enter("RG1B")
        self.assertEqual(len(positions("RG1B")), 1, "other symbols are not affected")

    def test_cooldown_after_a_stop(self):
        market("RG2", 100)
        enter("RG2")
        p = positions("RG2")[0]
        set_prices({"RG2": daily(100, 4) + flat(99, open_=100, high=100, low=98)})  # trades down through the stop at 98.60
        rewind("paper_positions", p["id"], 10); tick()
        p = positions("RG2")[0]
        self.assertEqual((p["status"], p["exit_reason"]), ("closed", "stop"))
        market("RG2", 100)
        enter("RG2")
        self.assertEqual(len(orders("RG2")), 1, "no re-entry in the 30 minutes after a stop")
        self.assertRegex(self.reasons("RG2"), r"RG2 was stopped out \d+ min ago \(cooldown 30 min\)")
        config(cooldown_after_stop_min=0)
        enter("RG2")
        self.assertEqual(len(orders("RG2")), 2, "with the cooldown switched off the next signal is taken: " + self.reasons("RG2"))

    def test_a_manual_close_starts_no_cooldown(self):
        market("RG2B", 100)
        enter("RG2B"); close_all("RG2B"); enter("RG2B")
        self.assertEqual(len(orders("RG2B", status="filled")), 2, self.reasons())

    def test_max_concurrent(self):
        config(max_concurrent=2)
        for s in ("RG3A", "RG3B", "RG3C"):
            market(s, 100)
        run_brief([pick("RG3A", 100.5, 99.8, 101, score=95), pick("RG3B", 100.5, 99.8, 101, score=90), pick("RG3C", 101, 100.2, 103, score=85, setup="Opening range breakout")])
        self.assertEqual(len(positions("RG3A")), 1); self.assertEqual(len(positions("RG3B")), 1)
        self.assertEqual(orders("RG3C"), [], "the best two by score are taken, the third is over the limit")
        self.assertIn("2 positions and working orders open (limit 2)", self.reasons("RG3C"))
        # a working order counts like a position
        close_all("RG3A")
        market("RG3D", 100); market("RG3E", 100)
        run_brief([pick("RG3D", 101, 100.2, 103, setup="Opening range breakout")])
        self.assertEqual(orders("RG3D")[0]["status"], "open")
        enter("RG3E")
        self.assertEqual(orders("RG3E"), [], "one position and one working order already fill the two places")

    def test_max_trades_per_day(self):
        config(max_trades_per_day=2)
        for s in ("RG4A", "RG4B", "RG4C"):
            market(s, 100)
        run_brief([pick("RG4A", 100.5, 99.8, 101, score=95), pick("RG4B", 100.5, 99.8, 101, score=90), pick("RG4C", 100.5, 99.8, 101, score=85)])
        self.assertEqual(len(positions("RG4A")), 1); self.assertEqual(len(positions("RG4B")), 1)
        self.assertEqual(orders("RG4C"), [])
        self.assertIn("2 automatic entries today (limit 2)", self.reasons("RG4C"))
        # closing them does not give the entries back: the count is per day
        close_all("RG4A"); close_all("RG4B")
        enter("RG4C")
        self.assertEqual(orders("RG4C"), [])

    def test_account_limit_stricter_than_the_desk_limit(self):
        api("PUT", "/paper/settings", {"settings": {"auto_max_positions": 1}})
        market("RG4D", 100); market("RG4E", 100)
        run_brief([pick("RG4D", 100.5, 99.8, 101, score=95), pick("RG4E", 100.5, 99.8, 101, score=90)])
        self.assertEqual(len(positions("RG4D")), 1); self.assertEqual(orders("RG4E"), [], "a per-account setting may be stricter than the desk, never looser")

    def test_daily_loss_halt_stops_automatic_entries_but_not_manual_orders(self):
        market("RG5L", 100); market("RG5", 100); market("RG5M", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "RG5L", "side": "long", "type": "market", "qty": 200})
        self.assertEqual(s, 200, body)
        market("RG5L", 94)  # 200 shares down 6.00: -1,200, more than 1% of equity
        enter("RG5")
        self.assertEqual(orders("RG5"), [], "no new automatic entry after the daily loss limit")
        self.assertRegex(self.reasons("RG5"), r"daily loss halt: today is -1200(\.0+)? \(limit -1% of equity\)")
        self.assertEqual(positions("RG5L")[0]["status"], "open", "a halt stops new entries only: open positions are kept")
        # manual orders are still allowed
        s, body = api("POST", "/paper/orders", {"symbol": "RG5M", "side": "long", "type": "market", "qty": 10})
        self.assertEqual(s, 200, body); self.assertEqual(body["position"]["entry"], 100)
        # and the halt lifts when the loss is back inside the limit
        market("RG5L", 99.5); market("RG5B", 100)
        enter("RG5B")
        self.assertEqual(len(positions("RG5B")), 1, self.reasons("RG5B"))

    def test_weekly_loss_halt(self):
        config(daily_loss_halt_pct=0)
        market("RG6L", 100); market("RG6", 100)
        self.assertEqual(api("POST", "/paper/orders", {"symbol": "RG6L", "side": "long", "type": "market", "qty": 400})[0], 200)
        market("RG6L", 91)  # -3,600: more than 3% of equity this week
        enter("RG6")
        self.assertEqual(orders("RG6"), [])
        self.assertIn("weekly loss halt", self.reasons("RG6"))
        config(weekly_loss_halt_pct=0)
        market("RG6B", 100)
        enter("RG6B")
        self.assertEqual(len(positions("RG6B")), 1, "both halts switched off: " + self.reasons("RG6B"))

    def test_per_source_kill_switch(self):
        cfg = config(sources_off=["routine"])
        self.assertEqual(cfg["sources_off"], ["routine"])
        self.assertEqual({s["id"]: s["off"] for s in get("/config")["sources"]}["routine"], True)
        market("RG7", 100); market("RG7C", 100)
        enter("RG7")
        self.assertEqual(orders("RG7"), [])
        self.assertIn("Scan routines is switched off", self.reasons("RG7"))
        # the copy desk is another source and still trades
        run_brief([pick("RG7C", 100.5, 94, 120, setup="Pullback to the 50-day")], slot="winners")
        self.assertEqual(len(orders("RG7C")), 1, self.reasons("RG7C")); self.assertEqual(orders("RG7C")[0]["src"], "copy")
        # switching the copy desk off as well stops it; switching the routines back on lets them trade
        config(sources_off=["copy"])
        market("RG7D", 100); market("RG7E", 100)
        run_brief([pick("RG7D", 100.5, 94, 120, setup="Pullback to the 50-day")], slot="winners")
        self.assertEqual(orders("RG7D"), []); self.assertIn("Winners / copy desk is switched off", self.reasons("RG7D"))
        enter("RG7E")
        self.assertEqual(len(positions("RG7E")), 1)
        # a manual order is not a source that can be switched off
        config(sources_off=["routine", "copy", "chart_signal", "chart_plan", "deep", "strategy"])
        self.assertEqual(api("POST", "/paper/orders", {"symbol": "RG7", "side": "long", "type": "market", "qty": 5})[0], 200)

    def test_crypto_auto_trading_is_off_by_default(self):
        self.assertFalse(get("/config")["config"]["crypto_autotrade"])
        market("RGC-USD", 100)
        run_brief([pick("RGC-USD", 100.5, 99.8, 101)], slot="cryptoscan")
        self.assertEqual(orders("RGC-USD"), [])
        self.assertIn("crypto auto-trading is off", self.reasons("RGC-USD"))
        config(crypto_autotrade=True)
        run_brief([pick("RGC-USD", 100.5, 99.8, 101)], slot="cryptoscan")
        o = orders("RGC-USD")
        self.assertEqual(len(o), 1, "switched on in the config, the same plan is taken: " + self.reasons("RGC-USD"))
        self.assertAlmostEqual(o[0]["qty"] * 100.5, 0.20 * CASH, delta=0.2)  # crypto trades in fractions

    def test_kill_switch_stops_automatic_entries_and_flattens(self):
        market("RG8", 100); market("RG8B", 100)
        enter("RG8")
        s, body = api("POST", "/paper/kill", {"on": True})
        self.assertEqual((s, body["kill_switch"], body["closed"]), (200, True, 1))
        self.assertEqual(positions("RG8")[0]["status"], "closed")
        enter("RG8B")
        self.assertEqual(orders("RG8B"), []); self.assertIn("kill switch on", self.reasons("RG8B"))
        self.assertEqual(api("POST", "/paper/kill", {"on": False})[1]["kill_switch"], False)
        market("RG8C", 100)
        enter("RG8C")
        self.assertEqual(len(positions("RG8C")), 1, self.reasons("RG8C"))

    def test_limits_show_in_the_config_summary(self):
        config(max_trades_per_day=7, max_concurrent=3, max_entries_per_symbol_per_day=1, daily_loss_halt_pct=2)
        c = get("/config")
        self.assertEqual((c["effective"]["max_trades_per_day"], c["effective"]["max_concurrent"]), (7, 3))
        self.assertIn("at most 7 entries a day, 3 open at once, 1 per symbol", c["summary"])
        self.assertIn("-2% on the day", c["summary"])


if __name__ == "__main__":
    main()
