"""Copy-desk swing trades, manual orders, stop slippage and the scale-out exit, end to end.

Every symbol is a $100 stock with a daily ATR of 4.00: the day-trade stop floor is 1.40, the copy-desk stop 1.5 x ATR = 6.00.
"""
from lib import *



def auto_position(symbol, **kw):
    """An automatic day trade: 199 shares at 100.00, stop 98.60 (R = 1.40), target 102.10."""
    market(symbol, 100)
    run_brief([pick(symbol, 100.5, 99.8, 101)], **kw)
    p = positions(symbol)
    assert len(p) == 1 and p[0]["entry"] == 100 and abs(p[0]["stop"] - 98.6) < 1e-6, p
    return p[0]


def run_bars(symbol, pos, bars):
    """Let these one-minute bars happen after the position was opened, then run the engine."""
    set_prices({symbol: daily(100, 4) + bars})
    rewind("paper_positions", pos["id"], 30)
    tick()
    return positions(symbol)[0]


class CopyDesk(DeskTest):
    def test_winners_slot_pick_becomes_a_swing_trade(self):
        market("XC1", 100)
        run_brief([pick("XC1", 100, 97, 106, setup="Insider cluster buy", horizon="day")], slot="winners")
        o = orders("XC1")
        self.assertEqual(len(o), 1, self.reasons()); o = o[0]
        self.assertEqual((o["exit_mode"], o["hold_days"], o["src"]), ("hold", 10, "copy"))
        self.assertEqual(o["entry_type"], "stop_on_close", "the copy desk waits for a close beyond the entry")
        self.assertAlmostEqual(o["stop"], 100 - 1.5 * 4, places=2)       # copy_stop_atr 1.5 x daily ATR
        self.assertAlmostEqual(o["target"], 100 + 3 * 6, places=2)       # copy_min_rr 3
        self.assertEqual(o["qty"], 166)                                   # 1,000 at risk / 6.00

    def test_insider_source_in_any_scan_becomes_a_swing_trade(self):
        market("XC2", 100)
        run_brief([pick("XC2", 100.5, 97, 106, setup="Pullback to the 50-day", horizon="day", sources=[{"type": "insider", "who": "CEO", "action": "buy"}])], slot="open")
        p = positions("XC2")
        self.assertEqual(len(p), 1, self.reasons()); p = p[0]
        self.assertEqual((p["exit_mode"], p["hold_days"], p["src"], p["entry"]), ("hold", 10, "copy", 100))
        self.assertAlmostEqual(p["stop"], 94, places=2); self.assertAlmostEqual(p["target"], 118, places=2)

    def test_ordinary_pick_stays_a_day_trade(self):
        p = auto_position("XC3")
        self.assertEqual((p["exit_mode"], p["hold_days"], p["src"]), ("eod", None, "routine"))

    def test_other_followed_sources_count_too(self):
        for i, kind in enumerate(["congress", "fund", "13f"]):
            market(f"XC4{i}", 100)
        run_brief([pick(f"XC4{i}", 100.5, 97, 106, score=95 - i, sources=[{"type": kind}]) for i, kind in enumerate(["congress", "fund", "13f"])])
        for i in range(3):
            self.assertEqual((positions(f"XC4{i}")[0]["exit_mode"], positions(f"XC4{i}")[0]["hold_days"]), ("hold", 10), self.reasons())
        market("XC5", 100)
        run_brief([pick("XC5", 100.5, 99.8, 101, sources=[{"type": "social"}])])
        self.assertEqual(positions("XC5")[0]["exit_mode"], "eod", "crowd interest is not a copy-desk source")

    def test_copy_desk_settings_come_from_the_config(self):
        config(copy_hold_days=5, copy_stop_atr=2, copy_min_rr=4)
        market("XC6", 100)
        run_brief([pick("XC6", 100.5, 97, 106)], slot="winners")
        p = positions("XC6")[0]
        self.assertEqual(p["hold_days"], 5); self.assertAlmostEqual(p["stop"], 92, places=2); self.assertAlmostEqual(p["target"], 132, places=2)

    def test_swing_trade_is_not_scaled_out(self):
        market("XC7", 100)
        run_brief([pick("XC7", 100.5, 97, 106)], slot="winners")
        p = positions("XC7")[0]
        p2 = run_bars("XC7", p, flat(107))  # +1R is 106: a day trade would sell half here
        self.assertEqual((p2["status"], p2["qty"], p2["scaled"], p2["stop"]), ("open", p["qty"], 0, p["stop"]))


