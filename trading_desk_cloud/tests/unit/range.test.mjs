// src/range.ts: the range job (interval score, calibration, which model may be used, what a range changes for a plan).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll } from "./lib/bundle.mjs";
const [{ intervalScore, calibration, rangeStatus, reachProb, rangeAdjust, RANGE_MIN_N }, { bootstrapForecast, RANGE_PROBS }] = await loadAll(["range", "kronos"]);

test("intervalScore: the width, plus a penalty that grows with the miss", () => {
  assert.equal(intervalScore(-5, 5, 0), 10); assert.equal(intervalScore(-5, 5, 5), 10);
  assert.equal(intervalScore(-5, 5, 6), 20); assert.equal(intervalScore(-5, 5, -7), 30);
  assert.ok(intervalScore(-2, 2, 0) < intervalScore(-5, 5, 0), "narrow and right beats wide and right");
});
const rows = (n, lo, hi, actualOf) => Array.from({ length: n }, (_, i) => ({ lo, hi, actual: actualOf(i) }));
test("calibration: the scale that would have put 80% of outcomes inside the band", () => {
  assert.equal(calibration(rows(10, -5, 5, () => 20)), 1, "too few to say");
  assert.equal(calibration(rows(40, -5, 5, (i) => (i % 10) - 4.5)), 0.7, "a band that is too wide is narrowed");
  assert.ok(calibration(rows(40, -5, 5, (i) => (i % 2 ? 9 : -9))) > 1.5, "a band that is too narrow is widened");
  assert.equal(calibration(rows(40, -5, 5, () => 100)), 2.5, "bounded");
});
test("rangeStatus: nobody is used without a record; Kronos only when it beats the built-in model on the same bars", () => {
  const none = rangeStatus([]); assert.equal(none.source, null); assert.match(none.text, /changes no trade/);
  const bi = (n) => rows(n, -5, 5, (i) => (i % 10) - 4.5).map((r) => ({ ...r, model: "Built-in" }));
  assert.equal(rangeStatus(bi(RANGE_MIN_N - 1)).source, null);
  const b = rangeStatus(bi(RANGE_MIN_N)); assert.equal(b.source, "Built-in"); assert.equal(b.models["Built-in"].coverage_pct, 100); assert.equal(b.calib, 0.7);
  // Kronos narrower and still right on the same bars -> it wins; Kronos narrow and wrong -> it loses to its paired baseline
  const kGood = rows(30, -2, 2, (i) => (i % 3) - 1).map((r) => ({ ...r, model: "Kronos", base: { lo: -5, hi: 5 } }));
  const g = rangeStatus(kGood); assert.equal(g.source, "Kronos"); assert.equal(g.paired.n, 30); assert.ok(g.paired.kronos < g.paired.builtin);
  const kBad = rows(30, -1, 1, (i) => (i % 2 ? 4 : -4)).map((r) => ({ ...r, model: "Kronos", base: { lo: -5, hi: 5 } }));
  const l = rangeStatus(kBad); assert.equal(l.source, "Built-in", "the paired built-in bands are a record too"); assert.match(l.text, /has not beaten/);
  assert.equal(rangeStatus(kGood.slice(0, 29)).source, null, "29 pairs are not enough for either");
});
test("reachProb: falls from certain at zero through the stored points and keeps falling beyond them", () => {
  const q = [4, 6, 9, 11, 13]; // 50 / 75 / 90 / 95 / 97.5% points of the best excursion
  assert.equal(reachProb(q, 4), 0.5); assert.equal(reachProb(q, 9), 0.1); assert.equal(reachProb(q, 13), 0.025);
  assert.ok(reachProb(q, 2) > 0.5 && reachProb(q, 2) < 1); assert.ok(reachProb(q, 5) < 0.5 && reachProb(q, 5) > 0.25);
  assert.ok(reachProb(q, 30) < 0.001); assert.ok(reachProb(q, 14) < 0.025);
  assert.equal(reachProb(q, 9, 2), reachProb(q.map((v) => v * 2), 9), "the scale stretches the range");
  assert.equal(reachProb(undefined, 5), null); assert.equal(reachProb([1, 2], 5), null); assert.equal(reachProb(q, 0), null);
});
const fc = (o = {}) => ({ interval: "1d", pred_len: 20, last_close: 100, band_pct: 15, up_q: [4, 6, 9, 11, 13], down_q: [4, 6, 9, 11, 13], hist_sigma_pct: 1.3, model: "built-in bootstrap", ...o });
test("rangeAdjust: a normal plan is left alone and gets its chances written down", () => {
  const a = rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc(), 1, 2);
  assert.equal(a.stop_mult, 1); assert.equal(a.skip, false); assert.equal(a.p_target, 0.1); assert.equal(a.p_stop, 0.25);
  assert.match(a.note, /10% chance of reaching the target, 25% of touching the stop/);
});
test("rangeAdjust: more movement expected than lately widens the stop, capped at 1.5 times", () => {
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc({ hist_sigma_pct: 1.0 }), 1, 2).stop_mult, 1.31);
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc({ hist_sigma_pct: 0.5 }), 1, 2).stop_mult, 1.5);
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc({ hist_sigma_pct: 2 }), 1, 2).stop_mult, 1, "a quieter forecast never tightens the stop");
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc({ hist_sigma_pct: null }), 1, 2).stop_mult, 1);
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 109 }, fc({ hist_sigma_pct: 1.3 }), 1.4, 2).stop_mult, 1.41, "the scale counts");
});
test("rangeAdjust: a target almost never reached is skipped; shorts read the other side", () => {
  const far = rangeAdjust({ side: "long", entry: 100, stop: 94, target: 140 }, fc(), 1, 2); assert.equal(far.skip, true); assert.match(far.note, /out of reach/);
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: 140 }, fc(), 1, 0).skip, false, "0 = never skip");
  assert.equal(rangeAdjust({ side: "long", entry: 100, stop: 94, target: null }, fc(), 1, 2).skip, false);
  const s = rangeAdjust({ side: "short", entry: 100, stop: 106, target: 91 }, fc({ up_q: [1, 2, 3, 4, 5], down_q: [4, 6, 9, 11, 13] }), 1, 2);
  assert.equal(s.p_target, 0.1); assert.ok(s.p_stop < 0.025, "the stop of a short is judged by the upside");
});
test("bootstrapForecast: carries the excursion points and the recent movement", () => {
  const bars = Array.from({ length: 300 }, (_, i) => { const c = 100 * Math.exp(0.012 * Math.sin(i * 1.7) + 0.0005 * i); return { time: 1750000000 + i * 86400, high: c * 1.01, low: c * 0.99, close: c }; });
  const f = bootstrapForecast("TEST", "1d", bars, 20);
  assert.equal(f.up_q.length, RANGE_PROBS.length); assert.equal(f.down_q.length, RANGE_PROBS.length);
  for (const q of [f.up_q, f.down_q]) for (let i = 1; i < q.length; i++) assert.ok(q[i] >= q[i - 1] && q[i - 1] >= 0, "points rise with the probability");
  assert.ok(f.hist_sigma_pct > 0);
});
