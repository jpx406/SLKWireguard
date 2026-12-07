// The range job. A forecast model is no longer asked "up or down?" (nothing published shows these models can tell):
// it is asked how far the price is likely to travel over the holding period. That can be checked, and a swing desk can
// act on it:
//   · a forecast that expects clearly more movement than the stock has shown lately widens the stop (the size shrinks
//     with it, because the size is set from the dollars at risk);
//   · a target the forecast says is almost never reached is not traded;
//   · every plan shows the chance of reaching its target and of hitting its stop.
// Two models make the forecast on the same bars: Kronos (in the sandbox, paid) and the built-in bootstrap (free). They
// are scored as a pair on the 10-90% band of the final close: how often the price landed inside it (80% is right) and
// the interval score (narrow and right beats wide and right; a miss costs more the further out it is). The range may
// touch a trade only from a source with a record; Kronos is that source only while it beats the built-in model.
import type { Env } from "./env";
import { ensureKronos, RANGE_PROBS, runBuiltin, startKronos, type Forecast } from "./kronos";
import { deskConfig } from "./deskcfg";
import { nyNow } from "./briefs";
import { isCrypto } from "./market";

export const RANGE_MIN_N = 30;
const ALPHA = 0.2; // a 10-90% band leaves 20% outside
/** Interval (Winkler) score of a band [lo, hi] for an outcome y: the width plus a penalty for a miss. Lower is better. */
export function intervalScore(lo: number, hi: number, y: number, alpha = ALPHA) { return hi - lo + (y < lo ? (2 / alpha) * (lo - y) : y > hi ? (2 / alpha) * (y - hi) : 0); }

