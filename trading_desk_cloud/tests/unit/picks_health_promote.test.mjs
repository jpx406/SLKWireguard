// src/picks.ts (cleaning the picks a scan returns), src/health.ts (routine health) and src/promote.ts (the promotion gate).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll } from "./lib/bundle.mjs";
const [{ normalizePick, normalizePicks, splitSymbol, rowRR }, { routineHealth, isLimitError }, { validatePromotion, PROMOTE_MIN_OOS_TRADES }] = await loadAll(["picks", "health", "promote"]);

test("normalizePick: words glued to the ticker are split off", () => {
  const a = normalizePick({ symbol: "AMDSell long" });
  assert.equal(a.symbol, "AMD"); assert.equal(a.bias, "long", "a standalone long/short beats the glued buy/sell word");
  const b = normalizePick({ symbol: "UPBDSWING" });
  assert.equal(b.symbol, "UPBD"); assert.equal(b.horizon, "swing");
  const c = normalizePick({ symbol: "HYPE32196-USDSWING" });
  assert.equal(c.symbol, "HYPE32196-USD"); assert.equal(c.horizon, "swing");
});
test("normalizePick: more shapes of the same problem", () => {
  assert.equal(normalizePick({ symbol: "AMDSell" }).symbol, "AMD"); assert.equal(normalizePick({ symbol: "AMDSell" }).bias, "short");
  assert.equal(normalizePick({ symbol: "NVDAlong" }).bias, "long");
  assert.equal(normalizePick({ symbol: "TSLASHORT" }).symbol, "TSLA"); assert.equal(normalizePick({ symbol: "TSLASHORT" }).bias, "short");
  assert.equal(normalizePick({ symbol: "BTC-USDDAY" }).symbol, "BTC-USD"); assert.equal(normalizePick({ symbol: "BTC-USDDAY" }).horizon, "day");
  assert.equal(normalizePick({ symbol: "NASDAQ:AMD" }).symbol, "AMD"); assert.equal(normalizePick({ symbol: "$tsla" }).symbol, "TSLA");
  assert.equal(normalizePick({ symbol: " msft (swing) " }).symbol, "MSFT"); assert.equal(normalizePick({ symbol: " msft (swing) " }).horizon, "swing");
  assert.equal(normalizePick({ ticker: "AAPL" }).symbol, "AAPL", "'ticker' is accepted for 'symbol'");
});
test("normalizePick: real tickers that END in a word are not cut", () => {
  for (const s of ["WDAY", "DAY", "BUY", "LONG", "SELL", "AMD", "BRK.B", "BTC-USD", "ES=F", "^VIX", "SHORT"]) assert.equal(normalizePick({ symbol: s })?.symbol, s, s);
  assert.equal(normalizePick({ symbol: "WDAY" }).horizon, undefined);
});
test("normalizePick: the pick's own fields win over glued words", () => {
  const p = normalizePick({ symbol: "AMDSell", bias: "Long", horizon: "day" });
  assert.equal(p.bias, "long"); assert.equal(p.horizon, "day");
  assert.equal(normalizePick({ symbol: "AMD", bias: "long swing" }).horizon, "swing", "a horizon word in the bias field counts");
  assert.equal(normalizePick({ symbol: "AMD", bias: "bullish" }).bias, "long"); assert.equal(normalizePick({ symbol: "AMD", bias: "Bearish" }).bias, "short");
  assert.equal(normalizePick({ symbol: "AMD", bias: "neutral" }).bias, "neutral", "an unreadable bias is left as written");
  assert.equal(normalizePick({ symbol: "AMD" }).horizon, undefined, "an absent horizon stays absent");
});
test("normalizePick: rows with no readable ticker are dropped, other fields are kept", () => {
  for (const bad of [null, undefined, "AMD", 5, [], {}, { symbol: "" }, { symbol: "   " }, { symbol: "!!!" }, { symbol: "THISISWAYTOOLONGFORATICKER" }]) assert.equal(normalizePick(bad), null, JSON.stringify(bad));
  const p = normalizePick({ symbol: "amd", score: 81, setup: "ORB", custom: { x: 1 } });
  assert.equal(p.symbol, "AMD"); assert.equal(p.score, 81); assert.equal(p.setup, "ORB"); assert.deepEqual(p.custom, { x: 1 });
  const src = { symbol: "AMDSell" }; normalizePick(src); assert.equal(src.symbol, "AMDSell", "the input is not modified");
});
test("normalizePick: reward / risk is computed from the row's own levels", () => {
  const p = normalizePick({ symbol: "AMD", bias: "long", entry: 100, stop: 98, targets: [104, 108], rr: 2 });
  assert.equal(p.rr, 2); assert.equal(p.rr_stated, undefined);
  const q = normalizePick({ symbol: "AMD", bias: "long", entry: 100, stop: 98, targets: [103], rr: 3 });
  assert.equal(q.rr, 1.5); assert.equal(q.rr_stated, 3, "the model's own figure is kept beside it when it differs");
  assert.equal(normalizePick({ symbol: "AMD", bias: "short", entry: 100, stop: 102, target: 95 }).rr, 2.5);
  assert.equal(normalizePick({ symbol: "AMD", bias: "long", entry: 100, stop: 102, targets: [105] }).rr, null, "stop on the wrong side");
  assert.equal(normalizePick({ symbol: "AMD", entry: 100, stop: 98 }).rr, null);
  assert.equal(rowRR(100, 98, 104), 2); assert.equal(rowRR(100, 102, 96), 2); assert.equal(rowRR(100, 100, 104), null); assert.equal(rowRR("100", "98", "101"), 0.5); assert.equal(rowRR(100, 98, 99), null);
});
test("normalizePicks: counts what it dropped", () => {
  const r = normalizePicks([{ symbol: "AMDSell long" }, { symbol: "" }, null, { symbol: "UPBDSWING" }, "x"]);
  assert.deepEqual(r.picks.map((p) => p.symbol), ["AMD", "UPBD"]); assert.equal(r.dropped, 3);
  assert.deepEqual(normalizePicks("nope"), { picks: [], dropped: 0 });
});
test("splitSymbol: ticker and words", () => {
  assert.deepEqual(splitSymbol("AMDSell long"), { symbol: "AMD", words: ["sell", "long"] });
  assert.deepEqual(splitSymbol("UPBDSWING"), { symbol: "UPBD", words: ["swing"] });
  assert.deepEqual(splitSymbol(""), { symbol: null, words: [] });
});

