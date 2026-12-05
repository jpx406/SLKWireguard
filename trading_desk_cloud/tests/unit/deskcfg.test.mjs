// src/deskcfg.ts: the one desk config (defaults, clamping) and the pure helpers every automatic path uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./lib/bundle.mjs";
const { DEFAULT_DESK, DESK_BOUNDS, SOURCES, sanitizeDesk, inBlackout, sourceOf, entryTypeOf } = await load("deskcfg");

test("DEFAULT_DESK: the documented defaults", () => {
  const want = { max_trades_per_day: 10, max_concurrent: 5, max_entries_per_symbol_per_day: 2, cooldown_after_stop_min: 30, daily_loss_halt_pct: 1, weekly_loss_halt_pct: 3,
    crypto_autotrade: false, kronos_gate: false, max_chase_atr: 0.3, risk_min_pct: 0.25, max_notional_pct: 20, stop_slippage_pct: 0.05 };
  for (const [k, v] of Object.entries(want)) assert.equal(DEFAULT_DESK[k], v, k);
  assert.deepEqual(DEFAULT_DESK.candle_grades_allowed, ["A"]);
  assert.deepEqual(DEFAULT_DESK.signal_blackout_ny, ["09:30-10:30"]);
  assert.deepEqual(DEFAULT_DESK.sources_off, []);
  assert.equal(DEFAULT_DESK.exit_model, "scale");
  assert.equal(DEFAULT_DESK.copy_hold_days, 10);
  assert.equal(DEFAULT_DESK.confirm_minutes, 5);
});
test("DEFAULT_DESK lies inside its own bounds and survives sanitizeDesk unchanged", () => {
  for (const [k, [lo, hi]] of Object.entries(DESK_BOUNDS)) assert.ok(DEFAULT_DESK[k] >= lo && DEFAULT_DESK[k] <= hi, `${k} within ${lo}..${hi}`);
  assert.deepEqual(sanitizeDesk(DEFAULT_DESK), DEFAULT_DESK);
  assert.deepEqual(sanitizeDesk({}), DEFAULT_DESK);
  assert.deepEqual(sanitizeDesk(null), DEFAULT_DESK);
  assert.deepEqual(sanitizeDesk("nonsense"), DEFAULT_DESK);
});
test("sanitizeDesk clamps every number to its bounds", () => {
  for (const [k, [lo, hi]] of Object.entries(DESK_BOUNDS)) {
    assert.equal(sanitizeDesk({ [k]: hi + 1000 })[k], hi, `${k} above the maximum`);
    assert.equal(sanitizeDesk({ [k]: lo - 1000 })[k], lo, `${k} below the minimum`);
  }
  assert.equal(sanitizeDesk({ max_trades_per_day: 999 }).max_trades_per_day, 200);
  assert.equal(sanitizeDesk({ max_trades_per_day: 0 }).max_trades_per_day, 1);
  assert.equal(sanitizeDesk({ max_notional_pct: 500 }).max_notional_pct, 100);
  assert.equal(sanitizeDesk({ stop_slippage_pct: -1 }).stop_slippage_pct, 0);
});
test("sanitizeDesk ignores values that are not numbers and keeps the base", () => {
  for (const bad of ["abc", "", null, undefined, NaN, Infinity, {}]) assert.equal(sanitizeDesk({ max_concurrent: bad }).max_concurrent, 5, `max_concurrent=${String(bad)}`);
  assert.equal(sanitizeDesk({ max_concurrent: "7" }).max_concurrent, 7, "numeric strings are accepted");
  assert.equal(sanitizeDesk({ risk_min_pct: 0.123456 }).risk_min_pct, 0.123, "rounded to 3 decimals");
  const base = sanitizeDesk({ max_concurrent: 9, crypto_autotrade: true });
  const next = sanitizeDesk({ max_trades_per_day: 3 }, base);
  assert.equal(next.max_concurrent, 9, "a patch keeps the rest of the base");
  assert.equal(next.crypto_autotrade, true);
  assert.equal(next.max_trades_per_day, 3);
});
test("sanitizeDesk: switches only accept booleans", () => {
  assert.equal(sanitizeDesk({ crypto_autotrade: true }).crypto_autotrade, true);
  assert.equal(sanitizeDesk({ crypto_autotrade: "true" }).crypto_autotrade, false);
  assert.equal(sanitizeDesk({ crypto_autotrade: 1 }).crypto_autotrade, false);
  assert.equal(sanitizeDesk({ kronos_gate: true }).kronos_gate, true);
  assert.equal(sanitizeDesk({ kronos_gate: "yes" }).kronos_gate, false);
});
test("sanitizeDesk filters lists", () => {
  assert.deepEqual(sanitizeDesk({ candle_grades_allowed: ["A", "B", "Z", "a", "B", 7] }).candle_grades_allowed, ["A", "B"]);
  assert.deepEqual(sanitizeDesk({ candle_grades_allowed: "A" }).candle_grades_allowed, ["A"], "not a list: unchanged");
  assert.deepEqual(sanitizeDesk({ candle_grades_allowed: [] }).candle_grades_allowed, [], "an empty list is allowed");
  assert.deepEqual(sanitizeDesk({ signal_blackout_ny: ["09:30-10:30", "25:00-26:00", "9:30-10:30", "15:45-16:00", "junk"] }).signal_blackout_ny, ["09:30-10:30", "15:45-16:00"]);
  assert.deepEqual(sanitizeDesk({ sources_off: ["routine", "copy", "manual", "nope", "routine"] }).sources_off, ["routine", "copy"]);
  assert.deepEqual(sanitizeDesk({ candle_patterns_blocked: ["hammer", "x", "bad name", "drop;table", " doji "] }).candle_patterns_blocked, ["hammer", "doji"]);
  assert.equal(sanitizeDesk({ candle_patterns_research: Array.from({ length: 100 }, (_, i) => "pattern" + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26))) }).candle_patterns_research.length, 60, "lists are capped at 60");
  assert.deepEqual([...SOURCES], ["routine", "copy", "chart_signal", "chart_plan", "deep", "strategy"]);
});
test("sanitizeDesk: exit_model is fixed or scale only, and the defaults are not mutated", () => {
  assert.equal(sanitizeDesk({ exit_model: "fixed" }).exit_model, "fixed");
  assert.equal(sanitizeDesk({ exit_model: "martingale" }).exit_model, "scale");
  const before = JSON.stringify(DEFAULT_DESK);
  const out = sanitizeDesk({ sources_off: ["deep"], max_concurrent: 1 });
  out.sources_off.push("x");
  assert.equal(JSON.stringify(DEFAULT_DESK), before);
  assert.equal(sanitizeDesk({ unknown_key: 5 }).unknown_key, undefined, "unknown keys are dropped");
});

