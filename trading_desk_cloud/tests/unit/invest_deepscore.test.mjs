// src/invest.ts (trendOf, decide) and src/deepscore.ts (forwardReturns, isHit, gateFrom).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll } from "./lib/bundle.mjs";
const [{ trendOf, decide }, { forwardReturns, isHit, gateFrom, wilsonLow, gateCompare }] = await loadAll(["invest", "deepscore"]);

const D0 = Date.UTC(2025, 0, 1) / 1000;
const bars = (closes) => closes.map((c, i) => ({ time: D0 + i * 86400, open: c, high: c * 1.01, low: c * 0.99, close: c }));
const line = (n, from, step) => Array.from({ length: n }, (_, i) => from + i * step);

test("trendOf: under 60 daily bars the trend is unknown", () => {
  const t = trendOf(bars(line(59, 100, 1)));
  assert.equal(t.state, "unknown"); assert.equal(t.above50, null); assert.equal(t.above200, null); assert.equal(t.atr, null);
  assert.equal(trendOf([]).state, "unknown");
});
test("trendOf: a steady rise is an up-trend, a steady fall a down-trend", () => {
  const up = trendOf(bars(line(250, 100, 0.5)));
  assert.equal(up.state, "up"); assert.equal(up.above50, true); assert.equal(up.above200, true); assert.ok(up.ret20_pct > 0); assert.ok(up.atr > 0); assert.ok(up.stretch_atr > 0); assert.match(up.text, /Up-trend/);
  const down = trendOf(bars(line(250, 300, -0.5)));
  assert.equal(down.state, "down"); assert.equal(down.above50, false); assert.equal(down.above200, false); assert.ok(down.ret20_pct < 0); assert.match(down.text, /Down-trend/);
});
test("trendOf: with under 200 bars the 50-day average alone decides", () => {
  const up = trendOf(bars(line(100, 100, 0.5))); assert.equal(up.state, "up"); assert.equal(up.above200, null);
  const down = trendOf(bars(line(100, 200, -0.5))); assert.equal(down.state, "down"); assert.equal(down.above200, null);
});
test("trendOf: averages that disagree are 'mixed'", () => {
  // a long rise, then a sharp drop: under the 50-day average but still above the 200-day, and the 50 is above the 200
  const pull = trendOf(bars([...line(230, 100, 1), ...line(20, 329, -4)]));
  assert.equal(pull.above50, false); assert.equal(pull.above200, true); assert.equal(pull.state, "mixed");
  // a long fall, then a sharp bounce: above the 50-day average, still under the 200-day
  const bounce = trendOf(bars([...line(230, 400, -1), ...line(20, 171, 3)]));
  assert.equal(bounce.above50, true); assert.equal(bounce.above200, false); assert.equal(bounce.state, "mixed");
});
test("trendOf uses closes up to the last bar only (adding a later bar can change it, earlier ones cannot be peeked)", () => {
  const closes = line(250, 100, 0.5), a = trendOf(bars(closes)), b = trendOf(bars([...closes, 50]));
  assert.equal(a.state, "up"); assert.notEqual(b.state, "up");
});

const F = (points, says = points >= 0 ? "for" : "against", weight = "counted") => ({ name: "x", says, text: "", weight, points });
const call = (f, o) => { const d = decide(f, o); return [d.score, d.action]; };
test("decide: 50 plus the points, clamped to 0..100, with fixed thresholds", () => {
  assert.deepEqual(call([]), [50, "wait"]); assert.equal(decide([]).label, "Wait");
  assert.deepEqual(call([F(9), F(9)]), [68, "buy"]); assert.deepEqual(call([F(9), F(8)]), [67, "consider"]);
  assert.deepEqual(call([F(8)]), [58, "consider"]); assert.deepEqual(call([F(7)]), [57, "wait"]);
  assert.deepEqual(call([F(-5)]), [45, "wait"]); assert.deepEqual(call([F(-6)]), [44, "avoid"]);
  assert.equal(decide([F(40), F(40)]).score, 100); assert.equal(decide([F(-40), F(-40)]).score, 0);
  assert.deepEqual(call([F(10), F(10), F(-2)]), [68, "buy"]);
  assert.match(decide([F(15), F(15)]).label, /Buy/); assert.match(decide([F(10)]).label, /small position/);
});
test("decide: a Buy needs two proven inputs in favour, however high the score", () => {
  assert.deepEqual(call([F(40)]), [90, "consider"], "one counted input");
  assert.deepEqual(call([F(20), F(20, "for", "small")]), [90, "consider"], "a small-weight input is not a proven one");
  assert.deepEqual(call([F(20), F(20, "for", "not counted")]), [90, "consider"]);
  assert.deepEqual(call([F(20), F(20, "neutral")]), [90, "consider"]);
  assert.deepEqual(call([F(20), F(20)]), [90, "buy"]);
  if ("counted_for" in decide([])) { assert.equal(decide([F(20), F(20), F(-5), F(3, "for", "small")]).counted_for, 2); assert.equal(decide([]).counted_for, 0); }
});
test("decide: a risk-off market overrides everything", () => {
  const d = decide([F(40), F(10)], { regimeOff: true });
  assert.equal(d.action, "avoid"); assert.equal(d.score, 0); assert.match(d.label, /risk-off/);
});
test("decide: 'Deep Analysis says get out' is an avoid capped at 30", () => {
  const d = decide([F(40), F(20)], { exitLongs: true });
  assert.equal(d.action, "avoid"); assert.equal(d.score, 30); assert.match(d.label, /Deep Analysis/);
  assert.equal(decide([F(-40)], { exitLongs: true }).score, 10);
});
test("decide only ever returns buy / consider / wait / avoid", () => {
  for (const pts of [-100, -30, 0, 30, 100]) assert.ok(["buy", "consider", "wait", "avoid"].includes(decide([F(pts), F(pts)]).action));
});

