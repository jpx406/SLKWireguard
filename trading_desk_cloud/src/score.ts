// THE scoring engine. Auto Trader's verdict and the Invest screen both come from here, so the same stock cannot be
// "Buy setup" on one page and "Wait" on another. One rule:
//   every input is a factor that speaks for or against the trade, and it adds points only as far as its own track
//   record allows ("counted", "small weight" or "not counted").
//   Buy needs a score of 68 or more AND at least two counted factors in favour. One counted factor (usually the
//   trend) plus unproven ones is at most "a small position".
// Inputs: daily trend, the market's trend, the scan plan (weighted by the scans' replayed record), Deep Analysis
// (through the rating mapper, weighted by its scorecard), the rule-based analysts ("The Six"), the Kronos forecast
// (only when its record passes the gate), the ML direction model (only when proven), reward against risk, and your
// own research note (shown, never scored).
import { candles } from "./market";
import { atrAsOf, edgeStatus, type Edge, type Horizon } from "./exits";
import { deepDecision } from "./deepmap";
import { deepScorecard, type DeepGate } from "./deepscore";
import { forecastScore } from "./kronos";
import { rangeRecord, type RangeStatus } from "./range";

type Bar = { time: number; open: number; high: number; low: number; close: number };
const r2 = (n: number) => Math.round(n * 100) / 100, avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(v.length, 1);
export type Factor = { name: string; says: "for" | "against" | "neutral"; text: string; weight: "counted" | "small" | "not counted"; points: number };
export type Trend = { state: "up" | "mixed" | "down" | "unknown"; above50: boolean | null; above200: boolean | null; stretch_atr: number | null; atr: number | null; ret20_pct: number | null; text: string };
export type Call = { score: number; action: "buy" | "consider" | "wait" | "avoid"; label: string; counted_for: number };
export const BUY_SCORE = 68, CONSIDER_SCORE = 58, AVOID_SCORE = 45;

/** Daily trend from closes. Pure. */
export function trendOf(daily: Bar[]): Trend {
  if (daily.length < 60) return { state: "unknown", above50: null, above200: null, stretch_atr: null, atr: null, ret20_pct: null, text: "Not enough daily history to read the trend." };
  const c = daily.map((b) => b.close), last = c[c.length - 1], m20 = avg(c.slice(-20)), m50 = avg(c.slice(-50)), m200 = c.length >= 200 ? avg(c.slice(-200)) : null, atr = atrAsOf(daily);
  const above50 = last > m50, above200 = m200 === null ? null : last > m200, rising = m200 === null ? above50 : m50 > m200;
  const state: Trend["state"] = above50 && rising && above200 !== false ? "up" : !above50 && (above200 === false || !rising) ? "down" : "mixed";
  const stretch = atr ? r2((last - m20) / atr) : null, ret20 = c.length > 21 ? r2((last / c[c.length - 21] - 1) * 100) : null;
  return { state, above50, above200, stretch_atr: stretch, atr: atr ? r2(atr) : null, ret20_pct: ret20,
    text: state === "up" ? `Up-trend: above its 50-day average${m200 === null ? "" : ", which is above the 200-day"}.` : state === "down" ? `Down-trend: below its 50-day average${above200 === false ? " and its 200-day" : ""}.` : "No clear trend: the averages disagree." };
}

/** Combine the factors into one call. Pure. */
export function decide(f: Factor[], o: { regimeOff?: boolean; exitLongs?: boolean; side?: "long" | "short" } = {}): Call {
  const countedFor = f.filter((x) => x.says === "for" && x.weight === "counted" && x.points > 0).length;
  if (o.regimeOff) return { score: 0, action: "avoid", label: "Avoid: the market is in a risk-off state", counted_for: countedFor };
  let score = 50; for (const x of f) score += x.points; score = Math.round(Math.max(0, Math.min(100, score)));
  if (o.exitLongs && o.side !== "short") return { score: Math.min(score, 30), action: "avoid", label: "Avoid: Deep Analysis says get out", counted_for: countedFor };
  // One proven input is not enough for a full position: a Buy needs two.
  const action = score >= BUY_SCORE && countedFor >= 2 ? "buy" : score >= CONSIDER_SCORE ? "consider" : score >= AVOID_SCORE ? "wait" : "avoid";
  const short = o.side === "short";
  return { score, action, counted_for: countedFor, label: action === "buy" ? (short ? "Short (day trade)" : "Buy (swing, long)") : action === "consider" ? "Consider a small position" : action === "wait" ? "Wait" : "Avoid" };
}

