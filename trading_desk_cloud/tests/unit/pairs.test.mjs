// src/pairs.ts: cointegration (Engle-Granger), reversion speed (Ornstein-Uhlenbeck), the drifting hedge ratio (Kalman)
// and the z-score rule. Everything that produces a trade must be causal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, rng, near } from "./lib/bundle.mjs";
const { ols, adf, engleGranger, ornsteinUhlenbeck, kalman, rollingZ, zscoreTest, analyzePair, align, EG_CRIT } = await load("pairs");

/** log A = alpha + beta·log B + spread, where the spread reverts with AR(1) coefficient phi. */
function pair(seed, n = 600, beta = 1.5, phi = 0.9, alpha = 0.3) {
  const g = rng(seed), a = [], b = []; let lb = Math.log(50), s = 0;
  for (let i = 0; i < n; i++) { lb += 0.012 * g.n(); s = phi * s + 0.01 * g.n(); b.push(lb); a.push(alpha + beta * lb + s); }
  return { a, b };
}
function walks(seed, n = 500) { const g = rng(seed), a = [], b = []; let x = 4, y = 4; for (let i = 0; i < n; i++) { x += 0.012 * g.n(); y += 0.012 * g.n(); a.push(x); b.push(y); } return { a, b }; }
const D0 = Date.UTC(2023, 0, 2) / 1000;
const toBars = (logs) => logs.map((l, i) => { const c = Math.exp(l), o = i ? Math.exp(logs[i - 1]) : c; return { time: D0 + i * 86400, open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c, volume: 1000 }; });