const day = (i) => new Date((D0 + i * 86400) * 1000).toISOString().slice(0, 10);
test("forwardReturns: returns after 5 / 10 / 20 sessions from the run-day close", () => {
  const b = bars(line(40, 100, 1)), f = forwardReturns(b, day(10), null);
  assert.equal(f.base, 110); assert.equal(f.r5, 4.55); assert.equal(f.r10, 9.09); assert.equal(f.r20, 18.18);
});
test("forwardReturns: the price stamped at the run is the base when there is one", () => {
  const f = forwardReturns(bars(line(40, 100, 1)), day(10), 100);
  assert.equal(f.base, 100); assert.equal(f.r5, 15); assert.equal(f.r10, 20); assert.equal(f.r20, 30);
  assert.equal(forwardReturns(bars(line(40, 100, 1)), day(10), 0).base, 110, "a zero stamp is ignored");
});
test("forwardReturns: horizons that have not passed yet are null, not guessed", () => {
  const b = bars(line(40, 100, 1));
  const f = forwardReturns(b, day(32), null); assert.equal(f.r5, 4.55 - 4.55 + Math.round((137 / 132 - 1) * 1e4) / 100); assert.equal(f.r10, null); assert.equal(f.r20, null);
  assert.deepEqual(forwardReturns(b, day(39), null), { base: 139, r5: null, r10: null, r20: null });
  assert.deepEqual(forwardReturns(b, day(60), 77), { base: 77, r5: null, r10: null, r20: null }, "no bar on or after the run day");
  assert.deepEqual(forwardReturns([], day(1), null), { base: null, r5: null, r10: null, r20: null });
});
test("forwardReturns: a run on a non-trading day starts from the next bar", () => {
  const b = bars(line(40, 100, 1)).filter((_, i) => i !== 10);
  assert.equal(forwardReturns(b, day(10), null).base, 111);
});
test("isHit: bullish ratings need a rise, bearish a fall, Hold a move under 3%", () => {
  assert.equal(isHit("Buy", 0.1), true); assert.equal(isHit("buy", -0.1), false); assert.equal(isHit("Overweight", 2), true); assert.equal(isHit("Buy", 0), false);
  assert.equal(isHit("Sell", -1), true); assert.equal(isHit("Underweight", 1), false); assert.equal(isHit("Sell", 0), false);
  assert.equal(isHit("Hold", 2.9), true); assert.equal(isHit("Hold", -2.9), true); assert.equal(isHit("Hold", 3), false); assert.equal(isHit("Hold", -5), false);
});
test("gateFrom: half size until 20 are checked against SPY, off when clearly behind, full only when clearly ahead", () => {
  assert.equal(gateFrom(0, 0).mult, 0.5); assert.equal(gateFrom(0, 0).hit_pct, null);
  assert.equal(gateFrom(19, 19, 3).mult, 0.5, "nineteen perfect calls are still too few");
  assert.equal(gateFrom(20, 8, -1).mult, 0, "40% beat SPY and the average is behind");
  assert.equal(gateFrom(20, 8, 0.5).mult, 0.5, "few winners but the average is ahead: not switched off");
  assert.equal(gateFrom(100, 55, 1).mult, 0.5, "55% of 100 is not clearly above a coin toss");
  assert.equal(gateFrom(100, 62, 1).mult, 1); assert.equal(gateFrom(20, 15, 2).mult, 1);
  assert.equal(gateFrom(100, 62, -0.2).mult, 0.5, "a high beat rate with a negative average is not full size");
  const g = gateFrom(20, 12, 0.8); assert.equal(g.n, 20); assert.equal(g.hit_pct, 60); assert.match(g.text, /60%/); assert.match(g.text, /SPY/);
});
test("wilsonLow: the lower bound tightens with the sample", () => {
  assert.equal(wilsonLow(0, 0), 0); assert.ok(wilsonLow(6, 10) < 0.5); assert.ok(wilsonLow(60, 100) > 0.5); assert.ok(wilsonLow(600, 1000) > wilsonLow(60, 100));
});
test("gateCompare: picks let through against picks stopped, by return against SPY", () => {
  const row = (decision, r10, b10) => ({ decision, r10, b10, r20: null, b20: null });
  const few = gateCompare([row("approved", 5, 1), row("debate", 1, 1)]);
  assert.match(few.verdict, /Too early/); assert.equal(few.groups.length, 2); assert.equal(few.groups[0].d10.avg_excess, 4);
  const good = gateCompare([...Array(20).fill(row("approved", 4, 1)), ...Array(12).fill(row("debate", 0, 1)), ...Array(8).fill(row("redflag", -3, 1))]);
  assert.match(good.verdict, /has helped/); assert.equal(good.groups.find((g) => g.label === "Let through").d10.beat_pct, 100);
  const bad = gateCompare([...Array(20).fill(row("approved", 0, 1)), ...Array(20).fill(row("debate", 5, 1))]);
  assert.match(bad.verdict, /has not helped/);
  assert.equal(gateCompare([row("approved", null, null)]).groups[0].d10.n, 0, "unscored picks are counted but not averaged");
});
