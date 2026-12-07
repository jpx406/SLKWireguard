// Invest: one simple recommendation per symbol, built from everything the desk knows, where each input counts only
// as much as its own track record allows. An input with no proven record is shown, labelled, and not counted.
// What is used:
//   trend      daily price against its 50- and 200-day averages. The one condition that was positive in the desk's
//              six-year test (longs in an up-trend, about 20 sessions, stop 2 ATR away).
//   scan plan  today's recommendation, weighted by the scans' own replayed record (the edge guard).
//   Deep       the multi-analyst rating through the rating mapper, weighted by its scorecard.
//   The Six    the rule-based analysts' consensus (no track record of its own: a small weight).
//   Kronos     counted only after 30 scored forecasts with 55%+ direction hits and Brier under 0.22.
//   ML         counted only when the model has a proven edge.
//   thesis     your own research note for the symbol (shown, not scored).
// Long side only: shorts lost in every test. Research on a paper account, not advice.
import { candles, isCrypto, quotes } from "./market";
import { getSetting, getSettings } from "./db";
import { masterView } from "./master";
import { exitPolicy } from "./exits";
import { deskConfig } from "./deskcfg";
import { sourceStats } from "./sources";
import { summary as paperSummary } from "./paper";

import { buildFactors, decide, scoreContext, trendOf, trendsFor, type Factor, type Trend } from "./score";
export { decide, trendOf, type Factor, type Trend }; // the rule itself lives in score.ts, shared with Auto Trader