class ManualOrders(DeskTest):
    def test_limit_above_the_market_fills_now_at_the_market(self):
        market("XM1", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "XM1", "side": "long", "type": "limit", "price": 105, "qty": 10, "stop": 98, "target": 110})
        self.assertEqual(s, 200, body)
        self.assertEqual((body["order"]["status"], body["order"]["fill_price"], body["position"]["entry"]), ("filled", 100, 100))
        o = orders("XM1")[0]
        self.assertEqual((o["source"], o["src"], o["entry_type"], o["client_id"]), ("manual", "manual", "limit", None))
        self.assertEqual(get("/paper")["account"]["cash"], CASH - 1000)

    def test_limit_below_the_market_waits_for_the_price(self):
        market("XM2", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "XM2", "side": "long", "type": "limit", "price": 95, "qty": 10})
        self.assertEqual(s, 200, body); self.assertNotIn("position", body); self.assertEqual(body["order"]["status"], "open")
        tick()
        self.assertEqual(orders("XM2")[0]["status"], "open")
        set_prices({"XM2": daily(100, 4) + flat(96, open_=97, high=97, low=94.5)})
        rewind("paper_orders", orders("XM2")[0]["id"], 15)
        get("/paper")  # opening the page runs the engine for this account
        o = orders("XM2")[0]
        self.assertEqual((o["status"], o["fill_price"]), ("filled", 95), "filled at its own price, not at the bar's low")

    def test_stop_entry_type_is_ignored_for_manual_orders(self):
        # "stop" exists for the automatic paths only: by hand, the entry is always the most to pay
        market("XM3", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "XM3", "side": "long", "type": "stop", "price": 105, "qty": 10, "entry_type": "stop_on_close"})
        self.assertEqual(s, 200, body); self.assertEqual(body["position"]["entry"], 100); self.assertEqual(orders("XM3")[0]["entry_type"], "limit")

    def test_manual_orders_are_not_gated(self):
        config(max_trades_per_day=1, max_concurrent=1, max_entries_per_symbol_per_day=1, sources_off=["routine", "copy", "deep"])
        market("XM4", 100)
        for i in range(3):
            s, body = api("POST", "/paper/orders", {"symbol": "XM4", "side": "long", "type": "market", "qty": 5})
            self.assertEqual(s, 200, body)
        self.assertEqual(len(positions("XM4", status="open")), 3)
        self.assertEqual(risk_log("XM4"), [])
        # no size cap or minimum risk either: 30% of the account in one position
        s, body = api("POST", "/paper/orders", {"symbol": "XM4", "side": "long", "type": "market", "amount_usd": 30000})
        self.assertEqual(s, 200, body); self.assertEqual(body["position"]["qty"], 300)

    def test_manual_order_validation(self):
        market("XM5", 100)
        for bad, why in [({"symbol": "XM5", "type": "market", "qty": 0}, "at least 1 share"), ({"symbol": "XM5", "type": "limit", "qty": 1}, "need an entry price"),
                         ({"symbol": "XM5", "type": "market", "qty": 1, "stop": 101}, "Stop-loss must be below"), ({"symbol": "XM5", "type": "market", "qty": 1, "target": 99}, "Take-profit must be above"),
                         ({"symbol": "XM5", "type": "market", "qty": 5000}, "Not enough paper cash"), ({"symbol": "bad symbol!", "type": "market", "qty": 1}, "Bad symbol")]:
            s, body = api("POST", "/paper/orders", bad)
            self.assertEqual(s, 400, bad); self.assertIn(why, body["detail"])
        self.assertEqual(orders("XM5"), [])

    def test_manual_stop_fills_at_its_price_without_slippage(self):
        market("XM6", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "XM6", "side": "long", "type": "market", "qty": 100, "stop": 98.6})
        self.assertEqual(s, 200, body)
        p = run_bars("XM6", body["position"], flat(99, open_=100, high=100, low=98))
        self.assertEqual((p["status"], p["exit_reason"], p["exit"]), ("closed", "stop", 98.6))
        self.assertAlmostEqual(p["pnl"], -140, places=2)


