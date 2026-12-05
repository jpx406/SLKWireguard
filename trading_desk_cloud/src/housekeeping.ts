// Database housekeeping: once a day, delete rows nothing reads any more and empty the long text of old reports.
// Conservative on purpose. Every step runs alone inside its own try/catch (a table may not exist yet), and each
// statement names real columns checked against the code that creates the table.
//
// NEVER touched here: journal, theses, thesis_ledger, watches (the user's own notes and theses), paper_accounts,
// paper_orders, paper_positions, pick_outcomes (statistics and the journal are computed from them), settings, users,
// passkeys, spend, ml_models, ml_signals, ml_runs, pattern_stats, strategy_versions, strategy_promotions,
// pine_conversions, paper_auto, tv_auto, broker_mirror.
import { getSetting, setSetting } from "./db";
import { nyNow } from "./briefs";

export type HousekeepRun = { at: number; day: string; ms: number; removed: Record<string, number>; errors: Record<string, string>; total: number };
type Step = { name: string; what: string; sql: string; args?: (now: number) => unknown[] };
const DAY = 86400;

/** name = "table" (rows deleted) or "table.column" (long text emptied, row kept). Times are unix seconds unless the column is a datetime() text. */
export const STEPS: Step[] = [
  { name: "risk_log", what: "risk gate log lines older than 60 days", sql: "DELETE FROM risk_log WHERE at < ?", args: (n) => [n - 60 * DAY] },
  // Settled only (stop / target / time / expired); the live-expectancy read uses the last 90 days.
  { name: "ml_signal_log", what: "settled candle-signal log rows older than 180 days", sql: "DELETE FROM ml_signal_log WHERE status != 'open' AND created_at < ?", args: (n) => [n - 180 * DAY] },
  { name: "council_cache", what: "cached agent-council reads older than 2 days (a read is reused for 5 minutes)", sql: "DELETE FROM council_cache WHERE at < ?", args: (n) => [n - 2 * DAY] },
  { name: "flow_prints", what: "options-flow prints older than 7 days", sql: "DELETE FROM flow_prints WHERE at < ?", args: (n) => [n - 7 * DAY] },
  { name: "flow_state", what: "options-flow snapshots older than 7 days", sql: "DELETE FROM flow_state WHERE at < ?", args: (n) => [n - 7 * DAY] },
  { name: "passkey_challenges", what: "expired passkey challenges", sql: "DELETE FROM passkey_challenges WHERE exp < ?", args: (n) => [n] },
  { name: "login_failures", what: "failed-login records older than 2 days (the lockout looks back 15 minutes)", sql: "DELETE FROM login_failures WHERE at < ?", args: (n) => [n - 2 * DAY] },
  { name: "alert_outbox", what: "queued alerts beyond the newest 500", sql: "DELETE FROM alert_outbox WHERE id <= (SELECT MAX(id) FROM alert_outbox) - 500" },
  { name: "alert_log", what: "sent alerts beyond the newest 500", sql: "DELETE FROM alert_log WHERE id <= (SELECT MAX(id) FROM alert_log) - 500" },
  { name: "alert_keys", what: "once-only alert markers older than 30 days", sql: "DELETE FROM alert_keys WHERE at < ?", args: (n) => [n - 30 * DAY] },
  // The exit calibration reads the last 180 days.
  { name: "pick_exits", what: "what-if exit rows older than 400 days", sql: "DELETE FROM pick_exits WHERE created_at < ?", args: (n) => [n - 400 * DAY] },
  // The row stays with data, picks, cost and status (statistics use them); only the long answer text goes.
  { name: "briefs.content", what: "long text of briefs older than 120 days (row, data, picks, cost and status kept)", sql: "UPDATE briefs SET content = NULL WHERE content IS NOT NULL AND created_at < datetime('now', '-120 days')" },
  { name: "deep_runs.content", what: "long text of Deep Analysis runs older than 180 days (rating, data and cost kept)", sql: "UPDATE deep_runs SET content = NULL WHERE content IS NOT NULL AND created_at < datetime('now', '-180 days')" },
  { name: "kronos_runs.content", what: "long text of Kronos forecasts older than 180 days (data, prices and scores kept)", sql: "UPDATE kronos_runs SET content = NULL WHERE content IS NOT NULL AND created_at < datetime('now', '-180 days')" },
];
// A last line of defence: no statement in this file may ever name one of these.
const PROTECTED = /\b(journal|theses|thesis_ledger|watches|paper_orders|paper_positions|paper_accounts|pick_outcomes|settings|users|passkeys)\b/i;

/** Run every step. Never throws; a missing table is "0 rows", not an error worth keeping. */
export async function housekeep(db: D1Database, nowSec = Math.floor(Date.now() / 1000)): Promise<HousekeepRun> {
  const t0 = Date.now(), removed: Record<string, number> = {}, errors: Record<string, string> = {};
  for (const s of STEPS) {
    try {
      if (PROTECTED.test(s.sql)) throw new Error("protected table");
      const r = await db.prepare(s.sql).bind(...(s.args ? s.args(nowSec) : [])).run();
      removed[s.name] = Number(r.meta?.changes ?? 0);
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      removed[s.name] = 0;
      if (!/no such table|no such column/i.test(msg)) errors[s.name] = msg.slice(0, 160);
    }
  }
  const run: HousekeepRun = { at: nowSec, day: nyNow(new Date(nowSec * 1000)).date, ms: Date.now() - t0, removed, errors, total: Object.values(removed).reduce((a, b) => a + b, 0) };
  try { await setSetting(db, "housekeeping_last", run); } catch { /* shown as never run */ }
  return run;
}
/** From the cron: once per New York day, in the hour after 03:00 (the first minutes normally; the hour tolerates missed ticks). */
export async function housekeepTick(db: D1Database, now: Date = new Date()): Promise<HousekeepRun | null> {
  const ny = nyNow(now);
  if (ny.minutes < 180 || ny.minutes >= 240) return null;
  const last = await getSetting<HousekeepRun | null>(db, "housekeeping_last_auto", null);
  if (last?.day === ny.date) return null;
  await setSetting(db, "housekeeping_last_auto", { day: ny.date }); // marked first: a slow run cannot start twice
  return housekeep(db);
}
const line = (r: HousekeepRun | null) => {
  if (!r) return "Housekeeping has not run yet. It runs every night at 03:00 New York time.";
  const parts = Object.entries(r.removed).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`), bad = Object.keys(r.errors || {});
  return `Last housekeeping ${new Date(r.at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC: ${r.total ? `${r.total} old rows cleaned (${parts.join(", ")})` : "nothing old enough to clean"}${bad.length ? `; could not clean: ${bad.join(", ")}` : ""}.`;
};
/** GET /api/housekeeping (admin). */
export async function housekeepingView(db: D1Database) {
  const last = await getSetting<HousekeepRun | null>(db, "housekeeping_last", null);
  return { last, summary: line(last), rules: STEPS.map(({ name, what }) => ({ name, what })), never: ["journal", "theses", "thesis_ledger", "watches", "paper_accounts", "paper_orders", "paper_positions", "pick_outcomes"] };
}