export type RangeRow = { model: "Kronos" | "Built-in"; lo: number; hi: number; actual: number; base?: { lo: number; hi: number } | null };
export type ModelRange = { n: number; coverage_pct: number | null; score: number | null; width_pct: number | null; calib: number };
/** The factor that would have put 80% of the outcomes inside the band (1 = already right, above 1 = the band was too narrow). */
export function calibration(rows: { lo: number; hi: number; actual: number }[]): number {
  const r = rows.map((x) => { const mid = (x.lo + x.hi) / 2, half = (x.hi - x.lo) / 2; return half > 0 ? Math.abs(x.actual - mid) / half : null; }).filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (r.length < RANGE_MIN_N) return 1;
  return Math.round(Math.min(2.5, Math.max(0.4, r[Math.floor(0.8 * (r.length - 1))])) * 100) / 100;
}
function summarize(rows: { lo: number; hi: number; actual: number }[]): ModelRange {
  const n = rows.length, r2 = (v: number) => Math.round(v * 100) / 100;
  if (!n) return { n: 0, coverage_pct: null, score: null, width_pct: null, calib: 1 };
  return { n, coverage_pct: Math.round((rows.filter((x) => x.actual >= x.lo && x.actual <= x.hi).length / n) * 100), score: r2(rows.reduce((a, x) => a + intervalScore(x.lo, x.hi, x.actual), 0) / n),
    width_pct: r2(rows.reduce((a, x) => a + (x.hi - x.lo), 0) / n), calib: calibration(rows) };
}
export type RangeStatus = { source: "Kronos" | "Built-in" | null; calib: number; text: string; models: Record<string, ModelRange>; paired: { n: number; kronos: number | null; builtin: number | null } };
/** Which model's range may be used, from the scored daily forecasts. Pure. */
export function rangeStatus(rows: RangeRow[]): RangeStatus {
  const k = rows.filter((r) => r.model === "Kronos"), b = rows.filter((r) => r.model === "Built-in"), km = summarize(k), bm = summarize(b);
  const pairs = k.filter((r) => r.base), pk = summarize(pairs), pb = summarize(pairs.map((r) => ({ lo: r.base!.lo, hi: r.base!.hi, actual: r.actual })));
  const paired = { n: pairs.length, kronos: pk.score, builtin: pb.score }, models = { Kronos: km, "Built-in": bm };
  // The built-in model's own bands, plus the ones it made next to every Kronos run, are its record.
  const ball = [...b, ...pairs.map((r) => ({ lo: r.base!.lo, hi: r.base!.hi, actual: r.actual }))], bAll = summarize(ball);
  if (pairs.length >= RANGE_MIN_N && pk.score! < pb.score!) return { source: "Kronos", calib: km.calib, models, paired,
    text: `Kronos' range has beaten the built-in model on ${pairs.length} forecasts made on the same bars (interval score ${pk.score} against ${pb.score}; lower is better). Its range is used, ${km.calib === 1 ? "as it is" : `scaled by ${km.calib}`}.` };
  if (bAll.n >= RANGE_MIN_N) return { source: "Built-in", calib: bAll.calib, models, paired,
    text: `${pairs.length >= RANGE_MIN_N ? `Kronos' range has not beaten the built-in model on ${pairs.length} paired forecasts (interval score ${pk.score} against ${pb.score}; lower is better). ` : `Kronos has ${pairs.length} paired range forecasts scored (${RANGE_MIN_N} needed). `}The built-in range is used: ${bAll.coverage_pct}% of ${bAll.n} outcomes landed inside its 10-90% band (80% is right)${bAll.calib === 1 ? "" : `, so it is scaled by ${bAll.calib}`}.` };
  return { source: null, calib: 1, models, paired, text: `No range has a record yet: ${bAll.n} built-in and ${pairs.length} paired Kronos daily forecasts have been scored (${RANGE_MIN_N} needed). The range is shown for information and changes no trade.` };
}

/** Chance that the best (or worst) point of the path is at least x% away, from the five stored quantiles. */
export function reachProb(q: number[] | undefined, x: number, scale = 1): number | null { const v = reachRaw(q, x, scale); return v === null ? null : Math.round(v * 1e6) / 1e6; }
function reachRaw(q: number[] | undefined, x: number, scale = 1): number | null {
  if (!q || q.length !== RANGE_PROBS.length || !(x > 0)) return null;
  const v = q.map((y) => y * scale), p = RANGE_PROBS.map((f) => 1 - f); // P(max >= v[i]) = p[i]
  if (x <= v[0]) return Math.min(1, p[0] + (1 - p[0]) * (1 - x / Math.max(v[0], 1e-9))); // between "certain at 0" and the median
  for (let i = 1; i < v.length; i++) if (x <= v[i]) { const w = (x - v[i - 1]) / Math.max(v[i] - v[i - 1], 1e-9); return p[i - 1] + (p[i] - p[i - 1]) * w; }
  const last = v[v.length - 1], pl = p[p.length - 1]; // beyond the last point: fall off as fast as the tail did
  return Math.max(0, pl * Math.exp(-(x - last) / Math.max(last - v[v.length - 2], last * 0.1, 1e-9)));
}
export type RangeFc = Pick<Forecast, "interval" | "pred_len" | "last_close" | "band_pct" | "up_q" | "down_q" | "hist_sigma_pct" | "model">;
export type RangeAdjust = { stop_mult: number; p_target: number | null; p_stop: number | null; skip: boolean; vol_ratio: number | null; note: string };
export const RANGE_MAX_WIDEN = 1.5, RANGE_WIDEN_FROM = 1.25;
/** What a range forecast changes for one long or short plan. Pure. `minReachPct` is the chance of reaching the target
 *  below which the plan is not traded (0 = never skip). */
export function rangeAdjust(plan: { side: "long" | "short"; entry: number; stop: number; target: number | null }, fc: RangeFc, calib: number, minReachPct: number): RangeAdjust {
  const long = plan.side === "long", stopPct = (Math.abs(plan.entry - plan.stop) / plan.entry) * 100, tgtPct = plan.target === null ? null : (Math.abs(plan.target - plan.entry) / plan.entry) * 100;
  const fav = long ? fc.up_q : fc.down_q, adv = long ? fc.down_q : fc.up_q;
  const p_target = tgtPct === null ? null : reachProb(fav, tgtPct, calib), p_stop = reachProb(adv, stopPct, calib);
  // Movement per bar the forecast expects (from the width of its 10-90% band) against what the stock has done lately.
  const sigmaFc = fc.band_pct > 0 && fc.pred_len > 0 ? ((fc.band_pct * calib) / 2.563) / Math.sqrt(fc.pred_len) : null;
  const vol_ratio = sigmaFc && fc.hist_sigma_pct && fc.hist_sigma_pct > 0 ? Math.round((sigmaFc / fc.hist_sigma_pct) * 100) / 100 : null;
  const stop_mult = vol_ratio !== null && vol_ratio >= RANGE_WIDEN_FROM ? Math.round(Math.min(RANGE_MAX_WIDEN, vol_ratio) * 100) / 100 : 1;
  const skip = minReachPct > 0 && p_target !== null && p_target * 100 < minReachPct, pc = (v: number | null) => (v === null ? "?" : `${Math.round(v * 100)}%`);
  const parts = [`${fc.model === "built-in bootstrap" ? "Built-in" : "Kronos"} range over ${fc.pred_len} sessions: about ${pc(p_target)} chance of reaching the target, ${pc(p_stop)} of touching the stop`];
  if (stop_mult > 1) parts.push(`it expects ${vol_ratio} times the recent movement, so the stop is ${stop_mult} times wider and the size smaller`);
  if (skip) parts.push(`the target is out of reach (under ${minReachPct}%)`);
  return { stop_mult, p_target: p_target === null ? null : Math.round(p_target * 1000) / 1000, p_stop: p_stop === null ? null : Math.round(p_stop * 1000) / 1000, skip, vol_ratio, note: parts.join("; ") };
}

// ------------------------------------------------------------------------------------------------ the desk's record
const pct = (px: number, last: number) => (px / last - 1) * 100;
/** Scored daily forecasts as range rows (the last 400). */
export async function rangeRows(db: D1Database): Promise<RangeRow[]> {
  await ensureKronos(db);
  let res: { data: string; actual_move_pct: number; base: string | null }[] = [];
  try { res = (await db.prepare("SELECT data, actual_move_pct, base FROM kronos_runs WHERE evaluated_at IS NOT NULL AND interval = '1d' AND actual_move_pct IS NOT NULL ORDER BY created_at DESC LIMIT 400").all<{ data: string; actual_move_pct: number; base: string | null }>()).results; } catch { return []; }
  const out: RangeRow[] = [];
  for (const r of res) { try { const f = JSON.parse(r.data) as Forecast, n = f.p10.length - 1; if (n < 0 || !(f.last_close > 0)) continue;
    const b = r.base ? (JSON.parse(r.base) as { lo: number; hi: number; last: number }) : null, builtin = /bootstrap/.test(f.model || "");
    out.push({ model: builtin ? "Built-in" : "Kronos", lo: pct(f.p10[n], f.last_close), hi: pct(f.p90[n], f.last_close), actual: r.actual_move_pct, base: !builtin && b && b.last > 0 ? { lo: pct(b.lo, b.last), hi: pct(b.hi, b.last) } : null }); } catch { /* skip a broken row */ } }
  return out;
}
export async function rangeRecord(db: D1Database): Promise<RangeStatus> { try { return rangeStatus(await rangeRows(db)); } catch { return rangeStatus([]); } }
/** The newest finished daily forecast for a symbol from the model that has the record (within 36 hours), with its scale. */
export async function rangeFor(db: D1Database, symbol: string, status?: RangeStatus): Promise<{ fc: RangeFc; calib: number; source: string } | null> {
  const st = status ?? (await rangeRecord(db)); if (!st.source) return null;
  try {
    const { results } = await db.prepare("SELECT data FROM kronos_runs WHERE symbol = ? AND interval = '1d' AND status = 'done' AND data IS NOT NULL AND created_at >= datetime('now', '-36 hours') ORDER BY created_at DESC LIMIT 6").bind(symbol).all<{ data: string }>();
    for (const r of results) { const f = JSON.parse(r.data) as Forecast, builtin = /bootstrap/.test(f.model || "");
      if ((st.source === "Built-in") === builtin && f.up_q && f.down_q) return { fc: f, calib: st.calib, source: st.source }; }
    // Kronos has the record but no finished forecast for this symbol: the built-in range stands in, with its own scale.
    if (st.source === "Kronos" && st.models["Built-in"].n >= RANGE_MIN_N) for (const r of results) { const f = JSON.parse(r.data) as Forecast; if (/bootstrap/.test(f.model || "") && f.up_q && f.down_q) return { fc: f, calib: st.models["Built-in"].calib, source: "Built-in" }; }
  } catch { /* no forecast */ }
  return null;
}

export const RANGE_SESSIONS = 20; // the swing holding period
/** After a finished scan: a 20-session daily range for every swing pick. The built-in one is free and always made (it
 *  builds the record and is the fallback); Kronos runs on the first few, while the agent is set up, to be scored next to it. */
export async function rangeAfterBriefs(env: Env, agentReady: boolean) {
  await ensureKronos(env.DB);
  try { await env.DB.prepare("ALTER TABLE briefs ADD COLUMN range_done INTEGER").run(); } catch { /* exists */ }
  const cfg = await deskConfig(env.DB), ny = nyNow();
  let briefs: { id: string; slot: string; data: string | null }[] = [];
  try { briefs = (await env.DB.prepare("SELECT id, slot, data FROM briefs WHERE status = 'done' AND day = ? AND range_done IS NULL").bind(ny.date).all<{ id: string; slot: string; data: string | null }>()).results; } catch { return; }
  for (const b of briefs) {
    await env.DB.prepare("UPDATE briefs SET range_done = 1 WHERE id = ?").bind(b.id).run();
    let picks: { symbol?: string; horizon?: string; score?: number }[] = []; try { picks = JSON.parse(b.data || "{}")?.picks ?? []; } catch { continue; }
    const syms = [...new Set(picks.filter((p) => p.horizon === "swing" || b.slot === "winners").sort((x, y) => (Number(y.score) || 0) - (Number(x.score) || 0)).map((p) => String(p.symbol || "").toUpperCase()).filter((s) => /^[A-Z0-9.\-]{1,15}$/.test(s) && !isCrypto(s)))].slice(0, 12);
    let paid = 0;
    for (const sym of syms) {
      try { await runBuiltin(env.DB, sym, "1d", RANGE_SESSIONS, null); } catch { /* no bars */ }
      if (agentReady && paid < cfg.range_kronos_per_scan) { try { const r = await startKronos(env, sym, "1d", RANGE_SESSIONS, null); if (r && "id" in r && r.id) paid++; } catch { /* the built-in range stands */ } }
    }
  }
}
