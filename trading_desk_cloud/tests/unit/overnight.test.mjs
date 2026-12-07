// src/briefs.ts: the exchanges' overnight session (21:00 to 04:00 New York, live since 2026-12-06) and what the desk does with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./lib/bundle.mjs";
const B = await load("briefs");
const at = (date, weekday, hhmm) => ({ date, weekday, minutes: +hhmm.slice(0, 2) * 60 + +hhmm.slice(3) });

test("overnight session: Sunday to Thursday nights, 21:00 to 04:00, after a pause from 20:00", () => {
  assert.equal(B.overnightSession(at("2026-12-06", "Sun", "20:59")), false);
  assert.equal(B.overnightSession(at("2026-12-06", "Sun", "21:00")), true, "the first session");
  assert.equal(B.overnightSession(at("2026-12-07", "Mon", "03:59")), true);
  assert.equal(B.overnightSession(at("2026-12-07", "Mon", "04:00")), false, "pre-market on the exchanges");
  assert.equal(B.overnightSession(at("2026-12-07", "Mon", "20:30")), false, "the one-hour pause");
  assert.equal(B.overnightSession(at("2026-12-10", "Thu", "23:00")), true);
  assert.equal(B.overnightSession(at("2026-12-11", "Fri", "02:00")), true, "Thursday night runs into Friday morning");
});
test("overnight session: none on Friday or Saturday night, on the eve of a holiday, or before the launch", () => {
  assert.equal(B.overnightSession(at("2026-12-11", "Fri", "22:00")), false);
  assert.equal(B.overnightSession(at("2026-12-12", "Sat", "02:00")), false);
  assert.equal(B.overnightSession(at("2026-12-12", "Sat", "22:00")), false);
  assert.equal(B.overnightSession(at("2026-12-24", "Thu", "22:00")), false, "Christmas Eve: the next day is a holiday");
  assert.equal(B.overnightSession(at("2026-12-25", "Fri", "02:00")), false);
  assert.equal(B.overnightSession(at("2026-12-31", "Thu", "22:00")), false, "New Year's Eve");
  assert.equal(B.overnightSession(at("2027-01-18", "Mon", "22:00")), true, "the evening of a Monday holiday opens Tuesday's trade date");
  assert.equal(B.overnightSession(at("2026-12-03", "Thu", "22:00")), false, "before 6 December 2026");
});
test("the desk does not trade overnight: the phase stays closed, bars are out of session, orders belong to the next day", () => {
  for (const ny of [at("2026-12-06", "Sun", "22:00"), at("2026-12-08", "Tue", "02:00"), at("2026-12-08", "Tue", "21:30")]) assert.equal(B.marketPhase(ny), "closed");
  assert.equal(B.orderDay(at("2026-12-06", "Sun", "22:00")), "2026-12-07");
  assert.equal(B.orderDay(at("2026-12-08", "Tue", "21:30")), "2026-12-09", "an overnight trade carries the next trade date");
  assert.equal(B.orderDay(at("2026-12-09", "Wed", "02:00")), "2026-12-09");
  assert.equal(B.inSession(Date.UTC(2026, 11, 8, 7, 0) / 1000), false, "02:00 New York");
  assert.equal(B.inSession(Date.UTC(2026, 11, 8, 12, 0) / 1000), true, "07:00 New York");
  assert.equal(B.inSession(Date.UTC(2026, 11, 9, 2, 30) / 1000), false, "21:30 New York");
});
