// src/exits.ts: code decides how far away a stop has to be; the multiples are re-fitted only on real evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, rng, near } from "./lib/bundle.mjs";
const { DEFAULT_EXIT, VARIANTS, applyExit, sanitizeExit, atrAsOf, fitExits, edgeOf } = await load("exits");

test("DEFAULT_EXIT: day 0.35 x ATR / 1.5R, swing 2 x ATR / 3R / 20 sessions, long-only swings", () => {
  assert.deepEqual(DEFAULT_EXIT, { day_stop_atr: 0.35, swing_stop_atr: 2, day_min_rr: 1.5, swing_min_rr: 3, swing_hold_days: 20, swing_long_only: true, edge_guard: true, auto_learn: true });
});

const day = (o) => ({ side: "long", entry: 100, stop: 99.8, target: 100.4, horizon: "day", ...o });
test("applyExit: a day stop inside 0.35 x daily ATR is widened to it, the target to 1.5R", () => {
  const a = applyExit(day(), 4, DEFAULT_EXIT);
  assert.equal(a.stop, 98.6); assert.ok(near(a.risk, 1.4)); assert.equal(a.widened, true);
  assert.equal(a.target, 102.1); assert.equal(a.target_moved, true); assert.equal(a.stop_atr, 0.35);
  assert.match(a.note, /stop widened from 99.8 to 98.6/); assert.match(a.note, /target moved to 102.1/);
});
test("applyExit: a swing stop is at least 2 x ATR and the target at least 3R", () => {
  const a = applyExit(day({ horizon: "swing", stop: 97, target: 104 }), 4, DEFAULT_EXIT);
  assert.equal(a.stop, 92); assert.equal(a.target, 124); assert.equal(a.stop_atr, 2);
});
test("applyExit: a stop that is already far enough is left alone", () => {
  const a = applyExit(day({ stop: 97, target: 110 }), 4, DEFAULT_EXIT);
  assert.equal(a.stop, 97); assert.equal(a.target, 110); assert.equal(a.widened, false); assert.equal(a.target_moved, false); assert.equal(a.note, "");
  const b = applyExit(day({ stop: 97, target: 101 }), 4, DEFAULT_EXIT); // stop fine, target under 1.5R
  assert.equal(b.stop, 97); assert.equal(b.widened, false); assert.equal(b.target, 104.5); assert.equal(b.target_moved, true);
});
test("applyExit: the stop only ever moves AWAY from the entry (long and short, any ATR)", () => {
  const g = rng(11);
  for (let i = 0; i < 400; i++) {
    const side = g.u() < 0.5 ? "long" : "short", sg = side === "long" ? 1 : -1, entry = 5 + g.u() * 500, planRisk = entry * (0.0005 + g.u() * 0.08), rr = 0.2 + g.u() * 5;
    const p = { side, entry, stop: entry - sg * planRisk, target: g.u() < 0.2 ? null : entry + sg * planRisk * rr, horizon: g.u() < 0.5 ? "day" : "swing" }, atr = g.u() < 0.15 ? null : entry * (0.005 + g.u() * 0.06);
    const a = applyExit(p, atr, DEFAULT_EXIT);
    assert.ok(Math.abs(p.entry - a.stop) >= planRisk - 0.006, `stop not closer than planned (${JSON.stringify(p)} -> ${a.stop})`);
    assert.ok(sg * (p.entry - a.stop) > 0, "stop stays on the losing side of the entry");
    if (atr) assert.ok(a.risk >= (p.horizon === "swing" ? 2 : 0.35) * atr - 1e-9, "at least the ATR floor");
    const minRR = p.horizon === "swing" ? 3 : 1.5;
    assert.ok(a.target !== null && sg * (a.target - p.entry) >= minRR * a.risk - 0.006, "target at least the minimum R multiple");
    if (p.target !== null) assert.ok(sg * (a.target - p.target) >= -0.006, "target never moves closer");
  }
});
test("applyExit: shorts mirror longs", () => {
  const a = applyExit({ side: "short", entry: 100, stop: 100.2, target: 99.6, horizon: "day" }, 4, DEFAULT_EXIT);
  assert.equal(a.stop, 101.4); assert.equal(a.target, 97.9);
});
test("applyExit: no ATR, so the minimum is 0.3% of price (day) or 2% (swing)", () => {
  const d = applyExit(day({ stop: 99.9, target: null }), null, DEFAULT_EXIT);
  assert.equal(d.stop, 99.7); assert.ok(near(d.risk, 0.3)); assert.equal(d.stop_atr, null); assert.equal(d.target, 100.45); assert.match(d.note, /minimum distance/);
  const s = applyExit(day({ horizon: "swing", stop: 99.5, target: null }), null, DEFAULT_EXIT);
  assert.equal(s.stop, 98); assert.equal(s.target, 106);
  const kept = applyExit(day({ stop: 99, target: 103 }), 0, DEFAULT_EXIT); // ATR 0 counts as unknown
  assert.equal(kept.stop, 99); assert.equal(kept.widened, false);
});
test("applyExit: an explicit multiple overrides the policy; multiple 0 is the plan as written", () => {
  assert.equal(applyExit(day(), 4, DEFAULT_EXIT, 0.75).stop, 97);
  const raw = applyExit(day(), 4, DEFAULT_EXIT, 0);
  assert.equal(raw.stop, 99.8); assert.equal(raw.target, 100.4); assert.equal(raw.widened, false); assert.equal(raw.target_moved, false);
  assert.equal(applyExit(day(), null, DEFAULT_EXIT, 0).stop, 99.8);
});
test("applyExit: prices under $5 keep four decimals", () => {
  const a = applyExit({ side: "long", entry: 1.2345, stop: 1.2335, target: null, horizon: "day" }, 0.1, DEFAULT_EXIT);
  assert.equal(a.stop, 1.1995); assert.equal(a.target, 1.287);
});