type Bar = { time: number; open: number; high: number; low: number; close: number };
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function investView(db: D1Database, user: string) {
  const [mv, pol, cfg, ctx, ps] = await Promise.all([masterView(db, user, "stocks"), exitPolicy(db), deskConfig(db), scoreContext(db), paperSummary(db, user)]);
  const s = (await getSettings(db)) as unknown as { watchlist: string[] }, wl = await getSetting<string[]>(db, `watchlist:${user}`, s.watchlist);
  const eq = ps.account.equity, edge = ctx.edge, kb = ctx.kronos, kronosProven = ctx.kronosProven, dsc = { gate: ctx.deepGate }, scansProven = (h: "day" | "swing") => ctx.scansProven[h];
  const rows0 = mv.rows.filter((r) => !isCrypto(r.symbol) && (r.plan || wl.includes(r.symbol))).slice(0, 16);
  const daily = new Map<string, Bar[]>(), trends = await trendsFor(rows0.map((r) => r.symbol), daily);
  let deep = new Map<string, { rating: string | null; data: Record<string, unknown> }>();
  try { for (const d of (await db.prepare("SELECT symbol, rating, data FROM deep_runs WHERE status = 'done' AND rating IS NOT NULL AND day >= date('now', '-10 days') ORDER BY created_at DESC LIMIT 80").all<{ symbol: string; rating: string | null; data: string | null }>()).results) if (!deep.has(d.symbol)) deep.set(d.symbol, { rating: d.rating, data: JSON.parse(d.data || "{}") }); } catch { deep = new Map(); }
  let theses = new Map<string, string>();
  try { for (const t of (await db.prepare("SELECT symbol, side, data FROM theses WHERE user = ? AND status = 'ready' AND data IS NOT NULL LIMIT 40").bind(user).all<{ symbol: string; side: string; data: string }>()).results) { const d = JSON.parse(t.data) as { call?: { action?: string; text?: string }; aggregate?: { label?: string } }; theses.set(t.symbol, `Your thesis (${t.side}): ${d.aggregate?.label || "tracked"}${d.call?.action ? `, call: ${d.call.action}` : ""}.`); } } catch { theses = new Map(); }
  const spy = ctx.market, regimeOff = mv.regime.size_mult <= 0;

  const ideas = rows0.map((r) => {
    const t = trends.get(r.symbol) ?? trendOf([]), p = r.plan && (r.plan.source === "brief" || r.plan.source === "deep") ? r.plan : null, d = deep.get(r.symbol);
    // Invest is the long side only; the same engine scores short day-trade plans on Auto Trader.
    const { factors: f, exitLongs } = buildFactors({ side: "long", trend: t, plan: p, deep: d ? { rating: d.rating, trader_action: String(d.data.trader_action || ""), text: `${d.data.summary || ""} ${d.data.position_note || ""}` } : null,
      six: r.six ? { consensus: r.six.consensus, label: r.six.label, agree: r.six.agree } : null, forecast: r.forecast, ml: (r as { ml?: { decision: string; confidence: number; proven: boolean } | null }).ml ?? null, thesis: theses.get(r.symbol) ?? null }, ctx);
    const call = decide(f, { regimeOff, exitLongs, side: "long" });
    // A swing plan the way the desk would place it: stop 2 ATR away, target 3R, sized by risk, capped by the share of equity.
    let trade: Record<string, unknown> | null = null; const last = r.last ?? daily.get(r.symbol)?.at(-1)?.close ?? null;
    if ((call.action === "buy" || call.action === "consider") && last && t.atr) {
      const entry = p && p.side !== "short" && p.entry > 0 ? p.entry : last, risk = pol.swing_stop_atr * t.atr, stop = r2(entry - risk), target = r2(entry + pol.swing_min_rr * risk);
      const riskUsd = eq * ps.settings.risk_pct / 100 * (call.action === "consider" ? 0.5 : 1), sharesByRisk = Math.floor(riskUsd / risk), sharesByCap = Math.floor((eq * cfg.max_notional_pct / 100) / entry), shares = Math.max(0, Math.min(sharesByRisk, sharesByCap));
      trade = { entry: r2(entry), stop, target, hold_sessions: pol.swing_hold_days, shares, amount_usd: r2(shares * entry), risk_usd: r2(shares * risk), risk_pct_of_equity: r2((shares * risk / eq) * 100),
        text: shares > 0 ? `Buy about ${shares} shares ($${Math.round(shares * entry).toLocaleString("en-US")}) near ${r2(entry)}; stop ${stop} (${pol.swing_stop_atr} × ATR), target ${target} (${pol.swing_min_rr}R), give it up to ${pol.swing_hold_days} sessions. That risks $${Math.round(shares * risk)} (${r2((shares * risk / eq) * 100)}% of the account).` : "The account is too small to take this with the minimum sensible stop." };
    }
    return { symbol: r.symbol, last, change_pct: r.change_pct, in_watchlist: r.in_watchlist, ...call, trend: t, factors: f, trade, counted: f.filter((x) => x.weight !== "not counted" && x.points !== 0).length };
  }).sort((a, b) => b.score - a.score);

  const buys = ideas.filter((i) => i.action === "buy"), cons = ideas.filter((i) => i.action === "consider");
  const src = await sourceStats(db, user, 90).catch(() => null), invested = ps.account.equity > 0 ? r2((ps.account.invested / ps.account.equity) * 100) : 0;
  const headline = regimeOff ? `Stay in cash: the market regime is ${mv.regime.regime.replace("_", " ").toLowerCase()}.`
    : spy.state === "down" ? `Be defensive: the index is in a down-trend. ${buys.length ? `${buys.length} idea${buys.length > 1 ? "s" : ""} still qualify, at reduced size.` : "Nothing qualifies today."}`
    : buys.length ? `${buys.length} idea${buys.length > 1 ? "s" : ""} qualif${buys.length > 1 ? "y" : "ies"} today: ${buys.slice(0, 4).map((b) => b.symbol).join(", ")}.${cons.length ? ` ${cons.length} more worth a small position.` : ""}`
    : cons.length ? `Nothing is a clear buy. ${cons.length} idea${cons.length > 1 ? "s are" : " is"} worth a small position: ${cons.slice(0, 4).map((b) => b.symbol).join(", ")}.` : "Nothing qualifies today. Doing nothing is a position too.";
  return {
    day: mv.day, headline, ideas,
    market: { trend: spy, regime: mv.regime.regime, size_mult: mv.regime.size_mult, text: `${spy.text.replace(/^Up-trend|^Down-trend|^No clear trend/, (m) => `S&P 500 (SPY): ${m.toLowerCase()}`)} ${spy.state === "up" ? "In an up-trend, simply holding the index is the benchmark every idea here has to beat; most of the desk's tested strategies did not beat it." : spy.state === "down" ? "In a down-trend, cash is a reasonable position." : ""}` },
    account: { equity: r2(eq), cash: r2(ps.account.cash), invested_pct: invested, open_positions: ps.positions.length, risk_pct: ps.settings.risk_pct, max_position_pct: cfg.max_notional_pct },
    evidence: [
      { name: "Trend rule (long, up-trend, about 20 sessions, stop 2 ATR)", status: "measured", text: "Positive in the desk's six-year test of daily bars on 40 large stocks (+0.15R per trade). That sample is today's large companies in a rising market: read it as 'do not fight the trend', not as a guarantee." },
      { name: "Scan plans (day trades)", status: edge.day.paused ? "losing" : scansProven("day") ? "proven" : "unproven", text: edge.day.text },
      { name: "Scan plans (swing)", status: edge.swing.paused ? "losing" : scansProven("swing") ? "proven" : "unproven", text: edge.swing.text },
      { name: "Deep Analysis ratings", status: dsc?.gate ? (dsc.gate.mult >= 1 ? "proven" : dsc.gate.mult <= 0 ? "losing" : "unproven") : "unproven", text: dsc?.gate?.text || "No ratings checked yet." },
      { name: "Forecast range (Kronos / built-in)", status: ctx.range?.source ? "measured" : "unproven", text: `${ctx.range?.text ?? "No range forecasts scored yet."} Direction is no longer taken from forecasts${kb ? ` (Kronos: ${kb.hit_rate}% direction hits on ${kb.n})` : ""}.` },
      { name: "Automatic trading so far", status: src && src.all.trades >= 30 ? ((src.all.r_low ?? -1) > 0 ? "proven" : (src.all.r_high ?? 1) < 0 ? "losing" : "unproven") : "unproven", text: src ? `${src.all.trades} closed paper trades in 90 days: ${src.all.win_pct ?? "—"}% wins, $${src.all.pnl}, ${src.all.avg_r ?? "—"}R per trade.` : "No closed trades yet." },
    ],
    rules: "Long side only. A Buy needs a score of 68 or more out of 100 and at least two proven inputs in favour; 58 or more is a small position. Auto Trader uses the same rule. Inputs without a proven record are shown but add nothing (or very little) to the score. Sizes use your risk per trade and the desk's position cap.",
    disclaimer: "Research on a paper account, not investment advice. Nothing on this screen places an order.",
  };
}
