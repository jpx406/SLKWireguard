"""Order engine, end to end: how a scan pick becomes a paper order.

A finished scan brief is written straight into the local D1, the every-minute job is triggered, and the orders and
positions it produced are read back. Prices come from the mock feed: every symbol here is a $100 stock; unless a
test says otherwise its daily ATR(14) is 4.00, so the day-trade stop floor (0.35 x ATR) is 1.40.
"""
import unittest
from lib import *

ATR, FLOOR = 4.0, 1.4  # 0.35 x 4


class EntryTypes(DeskTest):
    def test_breakout_pick_is_placed_but_waits(self):
        market("OA1", 100)
        run_brief([pick("OA1", 101, 100.2, 103, setup="Opening range breakout")])
        o = orders("OA1")
        self.assertEqual(len(o), 1, self.reasons())
        o = o[0]
        self.assertEqual((o["status"], o["entry_type"], o["type"], o["price"], o["fill_price"]), ("open", "stop_on_close", "limit", 101, None))
        self.assertEqual((o["source"], o["src"], o["exit_mode"]), ("auto", "routine", "eod"))
        self.assertEqual(positions("OA1"), [], "a breakout is never bought before it breaks out")
        self.assertIn("waits for a 5-min close beyond 101", o["note"])
        # the stop is measured from the trigger (where this trade will really start), at least 0.35 x daily ATR away
        self.assertAlmostEqual(o["stop"], 101 - FLOOR, places=2)
        self.assertGreaterEqual(o["target"], 101 + 1.5 * FLOOR - 0.005)
        # another minute with the price still under the trigger: still waiting
        tick()
        self.assertEqual(orders("OA1")[0]["status"], "open")
        self.assertEqual(positions("OA1"), [])

    def test_breakout_fills_at_the_close_of_a_bar_that_closes_beyond_the_trigger(self):
        market("OA2", 100)
        run_brief([pick("OA2", 101, 100.2, 103, setup="Opening range breakout")])
        o = orders("OA2")[0]
        # trading THROUGH the trigger is not enough: highs at 101.5, closes back at 100.8
        set_prices({"OA2": daily(100, ATR) + flat(100.8, high=101.5, low=100.6)})
        rewind("paper_orders", o["id"], 15); tick()
        self.assertEqual(orders("OA2")[0]["status"], "open", "intrabar highs above the trigger do not fill a stop_on_close order")
        # now five-minute bars close at 101.30
        set_prices({"OA2": daily(100, ATR) + flat(101.3)})
        rewind("paper_orders", o["id"], 15); tick()
        o2 = orders("OA2")[0]
        self.assertEqual((o2["status"], o2["fill_price"]), ("filled", 101.3))
        p = positions("OA2")
        self.assertEqual(len(p), 1)
        self.assertEqual((p[0]["entry"], p[0]["qty"], p[0]["stop"], p[0]["status"]), (101.3, o["qty"], o["stop"], "open"))
        self.assertGreater(p[0]["entry"], 101, "never filled below its trigger")

    def test_a_close_far_past_the_trigger_is_not_chased(self):
        market("OA3", 100)
        run_brief([pick("OA3", 101, 100.2, 106, setup="Gap and go")])
        o = orders("OA3")[0]
        self.assertEqual(o["entry_type"], "stop_on_close")
        self.assertAlmostEqual(o["chase"], 0.3 * ATR, places=4)  # max_chase_atr 0.3 x daily ATR = 1.20
        set_prices({"OA3": daily(100, ATR) + flat(102.5)})  # 1.50 past the trigger
        rewind("paper_orders", o["id"], 15); tick()
        o2 = orders("OA3")[0]
        self.assertEqual(o2["status"], "open")
        self.assertEqual(positions("OA3"), [])
        self.assertIn("not chased", o2["reason"] or "")
        # the order keeps waiting, and a later, acceptable close fills it
        set_prices({"OA3": daily(100, ATR) + flat(101.9)})
        rewind("paper_orders", o["id"], 15); tick()
        self.assertEqual((orders("OA3")[0]["status"], orders("OA3")[0]["fill_price"]), ("filled", 101.9))

    def test_pullback_pick_with_entry_above_the_market_fills_at_the_market(self):
        market("OB1", 100)
        run_brief([pick("OB1", 100.5, 99.8, 101, setup="Pullback to VWAP")])
        o, p = orders("OB1"), positions("OB1")
        self.assertEqual(len(o), 1, self.reasons()); self.assertEqual(len(p), 1)
        self.assertEqual((o[0]["status"], o[0]["entry_type"], o[0]["price"], o[0]["fill_price"]), ("filled", "limit", 100.5, 100))
        self.assertEqual(p[0]["entry"], 100, "entry = the most to pay: the market is better, so it fills there")
        # the stop is at least 0.35 x daily ATR from the REAL starting price (100), not from the planned entry (100.5)
        self.assertLessEqual(p[0]["stop"], 100 - FLOOR + 1e-9)
        self.assertAlmostEqual(p[0]["stop"], 98.6, places=2)
        self.assertEqual(p[0]["init_stop"], p[0]["stop"])
        self.assertAlmostEqual(p[0]["target"], 100 + 1.5 * FLOOR, places=2)  # the planned 101 was under 1.5R
        self.assertIn("stop widened from 99.8 to 98.6", p[0]["note"])

    def test_no_setup_words_geometry_decides(self):
        market("OB2", 100); market("OB3", 100)
        run_brief([pick("OB2", 101, 99, 105, setup="Earnings catalyst", score=95), pick("OB3", 100, 98, 104, setup="Earnings catalyst", score=90)])
        self.assertEqual((orders("OB2")[0]["entry_type"], orders("OB2")[0]["status"]), ("stop_on_close", "open"), "a long trigger above the market can only be a breakout")
        self.assertEqual((orders("OB3")[0]["entry_type"], orders("OB3")[0]["status"]), ("limit", "filled"))

    def test_explicit_entry_type_wins(self):
        market("OB4", 100); market("OB5", 100)
        run_brief([pick("OB4", 101, 99, 105, setup="Opening range breakout", entry_type="limit", score=95), pick("OB5", 100, 98, 104, setup="Pullback to VWAP", entry_type="stop_on_close", score=90)])
        self.assertEqual((orders("OB4")[0]["entry_type"], orders("OB4")[0]["status"], orders("OB4")[0]["fill_price"]), ("limit", "filled", 100))
        self.assertEqual((orders("OB5")[0]["entry_type"], orders("OB5")[0]["status"]), ("stop_on_close", "open"))


