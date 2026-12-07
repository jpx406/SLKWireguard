// src/redflag.ts (flagVerdict, parseRedflags) and src/deepmap.ts (mergeMemory, reportRating).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll } from "./lib/bundle.mjs";
const [{ flagVerdict, parseRedflags, redflagPrompt }, { mergeMemory, reportRating, swingGate }] = await loadAll(["redflag", "deepmap"]);

const T = "2026-11-16";
test("flagVerdict: earnings within a week stop the trade, later earnings are a note", () => {
  const soon = flagVerdict({ earnings_date: "2026-11-19", flags: [] }, T);
  assert.equal(soon.veto, true); assert.equal(soon.flags[0].kind, "earnings"); assert.match(soon.text, /2026-11-19/);
  const later = flagVerdict({ earnings_date: "2026-12-10", flags: [] }, T);
  assert.equal(later.veto, false); assert.match(later.text, /earnings on 2026-12-10/);
  assert.equal(flagVerdict({ earnings_date: "2026-11-10", flags: [] }, T).veto, false, "earnings already reported");
  assert.equal(flagVerdict({ earnings_date: "soon", flags: [] }, T).veto, false, "a guessed date is ignored");
  assert.equal(flagVerdict({}, T).text, "no red flag found"); assert.equal(flagVerdict(null, T).veto, false);
});
test("flagVerdict: a flag needs a known kind, a recent date and a source", () => {
  const f = (o) => flagVerdict({ flags: [{ kind: "offering", text: "priced a $500M offering", date: "2026-11-13", source: "sec.gov 424B5", ...o }] }, T);
  assert.equal(f({}).veto, true);
  assert.equal(f({ source: "" }).veto, false, "no source");
  assert.equal(f({ date: null }).veto, false, "no date");
  assert.equal(f({ date: "2026-10-01" }).veto, false, "an old story");
  assert.equal(f({ kind: "downgrade" }).veto, false, "an analyst downgrade is not a flag");
  assert.equal(f({ text: "" }).veto, false);
  assert.equal(flagVerdict({ flags: [{ kind: "earnings", text: "x", date: T, source: "y" }] }, T).veto, false, "earnings only count through earnings_date");
});
test("parseRedflags: reads the last json block and keeps only the symbols that were asked", () => {
  const txt = 'notes\n```json\n{"checks":[{"symbol":"nvda","earnings_date":"2026-11-19","flags":[]},{"symbol":"XYZ","flags":[]},{"symbol":"AAPL","earnings_date":null,"flags":[]}]}\n```';
  const r = parseRedflags(txt, ["NVDA", "AAPL", "MSFT"], T);
  assert.deepEqual(Object.keys(r).sort(), ["AAPL", "NVDA"]); assert.equal(r.NVDA.veto, true); assert.equal(r.AAPL.veto, false);
  assert.equal(parseRedflags("no json here", ["NVDA"], T), null); assert.equal(parseRedflags("```json\n{\"x\":1}\n```", ["NVDA"], T), null);
});
test("redflagPrompt: names every symbol and forbids opinions and orders", () => {
  const p = redflagPrompt(["NVDA", "AAPL"], T, "{}");
  assert.match(p, /NVDA, AAPL/); assert.match(p, /Do not give an opinion/); assert.match(p, /do not place orders/);
});

const SEP = "\n\n<!-- ENTRY_END -->\n\n";
const pend = (d, t) => `[${d} | ${t} | Buy | pending]\n\nDECISION:\nbuy ${t}`;
const done = (d, t) => `[${d} | ${t} | Buy | +2.0% | +1.0% | 5d]\n\nDECISION:\nbuy ${t}\n\nREFLECTION:\nworked`;
test("mergeMemory: runs that started from the same copy do not overwrite each other", () => {
  const base = pend("2026-11-10", "AAPL") + SEP;
  const a = base + pend("2026-11-16", "NVDA") + SEP, b = base + pend("2026-11-16", "MSFT") + SEP;
  const m = mergeMemory(mergeMemory(base, a), b);
  assert.equal(m.split("<!-- ENTRY_END -->").filter((x) => x.trim()).length, 3);
  assert.match(m, /NVDA/); assert.match(m, /MSFT/); assert.ok(m.endsWith(SEP));
});
test("mergeMemory: a settled entry beats the pending one, whichever arrives last", () => {
  const p = pend("2026-11-10", "AAPL") + SEP, s = done("2026-11-10", "AAPL") + SEP;
  for (const m of [mergeMemory(p, s), mergeMemory(s, p)]) { assert.match(m, /REFLECTION/); assert.doesNotMatch(m, /pending/); assert.equal(m.split("<!-- ENTRY_END -->").filter((x) => x.trim()).length, 1); }
  assert.equal(mergeMemory("", ""), ""); assert.equal(mergeMemory("", p), p);
  assert.ok(mergeMemory(pend("2026-11-12", "B") + SEP, pend("2026-11-10", "A") + SEP).indexOf("| A |") < mergeMemory(pend("2026-11-12", "B") + SEP, pend("2026-11-10", "A") + SEP).indexOf("| B |"), "oldest first");
});
test("reportRating: the report header line, not the prose", () => {
  assert.equal(reportRating("# Trading Analysis Report: NVDA\n\n- Analysis date: 2026-11-16\n- Rating: Overweight\n"), "Overweight");
  assert.equal(reportRating("- Rating: **buy**"), "Buy"); assert.equal(reportRating("I would rate it a Buy."), null); assert.equal(reportRating(""), null);
});

test("swingGate: the red-flag check stops a long, the debate must agree when it is required", () => {
  const ok = { state: "done", action: "long", mult: 0.5, rating: "Buy", why: "Manager (Buy) and trader (Buy) agree." }, veto = { veto: true, text: "earnings: reports on 2026-11-19" }, clear = { veto: false, text: "no red flag found" };
  assert.deepEqual(swingGate({ symbol: "A", long: true, flag: veto, debate: true, verdict: ok }), { decision: "redflag", why: veto.text, mult: 0 }, "a red flag beats an agreeing debate");
  assert.equal(swingGate({ symbol: "A", long: true, flag: clear, debate: false }).decision, "approved");
  assert.equal(swingGate({ symbol: "A", long: true, flag: null, debate: false }).mult, 1, "no check answered: the pick is not stopped");
  const a = swingGate({ symbol: "A", long: true, flag: clear, debate: true, verdict: ok }); assert.equal(a.decision, "approved"); assert.equal(a.mult, 0.5);
  assert.equal(swingGate({ symbol: "A", long: true, debate: true, verdict: { ...ok, action: "none", why: "Rated Hold: no order." } }).decision, "debate");
  assert.equal(swingGate({ symbol: "A", long: true, debate: true, verdict: { ...ok, mult: 0 } }).decision, "debate", "the scorecard switched Deep Analysis off");
  assert.equal(swingGate({ symbol: "A", long: true, debate: true, verdict: null }).decision, "no-analysis");
  assert.equal(swingGate({ symbol: "A", long: true, debate: true, verdict: { ...ok, state: "running" } }).decision, "no-analysis");
  assert.match(swingGate({ symbol: "A", long: true, debate: true, verdict: { state: "none", action: "none", mult: 0, rating: "Buy", why: "out of date" } }).why, /out of date/);
  assert.equal(swingGate({ symbol: "A", long: false, flag: veto, debate: false }).decision, "approved", "the check is about longs");
});