test("sanitizeExit clamps to its bounds and keeps booleans only when they are booleans", () => {
  assert.deepEqual(sanitizeExit({}), DEFAULT_EXIT); assert.deepEqual(sanitizeExit(null), DEFAULT_EXIT);
  const hi = sanitizeExit({ day_stop_atr: 99, swing_stop_atr: 99, day_min_rr: 99, swing_min_rr: 99, swing_hold_days: 999 });
  assert.deepEqual([hi.day_stop_atr, hi.swing_stop_atr, hi.day_min_rr, hi.swing_min_rr, hi.swing_hold_days], [1, 4, 4, 6, 40]);
  const lo = sanitizeExit({ day_stop_atr: 0, swing_stop_atr: 0, day_min_rr: 0, swing_min_rr: 0, swing_hold_days: 0 });
  assert.deepEqual([lo.day_stop_atr, lo.swing_stop_atr, lo.day_min_rr, lo.swing_min_rr, lo.swing_hold_days], [0.2, 1, 1, 1, 3]);
  assert.equal(sanitizeExit({ day_stop_atr: "abc" }).day_stop_atr, 0.35);
  assert.equal(sanitizeExit({ day_stop_atr: 0.4567 }).day_stop_atr, 0.46);
  assert.equal(sanitizeExit({ swing_hold_days: 12.6 }).swing_hold_days, 13);
  assert.equal(sanitizeExit({ swing_long_only: false, edge_guard: "no", auto_learn: 0 }).swing_long_only, false);
  assert.equal(sanitizeExit({ edge_guard: "no" }).edge_guard, true); assert.equal(sanitizeExit({ auto_learn: 0 }).auto_learn, true);
  assert.equal(sanitizeExit({ day_min_rr: 2 }, { ...DEFAULT_EXIT, swing_stop_atr: 3 }).swing_stop_atr, 3, "the base is kept for what the patch leaves out");
});