class StopsAndScaleOut(DeskTest):
    def test_automatic_stop_fills_slightly_worse_than_its_price(self):
        p = auto_position("XS1")
        p = run_bars("XS1", p, flat(99, open_=100, high=100, low=98))
        self.assertEqual((p["status"], p["exit_reason"]), ("closed", "stop"))
        self.assertEqual(p["exit"], round(98.6 * (1 - 0.05 / 100), 2))  # 98.55: 0.05% worse than 98.60
        self.assertLess(p["exit"], 98.6)
        self.assertAlmostEqual(p["pnl"], round((98.55 - 100) * 199, 2), places=2)
        self.assertEqual(get("/paper")["account"]["cash"], round(CASH + p["pnl"], 2))

    def test_slippage_comes_from_the_config(self):
        config(stop_slippage_pct=0.5)
        p = run_bars("XS2", auto_position("XS2"), flat(99, open_=100, high=100, low=98))
        self.assertEqual(p["exit"], round(98.6 * (1 - 0.5 / 100), 2))  # 98.11
        config(stop_slippage_pct=0)
        p = run_bars("XS2B", auto_position("XS2B"), flat(99, open_=100, high=100, low=98))
        self.assertEqual(p["exit"], 98.6)

    def test_gap_through_the_stop_fills_at_the_open_less_slippage(self):
        p = run_bars("XS3", auto_position("XS3"), flat(98, high=98.2, low=97.5))  # opens at 98.00, under the stop
        self.assertEqual((p["status"], p["exit_reason"]), ("closed", "stop"))
        self.assertEqual(p["exit"], round(98 * (1 - 0.05 / 100), 2))  # 97.95

    def test_stop_and_target_in_the_same_bar_counts_as_the_stop(self):
        p = run_bars("XS4", auto_position("XS4"), flat(100, high=103, low=98))
        self.assertEqual(p["exit_reason"], "stop")

    def test_scale_out_sells_half_at_1R_and_moves_the_stop_to_break_even(self):
        config(exit_model="scale")
        p0 = auto_position("XS5")
        cash0 = get("/paper")["account"]["cash"]
        self.assertGreater(p0["target"], 100 + 1.4, "the target is beyond +1R, so there is room to scale")
        p = run_bars("XS5", p0, flat(101.5))  # +1R is 101.40
        self.assertEqual((p["status"], p["scaled"]), ("open", 1))
        self.assertEqual(p["qty"], 100); self.assertEqual(p["qty0"], 199)      # half of 199 is 99 sold, 100 kept
        self.assertAlmostEqual(p["realized"], 99 * 1.4, places=2)                # sold at +1R = 101.40
        self.assertIn("half off at +1R (101.4); the stop is now at break-even or better", p["note"])
        self.assertEqual(p["init_stop"], 98.6, "the starting stop is remembered for R")
        # break-even is the floor; from there the stop trails the best price by ATR / 11
        self.assertGreaterEqual(p["stop"], p["entry"])
        self.assertEqual(p["stop"], round(max(100, 101.5 - p0["trail"]), 2))
        self.assertAlmostEqual(get("/paper")["account"]["cash"], cash0 + 99 * 100 + 99 * 1.4, places=2)
        # the half that is left cannot lose: the price falls all the way back under the entry
        p = run_bars("XS5", p, flat(99.5))
        self.assertEqual(p["status"], "closed"); self.assertRegex(p["exit_reason"], r"^stop \((trailing|break-even)\)$")
        self.assertGreater(p["pnl"], 99 * 1.4 - 100 * 0.6, "the trade ends with a profit")
        tl = get("/tradelog")["trades"]
        row = [t for t in tl if t["symbol"] == "XS5"][0]
        self.assertEqual(row["qty"], 199); self.assertGreater(row["r"], 0)

    def test_scale_out_happens_once(self):
        p0 = auto_position("XS6")
        p = run_bars("XS6", p0, flat(101.5))
        p = run_bars("XS6", p, flat(101.6))
        self.assertEqual((p["qty"], p["scaled"], p["status"]), (100, 1, "open"))
        self.assertAlmostEqual(p["realized"], 99 * 1.4, places=2)
        self.assertEqual(p["stop"], round(101.6 - p0["trail"], 2), "the stop only trails upwards")
        p = run_bars("XS6", p, flat(101.55))
        self.assertEqual(p["stop"], round(101.6 - p0["trail"], 2))

    def test_no_scale_out_before_1R(self):
        p = run_bars("XS7", auto_position("XS7"), flat(101.3))
        self.assertEqual((p["qty"], p["scaled"], p["stop"], p["status"]), (199, 0, 98.6, "open"))

    def test_fixed_exit_model_does_not_scale(self):
        config(exit_model="fixed")
        p = run_bars("XS8", auto_position("XS8"), flat(101.5))
        self.assertEqual((p["qty"], p["scaled"], p["stop"], p["status"]), (199, 0, 98.6, "open"))
        p = run_bars("XS8", p, flat(102.5))
        self.assertEqual((p["status"], p["exit_reason"], p["exit"]), ("closed", "target", 102.5))  # the bar opened beyond 102.10

    def test_manual_positions_are_not_scaled(self):
        market("XS9", 100)
        s, body = api("POST", "/paper/orders", {"symbol": "XS9", "side": "long", "type": "market", "qty": 100, "stop": 98.6, "target": 105})
        self.assertEqual(s, 200, body)
        p = run_bars("XS9", body["position"], flat(101.5))
        self.assertEqual((p["qty"], p["scaled"], p["stop"]), (100, 0, 98.6))

    def test_target_closes_the_trade(self):
        config(exit_model="fixed")
        p = run_bars("XS10", auto_position("XS10"), flat(101.8, open_=101.6, high=102.3, low=101.5))
        self.assertEqual((p["status"], p["exit_reason"], p["exit"]), ("closed", "target", 102.1))


if __name__ == "__main__":
    main()