test("inBlackout: start inclusive, end exclusive", () => {
  const w = ["09:30-10:30"];
  assert.equal(inBlackout(w, 569), false);
  assert.equal(inBlackout(w, 570), true);
  assert.equal(inBlackout(w, 629), true);
  assert.equal(inBlackout(w, 630), false);
  assert.equal(inBlackout([], 600), false);
  assert.equal(inBlackout(["09:30-10:30", "15:30-16:00"], 945), true);
  assert.equal(inBlackout(["09:30-10:30", "15:30-16:00"], 800), false);
});

test("sourceOf maps an order to the part of the desk that placed it", () => {
  assert.equal(sourceOf({ source: "manual" }), "manual");
  assert.equal(sourceOf({}), "manual");
  assert.equal(sourceOf({ source: "tv", note: "anything" }), "strategy");
  assert.equal(sourceOf({ source: "auto", note: "Opening range update: ORB" }), "routine");
  assert.equal(sourceOf({ source: "auto", note: "Winners / copy desk (follow proven buyers): insider cluster" }), "copy");
  assert.equal(sourceOf({ source: "auto", note: "Something from the copy desk" }), "copy");
  assert.equal(sourceOf({ source: "auto", note: "Deep Analysis: Buy" }), "deep");
  assert.equal(sourceOf({ source: "auto", note: null }), "routine");
  assert.equal(sourceOf({ source: "chart", note: "Chart auto (signal): hammer" }), "chart_signal");
  assert.equal(sourceOf({ source: "chart", note: "Chart auto (Deep Analysis)" }), "deep");
  assert.equal(sourceOf({ source: "chart", note: "Chart auto (Winners)" }), "copy");
  assert.equal(sourceOf({ source: "chart", note: "Chart auto (plan)" }), "chart_plan");
});

