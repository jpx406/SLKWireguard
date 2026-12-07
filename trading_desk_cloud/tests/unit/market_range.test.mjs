// src/market.ts: the lookback asked of Yahoo. Intraday ranges past Yahoo's limit are refused with HTTP 422.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./lib/bundle.mjs";
const { yahooRange, MAX_DAYS } = await load("market");

test("intraday bars ask for the exact number of days, never past the limit of the bar size", () => {
  assert.equal(yahooRange(59, "5m"), "59d", "Replay's 5-minute history (was 3mo: Yahoo 422)");
  assert.equal(yahooRange(7, "1m"), "7d", "Replay's 1-minute history (was 1mo: Yahoo 422)");
  assert.equal(yahooRange(400, "5m"), `${MAX_DAYS["5m"]}d`); assert.equal(yahooRange(30, "1m"), "7d");
  assert.equal(yahooRange(3, "5m"), "3d"); assert.equal(yahooRange(700, "60m"), "700d"); assert.equal(yahooRange(0, "15m"), "1d");
});
test("daily bars keep the named ranges", () => {
  assert.equal(yahooRange(120), "6mo"); assert.equal(yahooRange(1500, "1d"), "5y"); assert.equal(yahooRange(560, "1d"), "2y"); assert.equal(yahooRange(3650, "1d"), "10y");
});