test("ols recovers a known line", () => {
  const x = Array.from({ length: 50 }, (_, i) => i), f = ols(x.map((v) => 3 + 2 * v), x.map((v) => [1, v]));
  assert.ok(near(f.beta[0], 3, 1e-8)); assert.ok(near(f.beta[1], 2, 1e-8)); assert.ok(f.resid.every((e) => Math.abs(e) < 1e-8));
});
test("a synthetic cointegrated pair passes, and its hedge ratio and half-life are recovered", () => {
  const trueHL = -Math.LN2 / Math.log(0.9); // 6.58 bars
  for (const seed of [1, 2, 3, 4, 5]) {
    const { a, b } = pair(seed), eg = engleGranger(a, b), ou = ornsteinUhlenbeck(eg.spread);
    assert.equal(eg.passes, true, `seed ${seed}: t ${eg.t}`); assert.ok(eg.t <= EG_CRIT.p05);
    assert.ok(Math.abs(eg.beta - 1.5) < 0.12, `seed ${seed}: hedge ratio ${eg.beta}`);
    assert.ok(ou.half_life > trueHL * 0.6 && ou.half_life < trueHL * 1.6, `seed ${seed}: half-life ${ou.half_life} (true ${trueHL.toFixed(2)})`);
    assert.ok(ou.phi > 0.8 && ou.phi < 0.96); assert.ok(ou.theta > 0); assert.ok(ou.sigma_eq > ou.sigma);
  }
  const hl = [11, 12, 13, 14, 15, 16, 17, 18].map((s) => ornsteinUhlenbeck(engleGranger(...Object.values(pair(s, 1500))).spread).half_life);
  assert.ok(Math.abs(hl.reduce((x, y) => x + y, 0) / hl.length - trueHL) < 1, `average half-life over 8 long samples ${hl}`);
  const betas = [21, 22, 23, 24, 25, 26].map((s) => engleGranger(...Object.values(pair(s, 1500, 0.7))).beta);
  assert.ok(Math.abs(betas.reduce((x, y) => x + y, 0) / betas.length - 0.7) < 0.03, `average hedge ratio ${betas}`);
});
test("independent random walks pass at most about 10% of the time", () => {
  let pass = 0; const N = 300;
  for (let s = 1; s <= N; s++) { const { a, b } = walks(1000 + s); if (engleGranger(a, b).passes) pass++; }
  assert.ok(pass / N <= 0.1, `false positives: ${pass} of ${N}`);
});
test("adf and Ornstein-Uhlenbeck tell a reverting series from a random walk", () => {
  const g = rng(8), rw = [], ar = []; let x = 0, y = 0;
  for (let i = 0; i < 600; i++) { x += g.n(); y = 0.8 * y + g.n(); rw.push(x); ar.push(y); }
  assert.ok(adf(ar) < -5); assert.ok(adf(rw) > -3); assert.ok(Number.isNaN(adf([1, 2, 3])), "too short");
  assert.equal(engleGranger([1, 2, 3, 4], [1, 2, 3, 5]).passes, false);
  assert.equal(engleGranger([1, 2, 3, 4], [1, 2, 3, 5]).verdict, "not enough data");
  const up = Array.from({ length: 200 }, (_, i) => i * (1 + 0.001 * i));
  assert.equal(ornsteinUhlenbeck(up).half_life, null, "an explosive series has no half-life");
});
test("kalman is causal: what it reports for a bar does not depend on later bars", () => {
  const { a, b } = pair(4), k = 300, base = kalman(a, b);
  const a2 = a.map((v, i) => (i >= k ? v + 0.5 : v)), b2 = b.map((v, i) => (i > k ? v - 0.3 : v)), ch = kalman(a2, b2);
  for (let t = 0; t <= k; t++) { assert.equal(ch.beta[t], base.beta[t], `beta[${t}]`); assert.equal(ch.alpha[t], base.alpha[t], `alpha[${t}]`); }
  for (let t = 0; t < k; t++) { assert.equal(ch.err[t], base.err[t]); assert.equal(ch.sdev[t], base.sdev[t]); }
  assert.notEqual(ch.beta[k + 5], base.beta[k + 5], "later bars do move later estimates");
  const cut = kalman(a.slice(0, k + 1), b.slice(0, k + 1));
  for (let t = 61; t <= k; t++) assert.ok(near(cut.beta[t], base.beta[t], 1e-12), "same as running on the history up to that bar");
  assert.equal(base.beta.length, a.length);
  assert.ok(Math.abs(base.beta.at(-1) - 1.5) < 0.2, `the filter finds the ratio (${base.beta.at(-1)})`);
});
test("kalman follows a hedge ratio that drifts", () => {
  const g = rng(6), a = [], b = []; let lb = Math.log(50), s = 0;
  for (let i = 0; i < 900; i++) { lb += 0.012 * g.n(); s = 0.9 * s + 0.004 * g.n(); const beta = i < 450 ? 1 : 1.6; b.push(lb); a.push(beta * (lb - Math.log(50)) + s); }
  const kf = kalman(a, b, 1e-3);
  assert.ok(Math.abs(kf.beta[440] - 1) < 0.25, `before the change ${kf.beta[440]}`); assert.ok(kf.beta[899] > kf.beta[440] + 0.2, `after the change ${kf.beta[899]}`);
});
test("rollingZ is causal and uses a trailing window", () => {
  const g = rng(9), s = Array.from({ length: 200 }, () => g.n()), w = 20, z = rollingZ(s, w), k = 120;
  for (let i = 0; i < w - 1; i++) assert.equal(z[i], null);
  assert.ok(z.slice(w - 1).every((v) => typeof v === "number"));
  const z2 = rollingZ(s.map((v, i) => (i >= k ? v + 10 : v)), w);
  for (let i = 0; i < k; i++) assert.equal(z2[i], z[i]);
  assert.notEqual(z2[k], z[k]);
  const win = s.slice(k - w + 1, k + 1), m = win.reduce((x, y) => x + y, 0) / w, sd = Math.sqrt(win.reduce((x, y) => x + (y - m) ** 2, 0) / (w - 1));
  assert.ok(near(z[k], (s[k] - m) / sd, 1e-12));
  assert.equal(rollingZ([1, 1, 1, 1], 3)[3], null, "no spread, no z");
});
test("zscoreTest acts on the NEXT bar's open, never on the bar that gave the signal", () => {
  const n = 12, rows = Array.from({ length: n }, (_, i) => ({ day: `d${i}`, time: i, a: Math.log(100), b: Math.log(100), ao: 100, bo: 100 }));
  const z = Array(n).fill(0); z[5] = -3; // signal on the close of bar 5
  rows[6].ao = 100; rows[6].a = Math.log(102); // bar 6 opens at 100 and closes 2% higher
  rows[5].a = Math.log(90);                      // bar 5's own close would be a far better entry: it must not be used
  const t = zscoreTest(rows, Array(n).fill(1), z, 1, { entry: 2, exit: 0.5, stop: 4, fee_pct: 0, max_days: 30 });
  assert.equal(t.trades, 1); assert.equal(t.list[0].entry_day, "d6"); assert.equal(t.list[0].side, "long spread"); assert.equal(t.list[0].exit_day, "d7");
  assert.ok(t.total_pct < 2 && t.total_pct > -2, `no look-ahead gain (${t.total_pct}%)`);
  const none = zscoreTest(rows, Array(n).fill(1), Array(n).fill(0), 1, { entry: 2, exit: 0.5, stop: 4, fee_pct: 0, max_days: 30 });
  assert.equal(none.trades, 0); assert.equal(none.total_pct, 0);
});
test("analyzePair: the whole analysis on a cointegrated pair", () => {
  const { a, b } = pair(2, 700), r = analyzePair("AAA", "BBB", toBars(a), toBars(b));
  assert.equal(r.engle_granger.passes, true); assert.equal(r.hedged, true); assert.equal(r.tradable, true); assert.equal(r.days, 700);
  assert.ok(r.ou.half_life >= 2 && r.ou.half_life <= 60);
  const beta = r.swapped ? 1 / 1.5 : 1.5; assert.ok(Math.abs(r.engle_granger.beta - beta) < 0.12, `beta ${r.engle_granger.beta} swapped ${r.swapped}`);
  for (const k of ["a", "b", "corr", "kalman", "rule", "signal", "z_now", "tests", "series", "verdict"]) assert.ok(k in r, k);
  assert.ok(["long spread", "short spread", "flat", "wait", "stand aside"].includes(r.signal.action));
  assert.equal(r.series.day.length, r.series.z.length); assert.ok(r.tests.static_oos.trades >= 0); assert.ok(r.tests.kalman_oos.equity.length > 0);
  assert.deepEqual(r.rule, { entry: 2, exit: 0.5, stop: 4, fee_pct: 0.02, max_days: Math.round(Math.min(120, Math.max(10, r.ou.half_life * 4))) });
});
test("analyzePair: two unrelated walks are not a pair, and short histories are refused", () => {
  const { a, b } = walks(1003, 600), r = analyzePair("AAA", "BBB", toBars(a), toBars(b));
  assert.equal(r.engle_granger.passes, false); assert.equal(r.tradable, false); assert.equal(r.signal.action, "no trade"); assert.match(r.verdict, /Not a pair to trade/);
  assert.throws(() => analyzePair("AAA", "BBB", toBars(a.slice(0, 200)), toBars(b.slice(0, 200))), /at least 250/);
  assert.equal(align(toBars(a.slice(0, 10)), toBars(b.slice(0, 10)).slice(3)).length, 7, "only the days both traded");
});
test("analyzePair: rule parameters are clamped", () => {
  const { a, b } = pair(2, 700), r = analyzePair("AAA", "BBB", toBars(a), toBars(b), { entry: 99, exit: 99, stop: 0, fee_pct: 9 });
  assert.equal(r.rule.entry, 4); assert.equal(r.rule.exit, 3.75); assert.equal(r.rule.stop, 4.5); assert.equal(r.rule.fee_pct, 0.5);
});