const SLOTS = [{ id: "open", label: "Opening range update", et: "09:50" }, { id: "swing", label: "Swing setups", et: "16:40" }, { id: "midday", label: "Midday check", et: "12:30" }];
const NOW = Date.parse("2026-03-10T20:00:00Z");
const row = (o) => ({ id: "b1", day: "2026-03-10", slot: "open", label: null, status: "done", cost: "$0.40", error: null, created_at: "2026-03-10 13:50:00", finished_at: "2026-03-10 13:55:00", ...o });
const AP = { enabled: true, slots: { open: true, swing: false, midday: true } };
test("routineHealth: one row per routine with its state", () => {
  const h = routineHealth([row()], SLOTS, AP, NOW), by = Object.fromEntries(h.routines.map((r) => [r.id, r]));
  assert.equal(h.routines.length, 3); assert.equal(h.autopilot_enabled, true); assert.equal(h.window_days, 7);
  assert.equal(by.open.state, "ok"); assert.equal(by.open.enabled, true); assert.equal(by.open.runs_7d, 1); assert.equal(by.open.last_cost, "$0.40"); assert.equal(by.open.last_success.day, "2026-03-10");
  assert.equal(by.swing.state, "off"); assert.equal(by.swing.enabled, false); assert.equal(by.swing.last_run, null);
  assert.equal(by.midday.state, "never", "switched on but has not run yet");
  assert.deepEqual(h.alerts, []);
});
test("routineHealth: a failed or skipped last run of an enabled routine raises an alert", () => {
  const rows = [row({ id: "b1" }), row({ id: "b2", status: "error", error: "Session not found", created_at: "2026-03-10 14:50:00", cost: null }), row({ id: "b3", slot: "midday", status: "skipped", error: "market holiday", created_at: "2026-03-10 16:30:00", cost: null })];
  const h = routineHealth(rows, SLOTS, AP, NOW), by = Object.fromEntries(h.routines.map((r) => [r.id, r]));
  assert.equal(by.open.state, "failed"); assert.equal(by.open.failures_7d, 1); assert.equal(by.open.runs_7d, 2); assert.equal(by.open.last_success.at, "2026-03-10 13:50:00"); assert.equal(by.open.last_cost, null, "the cost shown is the latest run's (the failed one has none)");
  assert.equal(by.midday.state, "skipped"); assert.equal(by.midday.skips_7d, 1);
  const sk = routineHealth([row({ id: "b1" }), row({ id: "b4", status: "skipped", created_at: "2026-03-10 15:00:00", cost: null })], SLOTS, AP, NOW).routines[0];
  assert.equal(sk.state, "skipped"); assert.equal(sk.last_cost, "$0.40", "a skipped run costs nothing: the last run that ran is shown");
  assert.deepEqual(h.alerts.map((a) => [a.slot, a.kind, a.key]), [["open", "failed", "b2:error"], ["midday", "skipped", "b3:skipped"]]);
  assert.match(h.alerts[0].text, /Opening range update: the last run \(2026-03-10\) failed: Session not found/);
});
test("routineHealth: a spending or usage limit is its own kind of alert, even on a routine that is off", () => {
  const h = routineHealth([row({ id: "b9", slot: "swing", status: "error", error: "Daily cap reached: spending cap $5", created_at: "2026-03-10 19:00:00" })], SLOTS, AP, NOW);
  assert.deepEqual(h.alerts.map((a) => [a.slot, a.kind]), [["swing", "limit"]]);
  const old = routineHealth([row({ id: "b9", slot: "swing", status: "error", error: "rate limit", created_at: "2026-03-05 19:00:00" })], SLOTS, AP, NOW);
  assert.deepEqual(old.alerts, [], "older than two days on a routine that is off: no alert");
  const on = routineHealth([row({ id: "b8", status: "error", error: "429 overloaded", created_at: "2026-03-10 19:00:00" })], SLOTS, AP, NOW);
  assert.equal(on.alerts[0].kind, "limit");
});
test("routineHealth: autopilot off means every routine is off; runs older than a week are not counted", () => {
  const h = routineHealth([row({ created_at: "2026-02-20 13:50:00", day: "2026-02-20" })], SLOTS, { enabled: false, slots: { open: true } }, NOW), open = h.routines[0];
  assert.equal(open.enabled, false); assert.equal(open.runs_7d, 0); assert.equal(open.state, "ok"); assert.equal(h.autopilot_enabled, false);
  assert.equal(routineHealth([row({ status: "running" })], SLOTS, AP, NOW).routines[0].state, "running");
  assert.equal(routineHealth([row({ created_at: "garbage" })], SLOTS, AP, NOW).routines[0].state, "never", "rows without a readable time are ignored");
});
test("isLimitError", () => {
  for (const s of ["Daily cap reached", "spending cap", "usage limit hit", "credit balance is too low", "insufficient credits", "Rate limit exceeded", "rate-limited", "HTTP 429", "Overloaded", "billing problem", "quota exceeded", "session budget"]) assert.equal(isLimitError(s), true, s);
  for (const s of ["Session not found", "Timed out after 45 minutes", "", null, undefined, "error 4290"]) assert.equal(isLimitError(s), false, String(s));
});