export type ScoreContext = { edge: Record<Horizon, Edge>; scansProven: Record<Horizon, boolean>; range?: RangeStatus | null; kronosProven: boolean; kronos: { n: number; hit_rate: number; brier: number } | null; deepGate: DeepGate | null; market: Trend };
/** Where each input stands on the desk's own data. One load per request, shared by every symbol. */
export async function scoreContext(db: D1Database): Promise<ScoreContext> {
  const [edge, ks, dsc, rng, spy] = await Promise.all([edgeStatus(db), forecastScore(db).catch(() => null), deepScorecard(db).catch(() => null), rangeRecord(db).catch(() => null), trendsFor(["SPY"]).then((m) => m.get("SPY")!).catch(() => trendOf([]))]);
  const kb = (ks as { by_model?: Record<string, { n: number; hit_rate: number; brier: number }> } | null)?.by_model?.Kronos ?? null;
  const proven = (h: Horizon) => edge[h].n >= 30 && (edge[h].avg_r ?? 0) > 0 && edge[h].se !== null && edge[h].avg_r! - 2 * edge[h].se! > 0;
  return { edge, scansProven: { day: proven("day"), swing: proven("swing") }, range: rng, kronosProven: false, kronos: kb, deepGate: dsc?.gate ?? null, market: spy };
}
const trendCache = new Map<string, { at: number; t: Trend; bars: Bar[] }>();
/** Daily trends for a list of symbols (cached 30 minutes per symbol in this isolate). */
export async function trendsFor(symbols: string[], withBars?: Map<string, Bar[]>): Promise<Map<string, Trend>> {
  const out = new Map<string, Trend>(), now = Date.now();
  await Promise.all([...new Set(symbols)].map(async (s) => {
    const hit = trendCache.get(s);
    if (hit && now - hit.at < 1800_000) { out.set(s, hit.t); withBars?.set(s, hit.bars); return; }
    let bars: Bar[] = []; try { bars = (await candles(s, "1d", 420)) as Bar[]; } catch { bars = []; }
    const t = trendOf(bars); trendCache.set(s, { at: now, t, bars }); out.set(s, t); withBars?.set(s, bars);
  }));
  return out;
}

