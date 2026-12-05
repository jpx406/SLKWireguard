// src/deepmap.ts: a Deep Analysis rating is a view; an order needs more. Sell is not "short".
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./lib/bundle.mjs";
const { deepDecision, stagedSize } = await load("deepmap");

test("Sell with 'avoid entry ... stay in cash': no order, longs are closed", () => {
  const d = deepDecision({ rating: "Sell", trader_action: "Sell", text: "We would avoid entry here and stay in cash until the picture improves." });
  assert.equal(d.action, "none"); assert.equal(d.flatten_longs, true); assert.equal(d.block_longs, true);
});
test("Sell is never a short unless the trader says Short", () => {
  for (const trader_action of ["Sell", "Hold", "Buy", "", null, undefined]) {
    const d = deepDecision({ rating: "Sell", trader_action, text: "Momentum is fading." });
    assert.equal(d.action, "none", `trader ${trader_action}`); assert.equal(d.flatten_longs, true);
  }
  assert.equal(deepDecision({ rating: "Underweight", trader_action: "Sell", text: "" }).action, "none");
});
test("a short needs trader action Short AND no cash / avoid language", () => {
  assert.equal(deepDecision({ rating: "Sell", trader_action: "Short", text: "Breakdown below support with volume." }).action, "short");
  assert.equal(deepDecision({ rating: "Underweight", trader_action: "short", text: "" }).action, "short");
  assert.equal(deepDecision({ rating: "Sell", trader_action: "Sell short", text: "" }).action, "short");
  for (const text of ["Stay in cash.", "Avoid entry until earnings.", "Do not short this name.", "Remain in cash and wait for a base.", "Stand aside.", "Best to stay on the sidelines", "This is not a short."]) {
    const d = deepDecision({ rating: "Sell", trader_action: "Short", text });
    assert.equal(d.action, "none", text); assert.equal(d.flatten_longs, true, text);
  }
});
test("a long needs the manager (Buy / Overweight) and the trader (Buy) to agree", () => {
  const yes = deepDecision({ rating: "Buy", trader_action: "Buy", text: "Strong trend." });
  assert.equal(yes.action, "long"); assert.equal(yes.flatten_longs, false); assert.equal(yes.block_longs, false); assert.equal(yes.size_mult, 1);
  assert.equal(deepDecision({ rating: "Overweight", trader_action: "BUY", text: "" }).action, "long");
  for (const trader_action of ["Hold", "Sell", "Short", "", null]) {
    const d = deepDecision({ rating: "Buy", trader_action, text: "Strong trend." });
    assert.equal(d.action, "none", `Buy + trader ${trader_action}`); assert.equal(d.flatten_longs, false); assert.equal(d.block_longs, false);
  }
});
test("Buy with cash / wait language: no order and no new longs, but nothing is closed", () => {
  const d = deepDecision({ rating: "Buy", trader_action: "Buy", text: "Good company, but wait for a pullback before entering." });
  assert.equal(d.action, "none"); assert.equal(d.block_longs, true); assert.equal(d.flatten_longs, false);
});
test("Hold, unknown and missing ratings: no order", () => {
  for (const rating of ["Hold", "Neutral", "", null, undefined, "Strong Buy!!"]) {
    const d = deepDecision({ rating, trader_action: "Buy", text: "" });
    assert.equal(d.action, "none", String(rating)); assert.equal(d.flatten_longs, false); assert.equal(d.block_longs, false);
  }
  assert.equal(deepDecision({}).action, "none");
});
test("every decision explains itself", () => {
  for (const x of [{ rating: "Sell", trader_action: "Short" }, { rating: "Sell" }, { rating: "Buy", trader_action: "Buy" }, { rating: "Buy", trader_action: "Hold" }, { rating: "Hold" }, {}]) assert.ok(deepDecision(x).why.length > 10);
});

test("stagedSize: '35-40% of a normal position' is 0.375", () => {
  assert.equal(stagedSize("Start with 35-40% of a normal position and add on strength."), 0.375);
  assert.equal(stagedSize("35–40% of a normal position"), 0.375, "en dash");
  assert.equal(stagedSize("35% to 40% of the usual size"), 0.375);
  assert.equal(stagedSize("50% of full size"), 0.5);
  assert.equal(stagedSize("a 25% normal position"), 0.25);
  assert.equal(stagedSize("one third of the regular size"), 1, "words are not parsed");
});
test("stagedSize: no size in the text, or a nonsense one, is a full position", () => {
  assert.equal(stagedSize(""), 1); assert.equal(stagedSize(null), 1); assert.equal(stagedSize(undefined), 1);
  assert.equal(stagedSize("Revenue grew 40% year on year."), 1);
  assert.equal(stagedSize("150% of a normal position"), 1);
  assert.equal(stagedSize("0% of a normal position"), 1);
});
test("the staged size travels with the decision", () => {
  const d = deepDecision({ rating: "Buy", trader_action: "Buy", text: "Enter with 35-40% of a normal position." });
  assert.equal(d.action, "long"); assert.equal(d.size_mult, 0.375); assert.match(d.why, /38%|37%/);
  assert.equal(deepDecision({ rating: "Sell", trader_action: "Short", text: "Short at 50% of normal size." }).size_mult, 0.5);
});
