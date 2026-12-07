// src/ml: the swing model (wider features, deeper network) and its place in the swing decision chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll, rng } from "./lib/bundle.mjs";
const [F, T, E, D] = await loadAll(["ml/features", "ml/train", "ml/engine", "deepmap"]);

function walk(n, seed, drift = 0) { const N = rng(seed).n; let p = 100, t = 1.5e9; const out = [];
  for (let i = 0; i < n; i++) { const o = p; p *= Math.exp(drift + 0.012 * N()); out.push({ time: (t += 86400), open: o, high: Math.max(o, p) * (1 + Math.abs(N()) * 0.004), low: Math.min(o, p) * (1 - Math.abs(N()) * 0.004), close: p, volume: 1e6 * (1 + Math.abs(N())) }); }
  return out; }

test("swing features: one value per name, finite, and nothing before 252 sessions", () => {
  const b = walk(600, 1), m = walk(600, 2), rows = F.swingRows(b, m);
  assert.equal(F.SWING_FEATURES.length, F.FEATURES.length + F.SWING_EXTRA.length);
  assert.equal(new Set(F.SWING_FEATURES).size, F.SWING_FEATURES.length);
  assert.equal(rows[0].i, F.SWING_WARMUP - 1); assert.equal(rows.length, 600 - F.SWING_WARMUP + 1);
  for (const r of rows) { assert.equal(r.x.length, F.SWING_FEATURES.length); assert.ok(r.x.every(Number.isFinite)); }
  assert.equal(F.swingRows(walk(200, 1), m).length, 0);
  for (const f of F.SWING_EXTRA) assert.ok(F.FEATURE_HELP[f], `help text for ${f}`);
});
test("swing features are causal: a row does not change when later bars are added or altered", () => {
  const b = walk(500, 3), m = walk(500, 4), a = F.swingRows(b.slice(0, 400), m.slice(0, 400)), full = F.swingRows(b, m);
  const last = a[a.length - 1], same = full.find((r) => r.i === last.i);
  assert.deepEqual(same.x, last.x);
  const b2 = b.map((x, i) => (i > 399 ? { ...x, close: x.close * 3, high: x.high * 3, low: x.low * 3 } : x));
  assert.deepEqual(F.swingRows(b2, m).find((r) => r.i === last.i).x, last.x);
});
test("the first 26 swing inputs are the common features, unchanged", () => {
  const b = walk(400, 5), base = F.featureRows(b, null), sw = F.swingRows(b, null);
  assert.deepEqual(sw[0].x.slice(0, F.FEATURES.length), base.find((r) => r.i === sw[0].i).x);
});
test("a random walk earns no edge with the swing model (three hidden layers, deeper trees)", () => {
  const spy = walk(700, 9); let S = [];
  for (let k = 0; k < 8; k++) S = S.concat(T.buildSamples("S" + k, walk(700, 20 + k), spy, T.PROFILES.swing.label, T.SWING_FIT.rows));
  const { model, report } = T.trainAll(T.PROFILES.swing, S, { fast: true, features: T.SWING_FIT.features, hidden: T.SWING_FIT.hidden, depth: T.SWING_FIT.depth });
  assert.equal(report.edge, false); assert.deepEqual(model.features, F.SWING_FEATURES);
  assert.deepEqual(report.layers, [F.SWING_FEATURES.length, ...T.SWING_FIT.hidden, 3]);
  const p = T.predict(model, S[0].x); assert.ok(Math.abs(p[0] + p[1] + p[2] - 1) < 1e-9);
});

const read = (o = {}) => ({ decision: "SELL", confidence: 0.8, p_up: 0.1, p_down: 0.8, proven: true, bar_time: 1, price: 10, atr_pct: 0.02, ...o });
test("swing check: only a proven, confident, opposing read stops a pick", () => {
  assert.equal(E.swingCheck(read(), true, true).veto, true);
  assert.equal(E.swingCheck(read({ proven: false }), true, true).veto, false, "no proven edge: stops nothing");
  assert.equal(E.swingCheck(read(), true, false).veto, false, "switched off");
  assert.equal(E.swingCheck(read({ decision: "HOLD" }), true, true).veto, false);
  assert.equal(E.swingCheck(read({ decision: "BUY", p_up: 0.8, p_down: 0.1 }), true, true).veto, false);
  assert.equal(E.swingCheck(read({ decision: "BUY", p_up: 0.8, p_down: 0.1 }), false, true).veto, true, "a short against a confident BUY");
  assert.equal(E.swingCheck(null, true, true).veto, false);
  assert.match(E.swingCheck(read({ proven: false }), true, true).text, /no proven edge/);
});
test("swing gate: red flag first, then the model, then the debate", () => {
  const ok = { state: "done", action: "long", mult: 1, rating: "Buy", why: "agrees" }, ml = { veto: true, text: "model against" };
  assert.equal(D.swingGate({ symbol: "X", long: true, flag: { veto: true, text: "earnings" }, ml, debate: true, verdict: ok }).decision, "redflag");
  assert.equal(D.swingGate({ symbol: "X", long: true, ml, debate: true, verdict: ok }).decision, "ml");
  assert.equal(D.swingGate({ symbol: "X", long: true, ml, debate: false }).mult, 0);
  assert.equal(D.swingGate({ symbol: "X", long: true, ml: { veto: false, text: "agrees" }, debate: true, verdict: ok }).decision, "approved");
  assert.match(D.swingGate({ symbol: "X", long: true, ml: { veto: false, text: "model agrees" }, debate: false }).why, /model agrees/);
});
test("swing record: reads grouped by what the model said about the pick's side", () => {
  const r = E.swingRecord([
    { side: "long", decision: "BUY", outcome: 2, fwd: 0.05 }, { side: "long", decision: "BUY", outcome: 0, fwd: -0.03 },
    { side: "long", decision: "SELL", outcome: 0, fwd: -0.04 }, { side: "short", decision: "SELL", outcome: 0, fwd: -0.06 },
    { side: "long", decision: "HOLD", outcome: 1, fwd: 0.01 }, { side: "long", decision: "HOLD", outcome: null, fwd: null },
  ]);
  assert.deepEqual([r.agreed.n, r.agreed.up, r.agreed.down], [3, 2, 1]); assert.equal(r.agreed.avg_fwd_pct, 2.67);
  assert.deepEqual([r.against.n, r.against.down], [1, 1]); assert.deepEqual([r.no_view.n, r.no_view.flat], [1, 1]);
});