class Sizing(DeskTest):
    def test_position_cap_binds_at_20_percent_of_equity(self):
        market("OC1", 100)
        run_brief([pick("OC1", 100.5, 99.8, 101)])
        p = positions("OC1")[0]
        # risk sizing alone would buy 1000 / 1.40 = 714 shares; the cap is 20% of 100,000 at the planned entry 100.50
        self.assertEqual(p["qty"], 199)
        self.assertLessEqual(p["qty"] * 100.5, 0.20 * CASH)
        self.assertGreater((p["qty"] + 1) * 100.5, 0.20 * CASH, "and it is the largest size the cap allows")
        self.assertGreaterEqual(p["qty"] * (p["entry"] - p["stop"]), 0.0025 * CASH, "still risks at least 0.25% of equity")

    def test_risk_percent_binds_when_the_stop_is_wide(self):
        market("OC2", 100)
        run_brief([pick("OC2", 100, 94, 112)])
        p = positions("OC2")[0]
        self.assertEqual((p["stop"], p["target"]), (94, 112), "a stop already beyond the floor is left where the plan put it")
        self.assertEqual(p["qty"], 166)  # 1% of 100,000 = 1,000 at risk; 6.00 a share
        risk = p["qty"] * (p["entry"] - p["stop"])
        self.assertLessEqual(risk, 0.01 * CASH); self.assertGreater(risk + 6, 0.01 * CASH)
        self.assertLess(p["qty"] * p["entry"], 0.20 * CASH)

    def test_risk_percent_follows_the_account_setting(self):
        self.assertEqual(api("PUT", "/paper/settings", {"settings": {"risk_pct": 0.5}})[0], 200)
        market("OC3", 100)
        run_brief([pick("OC3", 100, 94, 112)])
        self.assertEqual(positions("OC3")[0]["qty"], 83)  # 500 at risk / 6.00

    def test_account_cap_below_the_desk_cap_wins(self):
        self.assertEqual(api("PUT", "/paper/settings", {"settings": {"max_position_pct": 10}})[0], 200)
        market("OC4", 100)
        run_brief([pick("OC4", 100, 94, 112)])
        self.assertEqual(positions("OC4")[0]["qty"], 100)  # 10% of 100,000 / 100

    def test_desk_cap_can_be_lowered_in_the_config(self):
        config(max_notional_pct=10)
        market("OC5", 100)
        run_brief([pick("OC5", 100, 94, 112)])
        self.assertEqual(positions("OC5")[0]["qty"], 100)

    def test_trade_risking_under_a_quarter_percent_is_skipped(self):
        # daily ATR 2.00 -> floor 0.70; the 20% cap allows 200 shares -> 140 at risk, under 0.25% of 100,000 (250)
        market("OD1", 100, atr=2.0)
        run_brief([pick("OD1", 100, 99.8, 101)])
        self.assertEqual(orders("OD1"), []); self.assertEqual(positions("OD1"), [])
        log = risk_log("OD1")
        self.assertTrue(any(r["action"] == "skip" and "under 0.25% of equity" in r["reason"] for r in log), log)

    def test_the_same_plan_is_taken_when_the_minimum_is_lowered(self):
        config(risk_min_pct=0.1)
        market("OD2", 100, atr=2.0)
        run_brief([pick("OD2", 100, 99.8, 101)])
        p = positions("OD2")
        self.assertEqual(len(p), 1, self.reasons()); self.assertEqual(p[0]["qty"], 200); self.assertAlmostEqual(p[0]["stop"], 99.3, places=2)