const D0 = Date.UTC(2026, 0, 1) / 1000;
const daily = (n, f) => Array.from({ length: n }, (_, i) => ({ time: D0 + i * 86400, ...f(i) }));
test("atrAsOf: Wilder ATR of a constant range is that range; under 16 bars it is unknown", () => {
  const bars = daily(40, () => ({ open: 100, high: 102, low: 98, close: 100 }));
  assert.ok(near(atrAsOf(bars), 4)); assert.equal(atrAsOf(bars.slice(0, 15)), null); assert.ok(near(atrAsOf(bars.slice(0, 16)), 4));
  // a gap counts: true range uses the previous close
  const gap = daily(40, (i) => ({ open: 100 + i * 5, high: 100 + i * 5 + 1, low: 100 + i * 5 - 1, close: 100 + i * 5 }));
  assert.ok(near(atrAsOf(gap), 6));
});
test("atrAsOf is causal: bars on or after the day asked for cannot change the answer", () => {
  const g = rng(5), bars = daily(60, (i) => { const c = 100 + i * 0.3 + g.n(); return { open: c, high: c + 1 + g.u(), low: c - 1 - g.u(), close: c }; });
  const dayOf = (i) => new Date(bars[i].time * 1000).toISOString().slice(0, 10), cut = 40, before = atrAsOf(bars, dayOf(cut));
  assert.ok(before > 0);
  const changed = bars.map((b, i) => (i >= cut ? { ...b, high: b.high + 50, low: b.low - 50, close: b.close + 20 } : b));
  assert.equal(atrAsOf(changed, dayOf(cut)), before, "later bars rewritten");
  assert.equal(atrAsOf(bars.slice(0, cut), dayOf(cut)), before, "later bars removed");
  assert.equal(atrAsOf(bars.slice(0, cut)), before, "same as the ATR of the earlier bars alone");
  assert.notEqual(atrAsOf(changed, dayOf(cut + 1)), before, "one day later the changed bar counts");
  assert.equal(atrAsOf(bars, dayOf(10)), null, "too little history before that day");
});

// ---- fitExits: rows = one result per (plan, multiple)
const M = VARIANTS.day;
function rows(n, f, seed = 1, horizon = "day") {
  const g = rng(seed), out = [];
  for (let i = 0; i < n; i++) { const base = g.n(); for (const m of VARIANTS[horizon]) { const r = f(m, i, base, g); out.push({ id: "p" + i, mult: m, horizon, created_at: 1000 + i, status: r > 0 ? "win" : "loss", r }); } }
  return out;
}
test("VARIANTS: 0 (the plan as written) is measured for both horizons", () => {
  assert.equal(M[0], 0); assert.equal(VARIANTS.swing[0], 0); assert.ok(M.includes(0.35)); assert.ok(VARIANTS.swing.includes(2));
});
test("fitExits: too few plans, so no change", () => {
  const f = fitExits(rows(39, (m, i, b, g) => b + (m === 0.5 ? 1 + 0.1 * g.n() : 0)), "day", 0.35);
  assert.equal(f.chosen, null); assert.equal(f.n, 39); assert.match(f.reason, /40 are needed/);
  assert.equal(fitExits([], "day", 0.35).chosen, null);
  assert.equal(fitExits(rows(10, (m, i, b, g) => b + (m === 0.5 ? 1 + 0.1 * g.n() : 0)), "day", 0.35, 10).chosen, 0.5, "minPlans can be lowered");
});
test("fitExits: pure noise leaves the stop where it is", () => {
  let chosen = 0; const runs = 200;
  for (let s = 1; s <= runs; s++) if (fitExits(rows(80, (m, i, b, g) => g.n(), s), "day", 0.35).chosen !== null) chosen++;
  assert.ok(chosen / runs <= 0.1, `a change was made on noise in ${chosen} of ${runs} runs`);
  // every multiple gives the same result: nothing to choose
  const same = fitExits(rows(80, (m, i, b) => b), "day", 0.35);
  assert.equal(same.chosen, null); assert.match(same.reason, /already the best/);
});
test("fitExits: a consistently better multiple is chosen", () => {
  const f = fitExits(rows(80, (m, i, b, g) => b + (m === 0.5 ? 0.3 + 0.2 * g.n() : 0)), "day", 0.35);
  assert.equal(f.chosen, 0.5); assert.equal(f.n, 80); assert.match(f.reason, /0\.5 × ATR beat 0\.35 × ATR/);
  const sw = fitExits(rows(60, (m, i, b, g) => b + (m === 3 ? 0.4 + 0.2 * g.n() : 0), 3, "swing"), "swing", 2);
  assert.equal(sw.chosen, 3);
  assert.equal(f.table.length, M.length);
  const row = f.table.find((t) => t.mult === 0.5), cur = f.table.find((t) => t.mult === 0.35);
  assert.ok(row.avg_r > cur.avg_r); assert.ok(row.avg_r_recent > cur.avg_r_recent); assert.equal(row.n, 80);
});
test("fitExits: better on the old plans only, so no change", () => {
  const f = fitExits(rows(80, (m, i, b, g) => b + (m === 0.5 ? (i < 56 ? 0.5 : -0.5) + 0.2 * g.n() : 0)), "day", 0.35);
  assert.equal(f.chosen, null); assert.match(f.reason, /not on the most recent/);
});
test("fitExits: a difference inside sampling error is not acted on", () => {
  const f = fitExits(rows(60, (m, i, b, g) => b + (m === 0.5 ? 0.05 + 3 * g.n() : 0), 4), "day", 0.35);
  assert.equal(f.chosen, null);
});
test("fitExits: multiple 0 is never chosen, however good it looks", () => {
  const f = fitExits(rows(80, (m, i, b, g) => b + (m === 0 ? 2 + 0.2 * g.n() : 0)), "day", 0.35);
  assert.equal(f.chosen, null);
  assert.ok(f.table.find((t) => t.mult === 0).avg_r > 1.5, "it is still measured");
  for (let s = 1; s <= 100; s++) assert.notEqual(fitExits(rows(60, (m, i, b, g) => (m === 0 ? 1 : 0) + g.n(), s), "day", 0.35).chosen, 0);
});
test("fitExits: only plans with a result for every multiple count, and only this horizon", () => {
  const full = rows(50, (m, i, b, g) => b + (m === 0.5 ? 0.3 + 0.2 * g.n() : 0));
  const partial = rows(30, () => 5).filter((r) => r.mult !== 0.75).map((r) => ({ ...r, id: "q" + r.id }));
  const open = rows(20, () => 5).map((r) => ({ ...r, id: "o" + r.id, status: "open" }));
  const swing = rows(40, () => 5, 2, "swing").map((r) => ({ ...r, id: "s" + r.id }));
  const f = fitExits([...full, ...partial, ...open, ...swing], "day", 0.35);
  assert.equal(f.n, 50); assert.equal(f.chosen, 0.5);
});