test("validatePromotion: 30+ out-of-sample trades AND a positive result", () => {
  assert.equal(PROMOTE_MIN_OOS_TRADES, 30);
  const ok = validatePromotion({ trades: 30, net_pct: 0.1 }); assert.equal(ok.validated, true); assert.match(ok.why, /Validated: 30 out-of-sample trades/);
  assert.equal(validatePromotion({ trades: 500, net_pct: 12.5 }).validated, true);
});
test("validatePromotion: too thin, not profitable, or unknown is never validated", () => {
  const few = validatePromotion({ trades: 29, net_pct: 40 }); assert.equal(few.validated, false); assert.match(few.why, /only 29 out-of-sample trades/);
  const bad = validatePromotion({ trades: 100, net_pct: 0 }); assert.equal(bad.validated, false); assert.match(bad.why, /not positive \(0%\)/);
  assert.equal(validatePromotion({ trades: 100, net_pct: -3 }).validated, false);
  const both = validatePromotion({ trades: 1, net_pct: -3 }); assert.match(both.why, /only 1 out-of-sample trade \(/); assert.match(both.why, / and /);
  for (const x of [null, undefined, {}, { trades: null, net_pct: null }, { trades: 100 }, { trades: 100, net_pct: NaN }, { trades: "many", net_pct: 5 }]) assert.equal(validatePromotion(x).validated, false, JSON.stringify(x));
});
