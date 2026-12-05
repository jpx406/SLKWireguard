// src/strategy.ts, pure parts: the failure analyzer, the rules, their validation and the guard that keeps a rule
// set from blocking everything. A group is judged by its expectancy in R, never by its win rate alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, rng, nyTime } from "./lib/bundle.mjs";
const S = await load("strategy");
const { analyzeRows, analyzeGroups, guardRules, validateRows, ruleBlocks, sanitizeRules, rulesEmpty, hasAllow, applyScoreGate, buildProposal, EMPTY_RULES, MIN_OOS_TRADES } = S;

let seq = 0;
/** One settled plan. hour = New York hour of the scan. */
function plan(o = {}) {
  const i = seq++, day = o.day || "2026-03-10", created_at = o.created_at ?? nyTime(day, `${String(o.hour ?? 10).padStart(2, "0")}:05`) + i;
  const r = o.r ?? 0;
  return { id: `p${i}`, brief_id: `b${i}`, slot: "open", day, symbol: `S${i % 7}`, side: "long", horizon: "day", setup: "Opening range breakout", score: 75, sources: null, entry: 100, stop: 99, target: 102,
    created_at, status: r > 0 ? "win" : "loss", fill: 100, triggered_at: created_at + 300, exit_at: created_at + 3600, exit_price: 100 + r, r_result: r, mfe_r: Math.max(r, 0), mae_r: Math.min(r, 0), next_check: 0, updated_at: 0, regime: null, ...o, r: undefined, hour: undefined };
}
const many = (n, f) => Array.from({ length: n }, (_, i) => plan(typeof f === "function" ? f(i) : f));
const flagged = (a, dim, key) => a.failures.filter((f) => f.evidence?.dimension === dim && f.evidence?.key === key);