const et = (o) => entryTypeOf({ side: "long", entry: 100, ...o });
test("entryTypeOf: breakout words wait for a close beyond the trigger", () => {
  for (const setup of ["Opening range breakout", "ORB long", "Gap and go", "gap-and-go continuation", "Breakout above the pre-market high", "Flag break", "VWAP reclaim", "New high momentum", "Close above 101"]) assert.equal(et({ setup }), "stop_on_close", setup);
});
test("entryTypeOf: pullback and reversal words are 'the most to pay'", () => {
  for (const setup of ["Pullback to VWAP", "pull-back to the 20 EMA", "Hammer reversal at support", "Oversold bounce", "Dip buy", "Mean reversion fade", "Retest of the range"]) assert.equal(et({ setup }), "limit", setup);
  // the words win over geometry: a pullback plan with its entry above the market is still a limit
  assert.equal(et({ setup: "Pullback to VWAP", entry: 101, last: 100 }), "limit");
  assert.equal(et({ setup: "Opening range breakout", entry: 99, last: 100 }), "stop_on_close");
});
test("entryTypeOf: a plan that names both a pullback and a breakout is a breakout", () => {
  assert.equal(et({ setup: "Pullback, then breakout above the flag" }), "stop_on_close");
  assert.equal(et({ setup: "Retest, buy the close above 101" }), "stop_on_close");
});
test("entryTypeOf: no words, so geometry decides", () => {
  assert.equal(et({ entry: 101, last: 100 }), "stop_on_close", "long trigger above the market");
  assert.equal(et({ entry: 100, last: 100 }), "limit", "long trigger at the market");
  assert.equal(et({ entry: 99, last: 100 }), "limit", "long trigger below the market");
  assert.equal(et({ entry: 100.04, last: 100 }), "limit", "within 0.05% counts as at the market");
  assert.equal(et({ side: "short", entry: 99, last: 100 }), "stop_on_close", "short trigger below the market");
  assert.equal(et({ side: "short", entry: 100, last: 100 }), "limit");
  assert.equal(et({ side: "short", entry: 101, last: 100 }), "limit");
  assert.equal(et({ entry: 101 }), "limit", "no price known");
  assert.equal(et({ entry: 101, last: null, setup: "" }), "limit");
});
test("entryTypeOf: an explicit entry_type wins over words, slot and geometry", () => {
  assert.equal(et({ entry_type: "limit", setup: "Opening range breakout", entry: 101, last: 100 }), "limit");
  assert.equal(et({ entry_type: "stop", setup: "Pullback" }), "stop");
  assert.equal(et({ entry_type: "stop_on_close", setup: "Pullback", entry: 99, last: 100 }), "stop_on_close");
  assert.equal(et({ entry_type: "Stop on close", setup: "Pullback" }), "stop_on_close");
  assert.equal(et({ entry_type: "STOP-ON-CLOSE" }), "stop_on_close");
  assert.equal(et({ entry_type: "limit", slot: "winners" }), "limit");
  assert.equal(et({ entry_type: "market", setup: "Pullback" }), "limit", "an unknown type falls through to the words");
});
test("entryTypeOf: the copy desk (slot winners) waits for a close", () => {
  assert.equal(et({ slot: "winners" }), "stop_on_close");
  assert.equal(et({ slot: "winners", setup: "Insider cluster buy", entry: 99, last: 100 }), "stop_on_close");
  assert.equal(et({ slot: "open", setup: "Insider cluster buy", entry: 99, last: 100 }), "limit");
});
