// src/market.ts: what a failed or empty Yahoo answer turns into. No network: fetch and the edge cache are stand-ins.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { load } from "./lib/bundle.mjs";

let answers = [], calls = [], stored = 0;
globalThis.caches = { default: { match: async () => undefined, put: async () => { stored++; } } };
globalThis.fetch = async (url) => { calls.push(String(url)); const a = answers.length > 1 ? answers.shift() : answers[0]; if (a instanceof Error) throw a; return new Response(typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status, headers: a.headers }); };
const fail = (status, description, headers = {}) => ({ status, headers, body: { chart: { result: null, error: description ? { description } : null } } });
const good = (result) => ({ status: 200, body: { chart: { result: [result], error: null } } });
const one = good({ meta: {}, timestamp: [100, 200], indicators: { quote: [{ open: [1, null], high: [2, null], low: [1, null], close: [2, null], volume: [5, null] }] } });
let M;
beforeEach(async () => { answers = []; calls = []; stored = 0; M ??= await load("market"); });
const err = async (fn) => { try { await fn(); } catch (e) { return e; } assert.fail("expected an error"); };

test("an unknown symbol is named, answered with 404, and not retried", async () => {
  answers = [fail(404, "No data found, symbol may be delisted")];
  const e = await err(() => M.candles("NOPE", "5m", 59));
  assert.equal(e.kind, "symbol"); assert.match(e.message, /no data for NOPE/); assert.equal(M.marketStatus(e), 404); assert.equal(calls.length, 1); assert.equal(stored, 0);
});
test("a refused lookback keeps Yahoo's own reason and is not retried", async () => {
  answers = [fail(422, "5m data not available")];
  const e = await err(() => M.candles("SPCX", "5m", 59));
  assert.equal(e.kind, "range"); assert.match(e.message, /SPCX \(HTTP 422\): 5m data not available/); assert.equal(calls.length, 1); assert.match(calls[0], /range=59d/);
});
test("one outage is retried and the retry's answer is used", async () => {
  answers = [fail(503), one];
  assert.deepEqual(await M.candles("AAA", "1d", 30), [{ time: 100, open: 1, high: 2, low: 1, close: 2, volume: 5 }]);
  assert.equal(calls.length, 2); assert.equal(stored, 1, "only the good answer is cached");
});
test("a long Retry-After is not waited for", async () => {
  answers = [fail(429, "", { "Retry-After": "60" })];
  const e = await err(() => M.candles("AAA", "1d", 30)); assert.equal(e.kind, "rate"); assert.equal(calls.length, 1);
});
test("a lasting rate limit says so, and stops further retries for a while", async () => {
  answers = [{ status: 429, body: "Too Many Requests" }];
  const e = await err(() => M.candles("AAA", "1d", 30));
  assert.equal(e.kind, "rate"); assert.match(e.message, /limiting requests.*429.*try again/); assert.equal(M.marketStatus(e), 503); assert.equal(calls.length, 2);
  await err(() => M.candles("BBB", "1d", 30)); assert.equal(calls.length, 3, "no second retry while the limit lasts");
});
test("an empty range is no bars, not an error", async () => {
  for (const r of [{ meta: {} }, { meta: {}, indicators: { quote: [{}] } }, { meta: {}, timestamp: [], indicators: { quote: [{ open: [], high: [], low: [], close: [], volume: [] }] } }]) { answers = [good(r)]; assert.deepEqual(await M.candles("AAA", "5m", 5), []); }
});
test("a page that is not JSON, an empty result and a dead connection are all explained", async () => {
  answers = [{ status: 200, body: "<html>" }]; assert.match((await err(() => M.candles("AAA", "1d"))).message, /no usable data for AAA/);
  answers = [{ status: 200, body: { chart: { result: [], error: null } } }]; assert.equal((await err(() => M.candles("AAA", "1d"))).kind, "down");
  answers = [new TypeError("fetch failed")]; assert.match((await err(() => M.candles("AAA", "1d"))).message, /could not be reached/);
});
test("quotes: one bad symbol does not spoil the others, and quotes are never retried", async () => {
  answers = [fail(404), one];
  const q = await M.quotes(["NOPE", "AAA"]); assert.match(q[0].error, /no data for NOPE/); assert.equal(q[1].error, undefined); assert.equal(calls.length, 2);
});