test("a group with a positive total R is never flagged, whatever its win rate", () => {
  // 30% winners at +3R, 70% losers at -1R: +6R over 30 trades
  const rows = [...many(30, (i) => ({ slot: "power", setup: "Bull flag breakout", r: i % 10 < 3 ? 3 : -1 })), ...many(30, { slot: "open", r: 0.2 })];
  const a = analyzeRows(rows), g = a.summary.groups.slot.find((x) => x.key === "power");
  assert.equal(g.win_rate, 30); assert.ok(g.sum_r > 0);
  assert.deepEqual(flagged(a, "slot", "power"), []); assert.deepEqual(flagged(a, "setup", "breakout"), []);
  assert.ok(a.keep.some((k) => k.dimension === "slot" && k.key === "power"), "it is listed under what to keep");
  for (const f of a.failures) if (f.type === "underperformance") assert.ok(f.evidence.sum_r <= 0, `flagged group with positive total: ${f.text}`);
});
test("a losing group needs 20 trades before it is called a loser", () => {
  const good = many(40, { slot: "open", r: 0.5 });
  const a19 = analyzeRows([...good, ...many(19, { slot: "midday", setup: "VWAP reclaim", r: -1 })]);
  assert.deepEqual(flagged(a19, "slot", "midday"), [], "19 straight losses: not yet");
  const a20 = analyzeRows([...good, ...many(20, { slot: "midday", setup: "VWAP reclaim", r: -1 })]);
  const f = flagged(a20, "slot", "midday");
  assert.equal(f.length, 1); assert.equal(f[0].type, "underperformance"); assert.equal(f[0].severity, "high"); assert.deepEqual(f[0].rule, { avoid_slots: ["midday"] });
  assert.equal(f[0].evidence.n, 20); assert.ok(f[0].evidence.r_high < 0);
  assert.equal(flagged(a20, "setup", "vwap").length, 1, "the same trades seen by setup");
});
test("a losing group whose upper bound reaches zero is not flagged", () => {
  const g = rng(4), noisy = many(40, () => ({ slot: "midday", r: -0.15 + 2 * g.n() }));
  const a = analyzeRows([...many(40, { slot: "open", r: 0.5 }), ...noisy]), grp = a.summary.groups.slot.find((x) => x.key === "midday");
  assert.ok(grp.sum_r < 0, "it did lose money"); assert.ok(grp.r_high >= 0, "but the range includes zero");
  assert.deepEqual(flagged(a, "slot", "midday"), []);
});
test("analyzeGroups applies exactly that rule to any dimension", () => {
  const G = (o) => ({ key: "k", n: 25, wins: 5, win_rate: 20, ci_low: 8, avg_r: -0.5, se_r: 0.1, r_low: -0.7, r_high: -0.3, profit_factor: 0.4, sum_r: -12.5, no_trigger: 0, total: 25, ...o });
  const f = (groups) => analyzeGroups(groups).failures;
  assert.equal(f({ slot: [G()] }).length, 1);
  assert.equal(f({ slot: [G({ n: 19 })] }).length, 0, "n under 20");
  assert.equal(f({ slot: [G({ r_high: 0 })] }).length, 0, "upper bound at zero");
  assert.equal(f({ slot: [G({ r_high: null })] }).length, 0, "no range");
  assert.equal(f({ slot: [G({ sum_r: 0.01, avg_r: 0, r_high: -0.1 })] }).length, 0, "positive total");
  assert.equal(f({ slot: [G({ n: 0, avg_r: null })] }).length, 0);
  assert.deepEqual(f({ hour: [G({ key: "10:00" })] })[0].rule, { avoid_hours: ["10:00"] });
  assert.deepEqual(f({ score: [G({ key: "60-69" })] })[0].rule, { min_score: 70 });
  assert.equal(analyzeGroups({ score: [G({ key: "60-69" })] }, { useScore: false }).failures[0].rule, undefined, "the score is set aside");
  assert.equal(f({ side: [G({ key: "short" })] })[0].rule, undefined, "a side is reported, not turned into a rule");
  assert.equal(f({ regime: [G({ key: "risk-off" })] })[0].type, "regime");
  assert.equal(f({ slot: [G({ avg_r: -0.2 })] })[0].severity, "medium");
});
test("allow-lists: groups that made money, only when the list leaves something out", () => {
  const rows = [...many(15, { slot: "open", r: 0.6 }), ...many(15, { slot: "power", setup: "Pullback to VWAP", hour: 15, r: -0.2 })];
  const a = analyzeRows(rows);
  assert.deepEqual(a.allow.allow_slots, ["open"]); assert.deepEqual(a.allow.allow_setups, ["gap / ORB"]); assert.deepEqual(a.allow.allow_hours, ["10:00"]);
  const all = analyzeRows(many(30, (i) => ({ slot: i % 2 ? "open" : "power", r: 0.5 })));
  assert.equal(all.allow.allow_slots, undefined, "every group is a winner: a list would say nothing");
  assert.ok(all.keep.every((k) => k.dimension !== "slot" || !k.listed));
});
test("analyzeRows: drawdown, losing streak, overtrading and no-trigger findings", () => {
  const a = analyzeRows([...many(12, { r: 1 }), ...many(11, { r: -1 }), ...many(3, { r: 1 })]);
  assert.ok(a.failures.some((f) => f.type === "drawdown" && /Worst drawdown -11R/.test(f.text)));
  assert.ok(a.failures.some((f) => f.type === "drawdown" && f.evidence.streak === 11));
  const busy = analyzeRows(many(9, { day: "2026-03-11", r: -0.3 }));
  assert.deepEqual(busy.failures.find((f) => f.type === "overtrading").rule, { max_trades_day: 5 });
  const nt = analyzeRows([...many(4, { r: 1 }), ...many(8, { status: "no_trigger", r_result: null, fill: null })]);
  assert.ok(nt.failures.some((f) => f.type === "no_trigger"));
  assert.deepEqual(analyzeRows([]).failures, []);
});

