"""Adding paper money keeps the portfolio and does not read as profit."""
import unittest
from lib import DeskTest, api, clean


class Deposit(DeskTest):
    def setUp(self):
        clean()

    def test_deposit_keeps_positions_and_pnl(self):
        s, _ = api("POST", "/paper/orders", {"symbol": "AAPL", "side": "buy", "qty": 1, "type": "market"})
        self.assertEqual(s, 200)
        _, before = api("GET", "/paper")
        s, after = api("POST", "/paper/deposit", {"amount": 5000})
        self.assertEqual(s, 200)
        a0, a1 = before["account"], after["account"]
        self.assertAlmostEqual(a1["cash"], a0["cash"] + 5000, places=2)
        self.assertAlmostEqual(a1["starting_cash"], a0["starting_cash"] + 5000, places=2)
        self.assertAlmostEqual(a1["total_pnl"], a0["total_pnl"], delta=1.0)
        self.assertEqual(len(after["positions"]) + len(after["orders"]), len(before["positions"]) + len(before["orders"]))

    def test_bad_amounts_are_refused(self):
        for amt in (0, -100, "x", 1e12):
            s, _ = api("POST", "/paper/deposit", {"amount": amt})
            self.assertEqual(s, 400)


if __name__ == "__main__":
    unittest.main()