class Idempotency(DeskTest):
    def test_a_handled_brief_is_not_traded_again(self):
        market("OE1", 100)
        run_brief([pick("OE1", 100.5, 99.8, 101)])
        tick(); tick()
        self.assertEqual(len(orders("OE1")), 1); self.assertEqual(len(positions("OE1")), 1)

    def test_same_brief_cannot_place_a_second_order_after_a_cancel(self):
        market("OE2", 100)
        bid = run_brief([pick("OE2", 101, 100.2, 103, setup="Opening range breakout")])
        o = orders("OE2")[0]
        self.assertEqual(o["client_id"], f"OE2:brief:{bid}:long")
        self.assertEqual(api("DELETE", f"/paper/orders/{o['id']}")[0], 200)
        self.assertEqual(orders("OE2")[0]["status"], "cancelled")
        rerun_brief(bid)  # the scan result is offered to the auto-trader a second time
        self.assertEqual(len(orders("OE2")), 1, "the brief's client id is accepted once")
        self.assertTrue(any(r["action"] == "duplicate" for r in risk_log("OE2")), risk_log())

    def test_same_brief_cannot_re_enter_after_the_position_was_closed(self):
        market("OE3", 100)
        bid = run_brief([pick("OE3", 100.5, 99.8, 101)])
        p = positions("OE3")[0]
        self.assertEqual(api("POST", f"/paper/positions/{p['id']}/close", {})[0], 200)
        rerun_brief(bid)
        self.assertEqual(len(orders("OE3")), 1); self.assertEqual(len(positions("OE3")), 1)
        self.assertEqual(positions("OE3")[0]["status"], "closed")

    def test_a_new_brief_for_the_same_symbol_is_a_new_signal(self):
        market("OE4", 100)
        bid = run_brief([pick("OE4", 101, 100.2, 103, setup="Opening range breakout")])
        api("DELETE", f"/paper/orders/{orders('OE4')[0]['id']}")
        bid2 = run_brief([pick("OE4", 101, 100.2, 103, setup="Opening range breakout")])
        self.assertNotEqual(bid, bid2)
        self.assertEqual([o["status"] for o in orders("OE4")], ["cancelled", "open"])

    def test_a_symbol_with_a_working_order_is_not_ordered_twice(self):
        market("OE5", 100)
        run_brief([pick("OE5", 101, 100.2, 103, setup="Opening range breakout")])
        run_brief([pick("OE5", 101, 100.2, 103, setup="Opening range breakout")])
        self.assertEqual(len(orders("OE5")), 1)


class ScheduledJob(DeskTest):
    def test_auto_trades_without_an_agent_id(self):
        st = get("/status")
        self.assertFalse(st["agent_ready"], "AGENT_ID is not set in the local config")
        self.assertFalse(st["market"]["alpaca_keys"], "no broker keys: nothing here can reach a real account")
        self.assertFalse(get("/config")["config"].get("broker_mirror", False), "the broker mirror is off by default")
        market("OF1", 100)
        bid = run_brief([pick("OF1", 100.5, 99.8, 101)])
        self.assertEqual(one("SELECT auto_done FROM briefs WHERE id = ?", (bid,))["auto_done"], 1)
        self.assertEqual(len(positions("OF1")), 1, "a finished brief is auto-traded even though the Claude agent is not configured")

    def test_briefs_of_another_day_or_not_finished_are_ignored(self):
        market("OF2", 100); market("OF3", 100)
        brief([pick("OF2", 100.5, 99.8, 101)], day="2026-01-05")
        bid = brief([pick("OF3", 100.5, 99.8, 101)])
        sql("UPDATE briefs SET status = 'running' WHERE id = ?", (bid,))
        tick(); tick()
        self.assertEqual(orders("OF2"), []); self.assertEqual(orders("OF3"), [])

    def test_auto_trade_off_or_score_too_low_places_nothing(self):
        market("OF4", 100); market("OF5", 100)
        run_brief([pick("OF4", 100.5, 99.8, 101, score=69)])
        self.assertEqual(orders("OF4"), [], "under the account's minimum score of 70")
        api("PUT", "/paper/settings", {"settings": {"auto_trade": False}})
        run_brief([pick("OF5", 100.5, 99.8, 101, score=95)])
        self.assertEqual(orders("OF5"), [])

    def test_stale_prices_place_nothing(self):
        # the newest bar is 40 minutes old while the market is open: the data is stale, so no automatic entry
        set_prices({"OF6": daily(100, ATR) + flat(100, n=10, first=40)})
        run_brief([pick("OF6", 100.5, 99.8, 101)])
        self.assertEqual(positions("OF6"), [])
        self.assertEqual(orders("OF6"), [], self.reasons())
        self.assertIn("stale data", self.reasons("OF6"))


if __name__ == "__main__":
    main()
