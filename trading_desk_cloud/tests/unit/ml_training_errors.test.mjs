// src/ml: training that cannot work says why, and names what it left out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, rng } from "./lib/bundle.mjs";
const E = await load("ml/engine"), T = await load("ml/train");
const bars = (n) => Array.from({ length: n }, (_, i) => ({ time: i * 86400, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
const names = (n) => ["SPY", ...Array.from({ length: n - 1 }, (_, i) => `S${i}`)];
const run = (syms, bad, seen = []) => E.loadHistory(syms, "SPY", 100, async (s) => { const b = bad[s] ?? bad["*"]; if (b instanceof Error) throw b; return b ?? bars(200); }, (s, _b, mk) => seen.push([s, mk !== null]));

test("every symbol is used once, the benchmark without itself as the market", async () => {
  const seen = []; assert.deepEqual(await run(names(4), {}, seen), []); assert.deepEqual(seen, [["SPY", false], ["S0", true], ["S1", true], ["S2", true]]);
});
test("a few symbols without enough history are left out and named", async () => {
  assert.deepEqual(await run(names(6), { S1: [], S2: bars(20) }), [{ symbol: "S1", why: "no bars" }, { symbol: "S2", why: "history too short" }]);
});
test("no benchmark, no training", async () => {
  await assert.rejects(run(names(4), { SPY: new Error("Yahoo is not available (HTTP 503).") }), /history of SPY.*could not be loaded.*HTTP 503/);
  await assert.rejects(run(names(4), { SPY: bars(10) }), /SPY.*only 10 bars/);
});
test("three failures in a row stop the run with the cause", async () => {
  const e = new Error("Yahoo is limiting requests"), seen = [];
  await assert.rejects(run(names(20), { S2: e, S3: e, S4: e }, seen), /stopped loading after 3 of 20 symbols. Yahoo is limiting requests/); assert.equal(seen.length, 3);
});
test("fewer than half the symbols is refused, and says which are missing", async () => {
  await assert.rejects(run(names(10), Object.fromEntries(names(10).slice(4).map((s) => [s, []]))), /Only 4 of 10 symbols.*S3, S4, S5, S6, S7 and 1 more \(no bars\)/);
});
test("samples from too short a period are refused in words", () => {
  const n = rng(1).n, S = Array.from({ length: 700 }, (_, i) => ({ t: 1e9 + (i % 5) * 86400, end: 1e9 + (i % 5 + 20) * 86400, sym: `S${i}`, x: T.SWING_FIT.features.map(() => n()), y: i % 3, fwd: 0, r: 0 }));
  assert.throws(() => T.trainAll(T.PROFILES.swing, S, { fast: true, features: T.SWING_FIT.features }), /labelled bars cover too short a period/);
  assert.throws(() => T.trainFilter("x", "5m", S, []), /past signals cover too short a period/);
  assert.throws(() => T.trainAll(T.PROFILES.swing, []), /Only 0 labelled bars/);
});
test("a run the server cut off is shown as failed, a fresh one as running", () => {
  const r = { at: 1000, task: "direction", market: "stocks", ok: null, note: "", ms: 0 };
  assert.match(E.runState(r, 1100).note, /running/); assert.equal(E.runState(r, 1100).ok, null);
  assert.equal(E.runState(r, 2000).ok, 0); assert.match(E.runState(r, 2000).note, /did not finish/);
  const done = { ...r, ok: 1, note: "x" }; assert.deepEqual(E.runState(done, 9999), done);
});
