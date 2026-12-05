// src/learn.ts: every plan is replayed on the bars that came after it, with the same three entry types the order
// engine has; plus the rank correlation behind the score gate and the candle-signal backtest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, rng, nyTime, near } from "./lib/bundle.mjs";
const L = await load("learn");
const { replay, resolveEntry, spearman, backtestSignals, dailyAtrOfBars, wilsonLow, expectancy, groupBy, scoreGateFrom, scoreTable, setupKind, scoreBucket, walkSignalExit } = L;

const DAY = "2026-03-10", T0 = nyTime(DAY, "10:00"), LATER = T0 + 3 * 86400, B = 300;
/** Five-minute bars from 10:00 New York to the close, flat at `px` except where `over` says otherwise. */
const session = (px, over = {}, n = 72) => Array.from({ length: n }, (_, i) => ({ time: T0 + i * B, open: px, high: px + 0.3, low: px - 0.3, close: px, volume: 1000, ...(over[i] || {}) }));
const plan = (o = {}) => ({ side: "long", horizon: "day", entry: 101, stop: 100, target: 103, created_at: T0, day: DAY, symbol: "TEST", entry_type: "auto", ...o });

test("replay: a long above the market ('auto') that is never reached ends as no_trigger", () => {
  // The price trades THROUGH 101 intrabar but no five-minute bar closes above it.
  const r = replay(plan(), session(100.5, { 5: { high: 101.5 }, 20: { high: 101.2 } }), LATER);
  assert.deepEqual(r, { status: "no_trigger" });
});
test("replay: 'auto' above the market fills at the CLOSE of the first bar that closes beyond the trigger", () => {
  const r = replay(plan(), session(100.5, { 3: { close: 101.2, high: 101.3 } }), LATER);
  assert.equal(r.fill, 101.2); assert.equal(r.triggered_at, T0 + 3 * B);
  assert.notEqual(r.fill, 101, "not at the trigger price");
});
test("replay: a close far past the trigger is not chased", () => {
  // risk 1.00 -> the most that is chased is 0.60 past the trigger
  assert.deepEqual(replay(plan(), session(100.5, { 3: { close: 102, high: 102.1 } }), LATER), { status: "no_trigger" });
  const ok = replay(plan(), session(100.5, { 3: { close: 101.6, high: 101.7 } }), LATER);
  assert.equal(ok.fill, 101.6, "exactly at the limit still fills");
  // the first close is too far, a later one is acceptable: it fills on the later one
  const later = replay(plan(), session(100.5, { 3: { close: 102, high: 102.1 }, 6: { close: 101.3, high: 101.4 } }), LATER);
  assert.equal(later.fill, 101.3); assert.equal(later.triggered_at, T0 + 6 * B);
});
test("replay: a stop exit is slightly worse than the stop price (slippage)", () => {
  const bars = session(100.5, { 3: { close: 101.2, high: 101.3 }, 4: { open: 101.2, high: 101.4, low: 101.0, close: 101.2 }, 5: { open: 101, high: 101.1, low: 99.5, close: 99.8 } });
  const r = replay(plan(), bars, LATER);
  assert.equal(r.status, "loss"); assert.equal(r.exit_at, T0 + 5 * B);
  assert.ok(r.exit_price < 100, "worse than the stop"); assert.ok(near(r.exit_price, 100 * (1 - 0.0005)));
  assert.equal(r.r_result, -1.25, "the loss is measured from the real fill (101.2), in units of the planned risk");
  assert.equal(r.mfe_r, 0.2); assert.ok(r.mae_r <= -1.25);
});
test("replay: a gap through the stop exits at the open, not at the stop", () => {
  const bars = session(100.5, { 3: { close: 101.2, high: 101.3 }, 4: { open: 99, high: 99.2, low: 98.8, close: 99 } });
  const r = replay(plan(), bars, LATER);
  assert.equal(r.status, "loss"); assert.ok(near(r.exit_price, 99 * (1 - 0.0005)));
});
test("replay: the fill bar itself cannot stop out a stop_on_close entry", () => {
  // bar 3 dips under the stop before closing above the trigger: the entry happens at its close, so its low is history
  const r = replay(plan(), session(100.5, { 3: { low: 99.9, close: 101.2, high: 101.3 }, 4: { open: 101.2, high: 101.3, low: 101.1, close: 101.2 } }, 5), T0 + 6 * B);
  assert.equal(r.status, "open"); assert.equal(r.fill, 101.2);
});
test("replay: a target is a win; stop and target in one bar count as the stop", () => {
  const win = replay(plan(), session(100.5, { 3: { close: 101.2, high: 101.3 }, 4: { open: 101.2, high: 103.4, low: 101.1, close: 103.2 } }), LATER);
  assert.equal(win.status, "win"); assert.equal(win.exit_price, 103); assert.equal(win.r_result, 1.8);
  const both = replay(plan(), session(100.5, { 3: { close: 101.2, high: 101.3 }, 4: { open: 101.2, high: 103.4, low: 99.9, close: 103.2 } }), LATER);
  assert.equal(both.status, "loss");
});
test("replay: a day plan that hits neither level is closed at the session close", () => {
  const r = replay(plan(), session(100.5, { 3: { close: 101.2, high: 101.3 }, ...Object.fromEntries(Array.from({ length: 68 }, (_, k) => [k + 4, { open: 101.5, high: 101.8, low: 101.2, close: 101.5 }])) }), LATER);
  assert.equal(r.status, "timed"); assert.equal(r.exit_at, nyTime(DAY, "15:55")); assert.equal(r.exit_price, 101.5); assert.equal(r.r_result, 0.3);
});
test("replay: 'limit' is the most to pay: it fills when the price comes down to it, at the open if that is better", () => {
  const r = replay(plan({ entry_type: "limit", entry: 100.4, stop: 99.4, target: 102.4 }), session(100.5), LATER);
  assert.equal(r.fill, 100.4); assert.equal(r.triggered_at, T0);
  const better = replay(plan({ entry_type: "limit", entry: 101, stop: 100, target: 103 }), session(100.5), LATER);
  assert.equal(better.fill, 100.5, "the market is already under the entry: filled at the open");
  const never = replay(plan({ entry_type: "limit", entry: 99, stop: 98, target: 101 }), session(100.5), LATER);
  assert.equal(never.status, "no_trigger");
});
test("replay: 'auto' at or below the market is a limit", () => {
  const r = replay(plan({ entry: 100.5 }), session(100.5), LATER);
  assert.equal(r.fill, 100.5); assert.equal(r.triggered_at, T0);
  assert.equal(resolveEntry({ side: "long", entry: 101, entry_type: "auto" }, { open: 100 }), "stop_on_close");
  assert.equal(resolveEntry({ side: "long", entry: 100, entry_type: "auto" }, { open: 100 }), "limit");
  assert.equal(resolveEntry({ side: "short", entry: 99, entry_type: null }, { open: 100 }), "stop_on_close");
  assert.equal(resolveEntry({ side: "long", entry: 101, entry_type: "limit" }, { open: 100 }), "limit");
  assert.equal(resolveEntry({ side: "long", entry: 101 }), "limit", "no bar yet");
});
test("replay: 'stop' fills as the price trades through the trigger, at the trigger", () => {
  const r = replay(plan({ entry_type: "stop" }), session(100.5, { 5: { high: 101.5 } }), LATER);
  assert.equal(r.fill, 101); assert.equal(r.triggered_at, T0 + 5 * B);
  const gap = replay(plan({ entry_type: "stop" }), session(100.5, { 5: { open: 102, high: 102.2, low: 101.9, close: 102 } }), LATER);
  assert.equal(gap.status, "no_trigger", "gapped past the trigger by more than the chase limit");
});
test("replay: shorts mirror longs", () => {
  const p = plan({ side: "short", entry: 100, stop: 101, target: 98 });
  assert.deepEqual(replay(p, session(100.5, { 5: { low: 99.5 } }), LATER), { status: "no_trigger" });
  const r = replay(p, session(100.5, { 3: { close: 99.8, low: 99.7 }, 4: { open: 99.8, high: 101.2, low: 99.7, close: 101 } }), LATER);
  assert.equal(r.fill, 99.8); assert.equal(r.status, "loss"); assert.ok(r.exit_price > 101); assert.ok(near(r.exit_price, 101 * 1.0005));
});
test("replay: nothing to judge yet is 'pending'; a plan with no risk is 'expired'", () => {
  assert.equal(replay(plan(), session(100.5, {}, 3), T0 + 20 * 60).status, "pending");
  assert.equal(replay(plan(), [], T0 + 60).status, "pending");
  assert.equal(replay(plan(), [], LATER).status, "no_trigger");
  assert.equal(replay(plan({ stop: 101 }), session(100.5), LATER).status, "expired");
});
test("replay is causal: bars after `now`, and bars before the plan, are not used", () => {
  const bars = session(100.5, { 3: { close: 101.2, high: 101.3 }, 10: { open: 101, high: 101.1, low: 99.5, close: 99.8 } });
  const early = replay(plan(), bars, T0 + 8 * B);
  assert.equal(early.status, "open"); assert.equal(early.fill, 101.2);
  const before = [{ time: T0 - B, open: 101.5, high: 101.6, low: 101.4, close: 101.5, volume: 1 }, ...session(100.5)];
  assert.equal(replay(plan(), before, LATER).status, "no_trigger", "a close above the trigger BEFORE the plan existed does not fill it");
});
test("replay: a swing plan has three sessions to trigger", () => {
  const d2 = "2026-03-11", bars = [...session(100.5), ...Array.from({ length: 78 }, (_, i) => ({ time: nyTime(d2, "09:30") + i * B, open: 100.5, high: 100.8, low: 100.2, close: i === 2 ? 101.2 : 100.5, volume: 1 }))];
  const sw = replay(plan({ horizon: "swing" }), bars, LATER);
  assert.equal(sw.fill, 101.2); assert.equal(sw.triggered_at, nyTime(d2, "09:30") + 2 * B);
  assert.equal(replay(plan({ horizon: "day" }), bars, LATER).status, "no_trigger", "the same plan as a day trade ends with its own session");
});