export type ScoreInput = {
  side: "long" | "short"; trend: Trend | null;
  plan: { source: string; side: "long" | "short"; entry: number; stop: number | null; targets: number[]; setup: string; score?: number | null; label?: string; copy?: boolean } | null;
  deep: { rating: string | null; trader_action?: string | null; text?: string | null } | null;
  six: { consensus: number; label: string; agree: number } | null;
  forecast: { prob_up: number } | null;
  ml: { decision: string; confidence: number; proven: boolean } | null;
  thesis: string | null;
};
/** Every input as a factor for this side of the trade. Pure. */
export function buildFactors(x: ScoreInput, ctx: ScoreContext): { factors: Factor[]; exitLongs: boolean } {
  const f: Factor[] = [], long = x.side !== "short", t = x.trend; let exitLongs = false;
  if (t) {
    const withIt = long ? t.state === "up" : t.state === "down", against = long ? t.state === "down" : t.state === "up";
    f.push({ name: "Trend", says: withIt ? "for" : against ? "against" : "neutral", text: `${t.text}${long ? "" : against ? " A short fights it." : withIt ? " A short goes with it." : ""}`, weight: t.state === "unknown" ? "not counted" : "counted", points: withIt ? 15 : against ? -15 : 0 });
    if (long && t.stretch_atr !== null && t.stretch_atr > 2) f.push({ name: "Stretched", says: "against", text: `It is ${t.stretch_atr} ATRs above its 20-day average: buying here is chasing; a pullback is a better entry.`, weight: "counted", points: -8 });
  }
  if (long && ctx.market.state === "down") f.push({ name: "Market", says: "against", text: "The index is in a down-trend: most stocks follow it.", weight: "counted", points: -10 });
  if (x.deep && x.deep.rating) {
    const dec = deepDecision({ rating: x.deep.rating, trader_action: x.deep.trader_action ?? "", text: x.deep.text ?? "" }), g = ctx.deepGate;
    if (dec.flatten_longs) { exitLongs = true; f.push(long ? { name: "Deep Analysis", says: "against", text: `Rated ${x.deep.rating}: ${dec.why}`, weight: "counted", points: -25 }
      : dec.action === "short" ? { name: "Deep Analysis", says: "for", text: `Rated ${x.deep.rating}: ${dec.why}`, weight: "small", points: 6 } : { name: "Deep Analysis", says: "neutral", text: `Rated ${x.deep.rating}: ${dec.why}`, weight: "not counted", points: 0 }); }
    else if (dec.action === "long") f.push(long ? { name: "Deep Analysis", says: "for", text: `Rated ${x.deep.rating}; ${dec.why} ${g ? g.text : ""}`.trim(), weight: g && g.mult >= 1 ? "counted" : g && g.mult <= 0 ? "not counted" : "small", points: g ? Math.round(12 * g.mult) : 6 }
      : { name: "Deep Analysis", says: "against", text: `Rated ${x.deep.rating}: it argues for a long, against this short.`, weight: "counted", points: -15 });
    else f.push({ name: "Deep Analysis", says: "neutral", text: `Rated ${x.deep.rating}: ${dec.why}`, weight: "not counted", points: 0 });
  }
  const p = x.plan;
  if (p && p.source === "brief") {
    const hz: Horizon = p.copy ? "swing" : "day", ok = ctx.scansProven[hz], e = ctx.edge[hz], same = p.side === x.side;
    f.push({ name: "Scan plan", says: same ? "for" : "against", text: `${p.label || "A scan"} recommends a ${p.side}${p.score != null ? ` (score ${Math.round(p.score)})` : ""}: ${p.setup}. ${e.paused ? "The scans' own record is negative beyond chance, so automatic entries of this kind are paused." : ok ? "The scans' replayed record is positive beyond chance." : `The scans' replayed record is not proven yet (${e.n} settled plans, ${e.avg_r ?? "—"}R per plan).`}`,
      weight: e.paused ? "not counted" : ok ? "counted" : "small", points: !same ? -6 : e.paused ? 0 : ok ? 10 : 2 });
    const t1 = p.targets[0] ?? null;
    if (same && p.stop != null && t1 != null) { const rr = Math.abs(t1 - p.entry) / Math.max(1e-9, Math.abs(p.entry - p.stop)); if (rr < 1) f.push({ name: "Reward vs risk", says: "against", text: `The first target is only ${r2(rr)} times the risk.`, weight: "counted", points: -8 }); }
  }
  if (x.six) { const c = long ? x.six.consensus : -x.six.consensus;
    f.push({ name: "The Six", says: c >= 12 ? "for" : c <= -12 ? "against" : "neutral", text: `Rule-based analysts: ${x.six.label} (${x.six.agree} of 6 agree). They have no track record of their own, so they can never turn an idea into a buy by themselves.`, weight: "small", points: Math.round(Math.max(-1, Math.min(1, c / 50)) * 2) }); }
  if (x.forecast) { const pr = long ? x.forecast.prob_up : 1 - x.forecast.prob_up;
    // A forecast model is no longer asked for direction (no model of this kind has shown it can tell): it gives the range.
    const fx = x.forecast as { prob_up: number; band_pct?: number; pred_len?: number; interval?: string };
    f.push({ name: "Forecast range", says: "neutral", text: `${fx.band_pct ? `Expected range: about ${Math.round(fx.band_pct * 10) / 10}% wide over the next ${fx.pred_len ?? "?"} ${fx.interval === "1d" ? "sessions" : "bars"} (10-90% band). ` : ""}The forecast's direction (${Math.round((pr) * 100)}% for this side) is not counted: forecasts are used for the size of the move only. ${ctx.range?.text ?? ""}`.trim(),
      weight: "not counted", points: 0 }); }
  if (x.ml && x.ml.decision !== "HOLD") { const agree = (x.ml.decision === "BUY") === long;
    f.push({ name: "ML model", says: agree ? "for" : "against", text: `${x.ml.decision} at ${Math.round(x.ml.confidence * 100)}% confidence. ${x.ml.proven ? "The model has a proven out-of-sample edge." : "The model has no proven edge, so it is shown for information."}`, weight: x.ml.proven ? "counted" : "not counted", points: x.ml.proven ? (agree ? 8 : -8) : 0 }); }
  if (x.thesis) f.push({ name: "Research", says: "neutral", text: x.thesis, weight: "not counted", points: 0 });
  return { factors: f, exitLongs };
}