test("sanitizeRules / rulesEmpty / hasAllow", () => {
  assert.deepEqual(sanitizeRules(null), EMPTY_RULES); assert.equal(rulesEmpty(EMPTY_RULES), true); assert.equal(hasAllow(EMPTY_RULES), false);
  const r = sanitizeRules({ min_score: 150, avoid_hours: ["9", "15:30"], avoid_symbols: ["amd", " tsla "], allow_slots: ["open", ""], max_trades_day: 3.6, require_kronos: 1, junk: 1 });
  assert.equal(r.min_score, 100); assert.deepEqual(r.avoid_hours, ["09:00", "15:00"]); assert.deepEqual(r.avoid_symbols, ["AMD", "TSLA"]); assert.deepEqual(r.allow_slots, ["open"]); assert.equal(r.max_trades_day, 4); assert.equal(r.require_kronos, true);
  assert.equal(r.junk, undefined); assert.equal(rulesEmpty(r), false); assert.equal(hasAllow(r), true);
  assert.equal(sanitizeRules({ min_score: 0 }).min_score, null); assert.equal(sanitizeRules({ min_score: "x", max_trades_day: -1 }).max_trades_day, null);
});
test("ruleBlocks: avoid-lists and the minimum score block on their own", () => {
  const R = (o) => sanitizeRules(o), at = nyTime("2026-03-10", "10:20");
  assert.equal(ruleBlocks(EMPTY_RULES, { score: 10, setup: "x", slot: "open", symbol: "AMD", created_at: at }), null);
  assert.match(ruleBlocks(R({ min_score: 70 }), { score: 69 }), /score 69 under 70/); assert.equal(ruleBlocks(R({ min_score: 70 }), { score: 70 }), null);
  assert.match(ruleBlocks(R({ min_score: 70 }), {}), /under 70/, "no score counts as zero");
  assert.match(ruleBlocks(R({ avoid_setups: ["gap / ORB"] }), { setup: "Opening range breakout" }), /setup gap \/ ORB/);
  assert.match(ruleBlocks(R({ avoid_slots: ["midday"] }), { slot: "midday" }), /scan midday/);
  assert.match(ruleBlocks(R({ avoid_hours: ["10:00"] }), { created_at: at }), /hour 10:00/); assert.equal(ruleBlocks(R({ avoid_hours: ["11:00"] }), { created_at: at }), null);
  assert.match(ruleBlocks(R({ avoid_symbols: ["AMD"] }), { symbol: "amd" }), /symbol amd/);
  assert.match(ruleBlocks(R({ avoid_regimes: ["risk-off"] }), { regime: "risk-off" }), /regime/);
  assert.match(ruleBlocks(R({ avoid_sources: ["social"] }), { sources: ["insider", "social"] }), /source social/);
});
test("ruleBlocks: allow-lists work together (on at least one of them), and a missing value cannot be checked", () => {
  const R = sanitizeRules({ allow_slots: ["open"], allow_hours: ["10:00"] }), at10 = nyTime("2026-03-10", "10:20"), at14 = nyTime("2026-03-10", "14:20");
  assert.equal(ruleBlocks(R, { slot: "open", created_at: at14 }), null, "scan is on the list");
  assert.equal(ruleBlocks(R, { slot: "power", created_at: at10 }), null, "hour is on the list");
  assert.match(ruleBlocks(R, { slot: "power", created_at: at14 }), /not on the allow-list/);
  assert.equal(ruleBlocks(R, { symbol: "AMD" }), null, "nothing to check");
  assert.match(ruleBlocks(sanitizeRules({ allow_slots: ["open"], avoid_symbols: ["AMD"] }), { slot: "open", symbol: "AMD" }), /symbol/, "an avoid-list still blocks");
});