test("spearman: perfect, inverse, ties, and the cases with no answer", () => {
  assert.ok(near(spearman([1, 2, 3, 4, 5], [10, 20, 30, 40, 50]), 1));
  assert.ok(near(spearman([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]), -1));
  assert.ok(near(spearman([1, 2, 3, 4, 5], [1, 8, 27, 64, 125]), 1), "any increasing relation is 1");
  assert.ok(near(spearman([1, 2, 3, 4, 5, 6], [2, 1, 4, 3, 6, 5]), 1 - (6 * 6) / (6 * 35)));
  assert.ok(near(spearman([1, 2, 2, 3], [1, 2, 3, 4]), 0.9486832980505138), "ties share their average rank");
  assert.equal(spearman([1, 2], [1, 2]), null); assert.equal(spearman([], []), null);
  assert.equal(spearman([1, 1, 1, 1], [1, 2, 3, 4]), null, "no spread");
  assert.ok(near(spearman([1, 2, 3, 4], [4, 3, 2]), -1), "the shorter list decides the length");
  const g = rng(2), x = Array.from({ length: 400 }, () => g.n()), y = Array.from({ length: 400 }, () => g.n());
  assert.ok(Math.abs(spearman(x, y)) < 0.15, "independent series are near zero");
});
test("scoreGateFrom: the score threshold is used only while the score ranks trades", () => {
  const g = rng(9);
  const few = scoreGateFrom(Array.from({ length: 29 }, (_, i) => ({ score: 50 + i, r: -i })));
  assert.equal(few.use_score, true, "under 30 scored plans: unchanged"); assert.equal(few.n, 29);
  const none = scoreGateFrom(Array.from({ length: 100 }, (_, i) => ({ score: 50 + (i % 50), r: g.n() })));
  assert.equal(none.use_score, false); assert.ok(none.spearman < 0.1);
  const inverse = scoreGateFrom(Array.from({ length: 60 }, (_, i) => ({ score: 40 + i, r: -i / 10 })));
  assert.equal(inverse.use_score, false); assert.equal(inverse.spearman, -1);
  const good = scoreGateFrom(Array.from({ length: 60 }, (_, i) => ({ score: 40 + i, r: i / 10 + 0.5 * g.n() })));
  assert.equal(good.use_score, true); assert.ok(good.spearman > 0.5);
  const flat = scoreGateFrom(Array.from({ length: 40 }, (_, i) => ({ score: 70, r: g.n() })));
  assert.equal(flat.use_score, false, "every plan has the same score: nothing to rank"); assert.equal(flat.spearman, null);
  assert.equal(scoreTable(Array.from({ length: 49 }, (_, i) => ({ score: 50 + i, r: 0 }))).kind, "band");
  const dec = scoreTable(Array.from({ length: 100 }, (_, i) => ({ score: i, r: i })));
  assert.equal(dec.kind, "decile"); assert.equal(dec.bins.length, 10); assert.equal(dec.bins.reduce((a, b) => a + b.n, 0), 100);
});
test("statistics helpers: wilsonLow, expectancy, groupBy, setupKind, scoreBucket", () => {
  assert.equal(wilsonLow(0, 0), 0); assert.ok(wilsonLow(5, 5) < 0.6, "5 of 5 cannot claim 100%"); assert.ok(wilsonLow(90, 100) > 0.8 && wilsonLow(90, 100) < 0.9);
  assert.deepEqual(expectancy([]), { n: 0, mean: null, se: null, low: null, high: null });
  assert.equal(expectancy([1]).se, null);
  const e = expectancy([1, -1, 1, -1]); assert.equal(e.mean, 0); assert.ok(near(e.se, Math.sqrt(4 / 3 / 4))); assert.ok(near(e.high, 1.96 * e.se));
  const o = (slot, status, r) => ({ slot, status, r_result: r });
  const gs = groupBy([o("a", "win", 2), o("a", "loss", -1), o("a", "no_trigger", null), o("a", "open", 0.4), o("b", "loss", -1)], (x) => x.slot);
  const a = gs.find((x) => x.key === "a"), b = gs.find((x) => x.key === "b");
  assert.equal(a.n, 2); assert.equal(a.total, 4); assert.equal(a.no_trigger, 1); assert.equal(a.sum_r, 1); assert.equal(a.avg_r, 0.5); assert.equal(a.win_rate, 50); assert.equal(a.profit_factor, 2);
  assert.equal(b.n, 1); assert.equal(b.r_high, null, "one trade has no range"); assert.equal(gs[0].key, "a", "best expectancy first");
  assert.equal(setupKind("Opening range breakout"), "gap / ORB"); assert.equal(setupKind("Bull flag breakout"), "breakout"); assert.equal(setupKind("Pullback to the 20 EMA"), "pullback");
  assert.equal(setupKind("Hammer reversal"), "reversal"); assert.equal(setupKind(null), "other"); assert.equal(setupKind("something else"), "other");
  assert.deepEqual([null, 59, 60, 69, 70, 79, 80, 100].map(scoreBucket), ["no score", "under 60", "60-69", "60-69", "70-79", "70-79", "80-100", "80-100"]);
});