test("edgeOf: fewer than 30 plans never pause a horizon", () => {
  const e = edgeOf("day", Array(29).fill(-1));
  assert.equal(e.paused, false); assert.equal(e.n, 29); assert.match(e.text, /too few/);
  assert.equal(edgeOf("swing", []).paused, false); assert.equal(edgeOf("swing", []).avg_r, null);
});
test("edgeOf: 30+ plans, mean + 2 SE below zero and the last 20 negative, so it pauses", () => {
  const e = edgeOf("day", Array(30).fill(-1));
  assert.equal(e.paused, true); assert.equal(e.avg_r, -1); assert.equal(e.recent_n, 20); assert.equal(e.recent_avg_r, -1); assert.match(e.text, /paused/);
  const g = rng(3), noisy = Array.from({ length: 60 }, () => -0.5 + 0.8 * g.n());
  const n = edgeOf("swing", noisy); assert.equal(n.paused, true); assert.ok(n.avg_r + 2 * n.se < 0);
});
test("edgeOf: a negative mean inside two standard errors does not pause", () => {
  const rs = Array.from({ length: 40 }, (_, i) => (i % 2 ? -1.1 : 1)); // mean -0.05, SE about 0.17
  const e = edgeOf("day", rs);
  assert.ok(e.avg_r < 0); assert.ok(e.avg_r + 2 * e.se > 0); assert.equal(e.paused, false); assert.match(e.text, /Trading normally/);
});
test("edgeOf: losing overall but the last 20 positive, so it does not pause (and resumes)", () => {
  const e = edgeOf("day", [...Array(40).fill(-1), ...Array(20).fill(0.1)]);
  assert.ok(e.avg_r + 2 * e.se < 0); assert.ok(e.recent_avg_r > 0); assert.equal(e.paused, false);
  assert.equal(edgeOf("day", Array(60).fill(0.5)).paused, false);
});