test("guardRules: an avoid-list may not name every value the desk trades", () => {
  const rows = [...many(20, { slot: "open", r: -0.2 }), ...many(20, { slot: "power", r: -1 })];
  const g = guardRules(sanitizeRules({ avoid_slots: ["open", "power"] }), rows);
  assert.deepEqual(g.rules.avoid_slots, ["power"], "the least bad one is let through"); assert.equal(g.dropped.length, 1); assert.match(g.dropped[0], /"open"/);
  const fine = guardRules(sanitizeRules({ avoid_slots: ["power"] }), rows);
  assert.deepEqual(fine.rules.avoid_slots, ["power"]); assert.deepEqual(fine.dropped, []);
});
test("guardRules: a group cannot be avoided and allowed at once, and rules that keep nothing are dropped", () => {
  const rows = many(30, { slot: "open", r: 0.3 });
  assert.deepEqual(guardRules(sanitizeRules({ avoid_slots: ["midday"], allow_slots: ["midday", "open"] }), rows).rules.allow_slots, ["open"]);
  const g = guardRules(sanitizeRules({ min_score: 90, allow_slots: ["swing"] }), rows); // every past plan scored 75 in scan "open"
  assert.ok(g.dropped.length >= 1);
  assert.ok(rows.some((o) => !ruleBlocks(g.rules, { score: o.score, setup: o.setup, slot: o.slot, symbol: o.symbol, created_at: o.created_at })), "at least one past plan would still be taken");
  const g2 = guardRules(sanitizeRules({ avoid_symbols: ["S0", "S1", "S2", "S3", "S4", "S5", "S6"] }), rows);
  assert.equal(g2.rules.avoid_symbols.length, 6);
  const input = sanitizeRules({ avoid_slots: ["open"] }); guardRules(input, rows); assert.deepEqual(input.avoid_slots, ["open"], "the input is not modified");
  assert.deepEqual(guardRules(sanitizeRules({ avoid_slots: ["open"] }), []).dropped, [], "no history: nothing to guard against");
});
test("guardRules never returns a rule set that would have taken no past plan", () => {
  const g = rng(12), slots = ["open", "power", "midday"], setups = ["Opening range breakout", "Pullback to VWAP", "Hammer reversal"];
  for (let k = 0; k < 40; k++) {
    const rows = many(40, () => ({ slot: slots[Math.floor(g.u() * 3)], setup: setups[Math.floor(g.u() * 3)], hour: 9 + Math.floor(g.u() * 6), score: 50 + Math.floor(g.u() * 50), r: g.n() }));
    const wild = sanitizeRules({ min_score: 40 + Math.floor(g.u() * 70), avoid_slots: slots.filter(() => g.u() < 0.6), avoid_setups: ["gap / ORB", "pullback", "reversal"].filter(() => g.u() < 0.6), allow_hours: ["03:00"], avoid_hours: ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"].filter(() => g.u() < 0.7) });
    const out = guardRules(wild, rows).rules;
    const kept = rows.filter((o) => !ruleBlocks(out, { score: o.score, setup: o.setup, slot: o.slot, symbol: o.symbol, sources: [], regime: null, created_at: o.created_at })).length;
    assert.ok(kept > 0, `case ${k}: ${JSON.stringify(out)}`);
  }
});

test("validateRows: a proposal that leaves under 30 recent plans is rejected automatically", () => {
  assert.equal(MIN_OOS_TRADES, 30);
  const rows = [...many(100, (i) => ({ slot: i % 2 ? "open" : "power", r: i % 2 ? 0.5 : -0.5 }))];
  const none = validateRows(rows, EMPTY_RULES);
  assert.equal(none.trades, 100); assert.equal(none.in_sample.baseline.n, 70); assert.equal(none.out_of_sample.baseline.n, 30); assert.equal(none.reject_reason, null); assert.equal(none.out_of_sample.filtered.kept_pct, 100);
  const half = validateRows(rows, sanitizeRules({ avoid_slots: ["power"] }));
  assert.equal(half.out_of_sample.filtered.n, 15); assert.match(half.reject_reason, /Rejected automatically/); assert.equal(half.verdict, "insufficient");
  const big = validateRows(many(200, (i) => ({ slot: i % 2 ? "open" : "power", r: i % 2 ? 0.5 : -0.5 })), sanitizeRules({ avoid_slots: ["power"] }));
  assert.equal(big.reject_reason, null); assert.equal(big.verdict, "improves"); assert.equal(big.out_of_sample.filtered.avg_r, 0.5); assert.equal(big.out_of_sample.baseline.avg_r, 0);
  const worse = validateRows(many(200, (i) => ({ slot: i % 2 ? "open" : "power", r: i % 2 ? 0.5 : -0.5 })), sanitizeRules({ avoid_slots: ["open"] }));
  assert.equal(worse.verdict, "worse");
});
test("applyScoreGate: when the score does not rank trades the threshold is set aside for the allow-list", () => {
  const approved = sanitizeRules({ min_score: 70, avoid_slots: ["midday"] });
  assert.deepEqual(applyScoreGate(approved, { use_score: true }, { allow_slots: ["open"] }), { rules: approved, auto: false });
  const off = applyScoreGate(approved, { use_score: false }, { allow_slots: ["open", "midday"], allow_hours: ["10"] });
  assert.equal(off.rules.min_score, null); assert.deepEqual(off.rules.allow_slots, ["open"], "minus what the approved rules avoid"); assert.deepEqual(off.rules.allow_hours, ["10:00"]); assert.equal(off.auto, true);
  const own = applyScoreGate(sanitizeRules({ min_score: 70, allow_setups: ["pullback"] }), { use_score: false }, { allow_slots: ["open"] });
  assert.deepEqual(own.rules.allow_slots, [], "an approved allow-list is not replaced"); assert.equal(own.auto, false);
  assert.deepEqual(applyScoreGate(null, { use_score: false }, {}), { rules: EMPTY_RULES, auto: false });
});
test("buildProposal: proposes avoiding a proven loser, and says so when there is nothing to propose", () => {
  const rows = []; for (let i = 0; i < 120; i++) rows.push(plan({ slot: "open", r: 0.4, day: `2026-03-${String(2 + (i % 20)).padStart(2, "0")}` }), plan({ slot: "midday", setup: "VWAP reclaim", hour: 12, r: -1, day: `2026-03-${String(2 + (i % 20)).padStart(2, "0")}` }));
  rows.sort((a, b) => a.created_at - b.created_at);
  const p = buildProposal(rows);
  assert.equal(p.error, undefined);
  assert.ok(!rulesEmpty(p.rules));
  const blocksMidday = ruleBlocks(p.rules, { score: 75, setup: "VWAP reclaim", slot: "midday", created_at: nyTime("2026-03-10", "12:05") });
  assert.ok(blocksMidday, `the losing scan is blocked (${JSON.stringify(p.rules)})`);
  assert.equal(ruleBlocks(p.rules, { score: 75, setup: "Opening range breakout", slot: "open", created_at: nyTime("2026-03-10", "10:05") }), null);
  assert.ok(p.validation.out_of_sample.filtered.avg_r > p.validation.out_of_sample.baseline.avg_r);
  assert.match(buildProposal(many(5, { r: 0.1 })).error, /Nothing to propose/);
});