// ---- candle-signal backtest on synthetic five-minute bars (45 sessions of a random walk)
function fiveMinuteBars(seed = 7, sessions = 45) {
  const g = rng(seed), bars = []; let p = 100, d = new Date(Date.UTC(2026, 0, 5)), n = 0;
  while (n < sessions) {
    const iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() % 6 !== 0) {
      const open = nyTime(iso, "09:30");
      for (let i = 0; i < 78; i++) { const o = p, c = p * (1 + 0.0018 * g.n()); bars.push({ time: open + i * 300, open: o, high: Math.max(o, c) * (1 + 0.0007 * g.u()), low: Math.min(o, c) * (1 - 0.0007 * g.u()), close: c, volume: 1000 + Math.floor(5000 * g.u()) }); p = c; }
      p *= 1 + 0.004 * g.n(); n++;
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return bars;
}
const BARS = fiveMinuteBars(), IDX = new Map(BARS.map((b, i) => [b.time, i])), DATR = dailyAtrOfBars(BARS);
const riskOf = (t) => Math.abs(t.entry - t.stop);
test("backtestSignals with the stop floor: every stop is at least 0.35 x daily ATR away and the target is 1.5R", () => {
  const bt = backtestSignals(BARS);
  assert.ok(bt.trades.length >= 30, `enough trades to judge (${bt.trades.length})`);
  for (const t of bt.trades) {
    const atr = DATR[IDX.get(t.time)];
    if (atr === null) { assert.ok(IDX.get(t.time) < 16, "only the first bars have no ATR yet"); continue; }
    assert.ok(riskOf(t) >= 0.35 * atr - 0.011, `stop ${riskOf(t)} vs floor ${0.35 * atr}`);
    assert.ok(Math.abs(Math.abs(t.target - t.entry) - 1.5 * riskOf(t)) <= 0.03, "target at 1.5R");
    assert.ok(t.dir === "bullish" ? t.stop < t.entry && t.target > t.entry : t.stop > t.entry && t.target < t.entry);
  }
});
test("backtestSignals without the floor (stopAtr 0): pattern stops are tighter, the target is 2R, more trades are stopped", () => {
  const withFloor = backtestSignals(BARS), plain = backtestSignals(BARS, { stopAtr: 0 });
  const avg = (ts) => ts.reduce((a, t) => a + riskOf(t) / t.entry, 0) / ts.length, stopped = (ts) => ts.filter((t) => t.reason === "stop").length / ts.length;
  assert.ok(avg(plain.trades) < avg(withFloor.trades) * 0.6, "pattern-only stops are much closer");
  assert.ok(plain.trades.some((t) => riskOf(t) < 0.35 * DATR[IDX.get(t.time)] * 0.8), "some stops are inside the floor");
  for (const t of plain.trades) assert.ok(Math.abs(Math.abs(t.target - t.entry) - 2 * riskOf(t)) <= 0.03, "target at 2R");
  assert.ok(stopped(plain.trades) > stopped(withFloor.trades), "tight stops are hit more often");
  assert.ok(plain.trades.length > withFloor.trades.length, "and free the rule to trade more often");
});
test("backtestSignals: the parts add up, trades do not overlap, costs are charged", () => {
  const bt = backtestSignals(BARS);
  assert.equal(bt.all.n, bt.trades.length); assert.equal(bt.in_sample.n + bt.out_of_sample.n, bt.all.n);
  assert.equal(bt.by_pattern.reduce((a, p) => a + p.n, 0), bt.all.n); assert.equal(bt.bars, BARS.length); assert.equal(bt.cost_bps, 4);
  assert.equal(bt.oos_from, BARS[Math.floor(BARS.length * 0.7)].time);
  for (const t of bt.trades) assert.equal(t.oos, IDX.get(t.time) >= Math.floor(BARS.length * 0.7));
  for (let i = 1; i < bt.trades.length; i++) assert.ok(bt.trades[i].time > bt.trades[i - 1].exit_time, "one trade at a time");
  const free = backtestSignals(BARS, { costBps: 0 });
  assert.ok(free.all.total_r > bt.all.total_r, "the same trades cost something");
  assert.equal(free.trades.length, bt.trades.length);
  assert.equal(backtestSignals(BARS, { minStrength: 99 }).trades.length, 0);
  assert.deepEqual(backtestSignals([]).all, { n: 0, wins: 0, win_rate: null, ci_low: null, avg_r: null, total_r: 0, profit_factor: null, max_drawdown_r: 0 });
});
test("backtestSignals is causal: a trade's entry does not depend on bars after its exit", () => {
  const bt = backtestSignals(BARS), k = Math.floor(BARS.length * 0.5), cut = BARS.slice(0, k), early = backtestSignals(cut);
  const done = bt.trades.filter((t) => IDX.get(t.exit_time) < k - 30);
  assert.ok(done.length > 10);
  for (let i = 0; i < done.length; i++) { const { oos: _a, ...x } = done[i], { oos: _b, ...y } = early.trades[i]; assert.deepEqual(y, x); }
});
test("dailyAtrOfBars: known from completed days only", () => {
  assert.equal(DATR.length, BARS.length); assert.equal(DATR[0], null);
  const k = 78 * 20 + 5, changed = BARS.map((b, i) => (i >= k ? { ...b, high: b.high * 1.5, low: b.low * 0.5 } : b)), d2 = dailyAtrOfBars(changed);
  for (let i = 0; i < k; i++) assert.equal(d2[i], DATR[i]);
  assert.ok(DATR[78 * 20] > 0.5 && DATR[78 * 20] < 5, `a plausible daily range for a $100 stock (${DATR[78 * 20]})`);
});
test("walkSignalExit: stop before target in the same bar, fixed hold otherwise", () => {
  const b = (o, h, l, c) => ({ time: 0, open: o, high: h, low: l, close: c });
  const bars = [b(100, 100, 100, 100), b(100, 103, 98, 101), b(101, 101, 101, 101)];
  assert.equal(walkSignalExit(bars, 0, true, 100, 99, 102, 5).reason, "stop");
  assert.equal(walkSignalExit([bars[0], b(100, 103, 99.5, 101)], 0, true, 100, 99, 102, 5).reason, "target");
  const t = walkSignalExit([bars[0], b(100, 100.5, 99.5, 100.2), b(100.2, 100.6, 99.9, 100.4)], 0, true, 100, 99, 102, 2);
  assert.equal(t.reason, "time"); assert.equal(t.exit, 100.4); assert.equal(t.complete, true);
  assert.equal(walkSignalExit([bars[0], b(100, 100.5, 99.5, 100.2)], 0, true, 100, 99, 102, 5).complete, false, "the bars end before the hold does");
});
