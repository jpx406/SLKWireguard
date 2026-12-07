// Deep Analysis scorecard: was the rating right? Every finished run keeps the price it was made at and is checked
// 5, 10 and 20 trading sessions later. The hit rate per rating type is shown on the Deep Analysis page and decides
// how much weight a Deep Analysis plan gets when the chart autopilot trades it:
// A rising market lifts most stocks, so "the price went up" proves little. Every return is therefore also measured
// against SPY over the same sessions (the excess return), and the weight rests on that, 10 sessions out:
//   fewer than 20 scored bullish ratings                      -> half size (unproven)
//   20 or more, under 45% beat SPY and the average is behind  -> not traded
//   20 or more, beat rate clearly above half (90% lower bound) -> full size, otherwise half size
// A "hit": Buy / Overweight and the price is higher; Sell / Underweight and it is lower; Hold and it moved under 3%.
// The gate record (deep_gate_log) keeps every swing pick the gate saw, traded or not, so the two groups can be compared.
import { candles, latestPrice } from "./market";

type Bar = { time: number; close: number };
type Run = { id: string; symbol: string; day: string; rating: string | null; price_at_run: number | null; r5: number | null; r10: number | null; r20: number | null; b5: number | null; b10: number | null; b20: number | null };
export const BENCH = "SPY";
let ready = false;
export async function ensureDeepScore(db: D1Database) {
  if (ready) return;
  for (const c of ["price_at_run REAL", "r5 REAL", "r10 REAL", "r20 REAL", "scored_at INTEGER", "b5 REAL", "b10 REAL", "b20 REAL"]) { try { await db.prepare(`ALTER TABLE deep_runs ADD COLUMN ${c}`).run(); } catch { /* exists, or the table is not there yet */ } }
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS deep_gate_log (id INTEGER PRIMARY KEY AUTOINCREMENT, brief_id TEXT NOT NULL, symbol TEXT NOT NULL, day TEXT NOT NULL,
      decision TEXT NOT NULL, reason TEXT, price REAL, r5 REAL, r10 REAL, r20 REAL, b5 REAL, b10 REAL, b20 REAL, scored_at INTEGER, created_at TEXT DEFAULT (datetime('now')))`).run();
    await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS deep_gate_log_once ON deep_gate_log (brief_id, symbol)").run();
  } catch { /* created on the next call */ }
  ready = true;
}
/** Called when a run finishes: remember the price the rating was made at. */
export async function stampPrice(db: D1Database, id: string, symbol: string) {
  try { await ensureDeepScore(db); const px = await latestPrice(symbol); if (px > 0) await db.prepare("UPDATE deep_runs SET price_at_run = ? WHERE id = ? AND price_at_run IS NULL").bind(px, id).run(); } catch { /* scored from the daily close instead */ }
}
/** Returns after 5 / 10 / 20 sessions for one run, from daily closes. Pure. */
export function forwardReturns(daily: Bar[], day: string, priceAtRun: number | null): { base: number | null; r5: number | null; r10: number | null; r20: number | null } {
  const dOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10), i = daily.findIndex((b) => dOf(b.time) >= day);
  if (i < 0) return { base: priceAtRun, r5: null, r10: null, r20: null };
  const base = priceAtRun && priceAtRun > 0 ? priceAtRun : daily[i].close, at = (k: number) => (i + k < daily.length ? Math.round((daily[i + k].close / base - 1) * 1e4) / 100 : null);
  return { base, r5: at(5), r10: at(10), r20: at(20) };
}
export const isHit = (rating: string, r: number) => (/^(buy|overweight)$/i.test(rating) ? r > 0 : /^(sell|underweight)$/i.test(rating) ? r < 0 : Math.abs(r) < 3);
/** Score the runs and the gate record whose horizons have passed (a few per call: each needs one daily-bars request;
 *  a row is looked at again at most every six hours, so the cron can call this every minute). */
export async function scoreDeep(db: D1Database, limit = 6) {
  await ensureDeepScore(db);
  let n = 0; const now = Math.floor(Date.now() / 1000);
  let bench: Bar[] | null = null; const benchBars = async () => (bench ??= ((await candles(BENCH, "1d", 230)) as Bar[]));
  const pass = async (table: "deep_runs" | "deep_gate_log", priceCol: string, where: string) => {
    let rows: { id: string | number; symbol: string; day: string; px: number | null }[] = [];
    try { rows = (await db.prepare(`SELECT id, symbol, day, ${priceCol} AS px FROM ${table} WHERE ${where} AND (r20 IS NULL OR b20 IS NULL) AND day <= date('now', '-6 days') AND day >= date('now', '-200 days') AND COALESCE(scored_at, 0) < ? ORDER BY COALESCE(scored_at, 0), day LIMIT ?`).bind(now - 6 * 3600, limit).all<{ id: string | number; symbol: string; day: string; px: number | null }>()).results; } catch { return; }
    for (const r of rows) {
      try {
        const age = Math.ceil((Date.now() - Date.parse(`${r.day}T00:00:00Z`)) / 86400000);
        const f = forwardReturns((await candles(r.symbol, "1d", age + 10)) as Bar[], r.day, r.px), b = forwardReturns(await benchBars(), r.day, null);
        await db.prepare(`UPDATE ${table} SET ${priceCol} = COALESCE(${priceCol}, ?), r5 = ?, r10 = ?, r20 = ?, b5 = ?, b10 = ?, b20 = ?, scored_at = ? WHERE id = ?`).bind(f.base, f.r5, f.r10, f.r20, b.r5, b.r10, b.r20, now, r.id).run(); n++;
      } catch { await db.prepare(`UPDATE ${table} SET scored_at = ? WHERE id = ?`).bind(now, r.id).run(); }
    }
  };
  await pass("deep_runs", "price_at_run", "status = 'done' AND rating IS NOT NULL");
  await pass("deep_gate_log", "price", "1 = 1");
  return n;
}
export type DeepGate = { mult: number; n: number; hit_pct: number | null; avg_excess: number | null; text: string };
export const GATE_MIN = 20;
/** Lower end of the 90% Wilson interval for a rate of k out of n. */
export function wilsonLow(k: number, n: number, z = 1.645) { if (!n) return 0; const p = k / n, d = 1 + (z * z) / n; return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d; }
/** n bullish ratings checked after 10 sessions, how many beat SPY, and their average excess return in %. */
export function gateFrom(n: number, beats: number, avgExcess: number | null = null): DeepGate {
  const hp = n ? Math.round((beats / n) * 100) : null, ax = avgExcess === null ? null : Math.round(avgExcess * 100) / 100, tail = ax === null ? "" : `, ${ax > 0 ? "+" : ""}${ax}% against SPY on average`;
  if (n < GATE_MIN) return { mult: 0.5, n, hit_pct: hp, avg_excess: ax, text: `Only ${n} bullish ratings have been checked against SPY after 10 sessions (${GATE_MIN} needed): Deep Analysis plans trade at half size until the record exists.` };
  if (hp! < 45 && (ax ?? -1) < 0) return { mult: 0, n, hit_pct: hp, avg_excess: ax, text: `Bullish ratings beat SPY ${hp}% of the time after 10 sessions (${n} checked${tail}): Deep Analysis plans are not auto-traded.` };
  if (wilsonLow(beats, n) > 0.5 && (ax ?? 1) > 0) return { mult: 1, n, hit_pct: hp, avg_excess: ax, text: `Bullish ratings beat SPY ${hp}% of the time after 10 sessions (${n} checked${tail}): full size.` };
  return { mult: 0.5, n, hit_pct: hp, avg_excess: ax, text: `Bullish ratings beat SPY ${hp}% of the time after 10 sessions (${n} checked${tail}): half size until the result is clearly better than a coin toss.` };
}
/** Did the gate help? Picks it let through against picks it stopped, by excess return over SPY. Pure. */
export type GateRow = { decision: string; r10: number | null; b10: number | null; r20: number | null; b20: number | null };
export function gateCompare(rows: GateRow[]) {
  const grp = (pred: (d: string) => boolean, label: string) => { const rs = rows.filter((r) => pred(r.decision)), cell = (k: "10" | "20") => { const v = rs.filter((r) => r[`r${k}`] !== null && r[`b${k}`] !== null).map((r) => r[`r${k}`]! - r[`b${k}`]!);
    return { n: v.length, avg_excess: v.length ? Math.round((v.reduce((a, x) => a + x, 0) / v.length) * 100) / 100 : null, beat_pct: v.length ? Math.round((v.filter((x) => x > 0).length / v.length) * 100) : null }; };
    return { label, picks: rs.length, d10: cell("10"), d20: cell("20") }; };
  const groups = [grp((d) => d === "approved", "Let through"), grp((d) => d === "debate", "Stopped by the debate"), grp((d) => d === "redflag", "Stopped by the red-flag check"), grp((d) => d === "ml", "Stopped by the swing model"), grp((d) => d === "no-analysis", "Stopped: no analysis was run")];
  const a = groups[0].d10, st = rows.filter((r) => r.decision !== "approved" && r.r10 !== null && r.b10 !== null).map((r) => r.r10! - r.b10!), sAvg = st.length ? st.reduce((x, y) => x + y, 0) / st.length : null;
  const verdict = a.n < GATE_MIN || st.length < GATE_MIN ? `Too early to say: ${a.n} let through and ${st.length} stopped picks have been checked after 10 sessions (${GATE_MIN} of each needed).`
    : a.avg_excess! > sAvg! ? `The gate has helped so far: picks it let through did ${a.avg_excess}% against SPY, picks it stopped ${Math.round(sAvg! * 100) / 100}%.`
    : `The gate has not helped so far: picks it let through did ${a.avg_excess}% against SPY, picks it stopped ${Math.round(sAvg! * 100) / 100}%. Consider turning the debate requirement off and keeping only the red-flag check.`;
  return { groups: groups.filter((g) => g.picks), verdict };
}
/** Record what the gate decided for one swing pick (once per scan and symbol). */
export async function logGate(db: D1Database, briefId: string, symbol: string, day: string, decision: "approved" | "debate" | "redflag" | "ml" | "no-analysis", reason: string) {
  try { await ensureDeepScore(db); let px: number | null = null; try { const v = await latestPrice(symbol); px = v > 0 ? v : null; } catch { px = null; }
    await db.prepare("INSERT OR IGNORE INTO deep_gate_log (brief_id, symbol, day, decision, reason, price) VALUES (?, ?, ?, ?, ?, ?)").bind(briefId, symbol, day, decision, reason.slice(0, 300), px).run(); } catch { /* the record is optional */ }
}
export async function deepScorecard(db: D1Database) {
  await ensureDeepScore(db);
  let rows: Run[] = [];
  try { rows = (await db.prepare("SELECT id, symbol, day, rating, price_at_run, r5, r10, r20, b5, b10, b20 FROM deep_runs WHERE status = 'done' AND rating IS NOT NULL AND day >= date('now', '-365 days') ORDER BY day DESC LIMIT 500").all<Run>()).results; } catch { rows = []; }
  const order = ["Buy", "Overweight", "Hold", "Underweight", "Sell"], cell = (rs: Run[], k: "5" | "10" | "20") => { const rk = `r${k}` as "r5", bk = `b${k}` as "b5"; const v = rs.filter((r) => r[rk] !== null); const hits = v.filter((r) => isHit(r.rating!, r[rk]!)).length;
    const x = v.filter((r) => r[bk] !== null).map((r) => r[rk]! - r[bk]!);
    return { n: v.length, hit_pct: v.length ? Math.round((hits / v.length) * 100) : null, avg_pct: v.length ? Math.round((v.reduce((a, r) => a + r[rk]!, 0) / v.length) * 100) / 100 : null,
      excess_n: x.length, avg_excess: x.length ? Math.round((x.reduce((a, y) => a + y, 0) / x.length) * 100) / 100 : null, beat_pct: x.length ? Math.round((x.filter((y) => y > 0).length / x.length) * 100) : null }; };
  const by = order.map((rating) => { const rs = rows.filter((r) => r.rating === rating); return { rating, runs: rs.length, d5: cell(rs, "5"), d10: cell(rs, "10"), d20: cell(rs, "20") }; }).filter((x) => x.runs);
  const bull = rows.filter((r) => /^(Buy|Overweight)$/.test(r.rating || "") && r.r10 !== null && r.b10 !== null), ex = bull.map((r) => r.r10! - r.b10!);
  const gate = gateFrom(bull.length, ex.filter((x) => x > 0).length, ex.length ? ex.reduce((a, x) => a + x, 0) / ex.length : null);
  let glog: GateRow[] = []; try { glog = (await db.prepare("SELECT decision, r10, b10, r20, b20 FROM deep_gate_log WHERE day >= date('now', '-365 days') LIMIT 2000").all<GateRow>()).results; } catch { glog = []; }
  return { runs: rows.length, scored: rows.filter((r) => r.r5 !== null).length, by, gate, gate_record: gateCompare(glog),
    recent: rows.slice(0, 30).map((r) => ({ symbol: r.symbol, day: r.day, rating: r.rating, price: r.price_at_run, r5: r.r5, r10: r.r10, r20: r.r20, x10: r.r10 !== null && r.b10 !== null ? Math.round((r.r10 - r.b10) * 100) / 100 : null })),
    note: `A rating counts as right when the price went the way it said: up for Buy / Overweight, down for Sell / Underweight, within 3% for Hold. "Against ${BENCH}" is the stock's return minus ${BENCH}'s over the same sessions: a rising market lifts most stocks, so only that number shows skill. Small samples say little.` };
}
export async function deepGate(db: D1Database): Promise<DeepGate> { try { return (await deepScorecard(db)).gate; } catch { return gateFrom(0, 0); } }
