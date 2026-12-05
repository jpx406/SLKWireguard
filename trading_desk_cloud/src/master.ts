// Auto Trader: the one-screen control panel for automatic paper trading, for stocks and for crypto.
// For every symbol on the watchlist and in the latest recommendations it combines what the desk knows (the plan from
// the scans, the Deep Analysis rating, the Kronos forecast, the market regime, the active strategy rules, the price
// against the plan's levels) into one plain-language verdict a beginner can act on: Buy setup / Worth a look / Wait /
// Avoid, with the reasons. Three presets decide what the master switch turns on. Paper only.
import { deskConfig, entryTypeOf } from "./deskcfg";
import { buildFactors, decide, scoreContext, trendsFor, CONSIDER_SCORE, type Factor, type ScoreContext, type Trend } from "./score";
import { directionNow, mlSettings } from "./ml/engine";
import { quotes, isCrypto } from "./market";
import { getSetting, getSettings, setSetting } from "./db";
import { nyNow } from "./briefs";
import { latestRatings } from "./deep";
import { latestForecasts } from "./kronos";
import { listAuto, planFor, setAuto, type Plan } from "./autochart";
import { activeRules, ruleBlocks } from "./strategy";
import { marketRegime, kellyRead } from "./risk";
import { getAccount } from "./paper";
import { radar, type Council } from "./agents";

export type Preset = "conservative" | "balanced" | "active";
export const PRESETS: Record<Preset, { label: string; text: string; min: number; rule: "plan" | "both"; max: number }> = {
  conservative: { label: "Conservative", text: "Only the strongest setups (verdict 70+), entries from the plan only, at most 3 at a time.", min: 70, rule: "plan", max: 3 },
  balanced: { label: "Balanced", text: "Good setups (verdict 60+), entries from the plan or a strong candle signal, at most 5 at a time.", min: 60, rule: "both", max: 5 },
  active: { label: "Active", text: "Every reasonable setup (verdict 50+), plan or candle signals, at most 8 at a time.", min: 50, rule: "both", max: 8 },
};
export type Verdict = { score: number; action: "buy" | "consider" | "wait" | "avoid"; label: string; side: "long" | "short" | null; reasons: string[]; strategist: string; factors: Factor[] };

const r2 = (n: number) => Math.round(n * 100) / 100;

/** One verdict from everything known about a symbol. The score and the action come from the shared engine (score.ts),
 *  the same one the Invest screen uses; this function adds what is specific to a plan on Auto Trader: already in the
 *  trade, the setup is over, where the entry is. Reasons are written for a beginner. */
export function verdictFor(x: { symbol: string; last: number | null; plan: Plan | null; rating: string | null; forecast: { prob_up: number; exp_move_pct: number } | null; regime: { regime: string; size_mult: number }; blocked: string | null; council?: Council | null;
  ml?: { decision: string; confidence: number; proven: boolean } | null; trend?: Trend | null; ctx: ScoreContext; deep?: { rating: string | null; trader_action?: string | null; text?: string | null } | null; thesis?: string | null }): Verdict {
  const p = x.plan, side = p ? p.side : null, long = side !== "short";
  if (x.regime.size_mult <= 0) return { score: 0, action: "avoid", label: "Avoid", side, reasons: [`The market is in a ${x.regime.regime.replace("_", " ").toLowerCase()} state: the desk stays out.`], strategist: "Wait for the market to calm down before starting new trades.", factors: [] };
  if (x.blocked) return { score: 20, action: "avoid", label: "Avoid", side, reasons: [`Your approved strategy rules exclude this one (${x.blocked}).`], strategist: "Skip it: this kind of trade has lost money in your own track record.", factors: [] };
  const scored = p && (p.source === "brief" || p.source === "deep") ? p : null;
  const { factors, exitLongs } = buildFactors({ side: long ? "long" : "short", trend: x.trend ?? null, plan: scored, deep: x.deep ?? (x.rating ? { rating: x.rating } : null), six: x.council ? { consensus: x.council.consensus, label: x.council.label, agree: x.council.agree } : null, forecast: x.forecast, ml: x.ml ?? null, thesis: x.thesis ?? null }, x.ctx);
  const call = decide(factors, { exitLongs, side: long ? "long" : "short" });
  const reasons = factors.filter((f) => f.says !== "neutral" || f.weight !== "not counted").map((f) => `${f.says === "for" ? "For" : f.says === "against" ? "Against" : "Note"} · ${f.name}: ${f.text}${f.weight === "not counted" ? " (not counted)" : ""}`);
  if (x.regime.size_mult < 1) reasons.push(`Market is ${x.regime.regime.replace("_", " ").toLowerCase()}: sizes are cut to ${x.regime.size_mult * 100}%.`);
  if (!p) return { score: Math.min(call.score, CONSIDER_SCORE - 1), action: call.action === "avoid" ? "avoid" : "wait", label: call.action === "avoid" ? "Avoid" : "Wait", side: null, reasons: ["No plan from today's scans yet.", ...reasons], factors,
    strategist: "Run a scan (or a Deep Analysis) to get an entry, a stop and a target. With Auto on, the desk can still trade the candle signals its limits allow here." };
  if (p.source === "position") return { score: call.score, action: exitLongs && long ? "avoid" : "consider", label: "In trade", side, reasons: [`You are already in this trade from ${p.entry}.`, ...reasons], factors, strategist: exitLongs && long ? "Deep Analysis says to get out of this long: consider closing it." : "Manage it: move the stop or target below, or sell now." };
  if (p.source === "order") return { score: call.score, action: "consider", label: "Order working", side, reasons: [`Your order to ${long ? "buy" : "short"} at ${p.entry} is working.`, ...reasons], factors, strategist: "Nothing to do until it fills, or cancel it in Paper Trading." };
  const t1 = p.targets[0] ?? null, et = p.source === "deep" ? "limit" : entryTypeOf({ entry_type: p.entry_type, setup: p.setup, slot: p.slot, side: p.side, entry: p.entry, last: x.last });
  if (x.last != null && p.stop != null) {
    // Past the target is over for every plan; under the stop is over only for a pullback entry (a breakout that has not triggered yet trades there normally).
    const pastTarget = t1 != null && (long ? x.last >= t1 : x.last <= t1), throughStop = et === "limit" && (long ? x.last <= p.stop : x.last >= p.stop);
    if (pastTarget || throughStop) return { score: 25, action: "wait", label: "Missed", side, reasons: [...reasons, `The price (${x.last}) is already past the ${throughStop ? "stop" : "target"}: the setup is over.`], strategist: "Do not chase it. Wait for the next scan.", factors };
    const ready = long ? x.last <= p.entry : x.last >= p.entry;
    reasons.push(et !== "limit" ? `A breakout plan: it waits for ${et === "stop" ? "a trade through" : "a 5-minute close beyond"} ${p.entry} (now ${x.last}).` : ready ? `The price (${x.last}) is at or better than the entry ${p.entry}: it would ${long ? "buy" : "short"} now.` : `Waiting for the price (${x.last}) to come to the entry ${p.entry}.`);
  }
  const label = call.action === "buy" ? (long ? "Buy setup" : "Short setup") : call.action === "consider" ? "Worth a look" : call.action === "avoid" ? "Avoid" : "Wait";
  const strategist = call.action === "buy" ? `Turn Auto on: it ${long ? "buys" : "shorts"} at ${p.entry}, exits at the stop ${p.stop ?? "—"} or the target ${t1 ?? "—"}.` : call.action === "consider" ? "A fair setup, but not enough proven inputs for a full position: use a smaller amount, or wait for a Deep Analysis to confirm." : call.action === "avoid" ? "The inputs speak against it. Leave Auto off for this one." : "Not convincing yet. Leave Auto off for this one.";
  return { score: call.score, action: call.action, label, side, reasons, strategist, factors };
}

export async function masterView(db: D1Database, user: string, kind: "stocks" | "crypto") {
  const s = await getSettings(db), ny = nyNow();
  const crypto = kind === "crypto";
  const wl = crypto ? await getSetting<string[]>(db, `crypto_watchlist:${user}`, s.crypto_watchlist) : await getSetting<string[]>(db, `watchlist:${user}`, s.watchlist);
  // Recommendations: today's picks (the last 3 days for swings and crypto), newest first.
  let recs: { symbol: string }[] = [];
  try { recs = (await db.prepare("SELECT DISTINCT symbol FROM pick_outcomes WHERE symbol != '-' AND created_at >= ? ORDER BY created_at DESC LIMIT 60").bind(Math.floor(Date.now() / 1000) - 3 * 86400).all<{ symbol: string }>()).results; } catch { recs = []; }
  const autos = await listAuto(db, user);
  const symbols = [...new Set([...wl, ...recs.map((r) => r.symbol), ...autos.map((a) => a.symbol)].map((x) => x.toUpperCase()))].filter((x) => isCrypto(x) === crypto).slice(0, 40);
  const [qs, ratings, fcs, regime, active, acct] = await Promise.all([quotes(symbols), latestRatings(db), latestForecasts(db, symbols), marketRegime(db, crypto), activeRules(db), getAccount(db, user)]);
  const councils = await radar(db, symbols, 10), cmap = new Map(councils.map((c) => [c.symbol, c]));
  let mlmap = new Map<string, { decision: string; confidence: number; proven: boolean }>();
  try { if ((await mlSettings(db)).verdict) mlmap = new Map((await directionNow(db, kind === "crypto" ? "crypto" : "stocks", symbols)).map((x) => [x.symbol, x])); } catch { /* optional */ }
  const qmap = new Map(qs.map((q) => [q.symbol, q as { symbol: string; last?: number | null; change_pct?: number | null }]));
  const amap = new Map(autos.map((a) => [a.symbol, a]));
  // The shared scoring engine needs each symbol's daily trend, the Deep Analysis details and where every input's own record stands.
  const ctx = await scoreContext(db), trends = await trendsFor(symbols.slice(0, 30));
  const deepMap = new Map<string, { rating: string | null; trader_action: string; text: string }>();
  try { for (const d of (await db.prepare("SELECT symbol, rating, data FROM deep_runs WHERE status = 'done' AND rating IS NOT NULL AND day >= date('now', '-10 days') ORDER BY created_at DESC LIMIT 80").all<{ symbol: string; rating: string | null; data: string | null }>()).results) {
    if (deepMap.has(d.symbol)) continue; const x = JSON.parse(d.data || "{}") as Record<string, unknown>; deepMap.set(d.symbol, { rating: d.rating, trader_action: String(x.trader_action || ""), text: `${x.summary || ""} ${x.position_note || ""}` }); } } catch { /* no deep runs yet */ }
  const rows = [];
  for (const sym of symbols) {
    const plan = await planFor(db, user, sym), q = qmap.get(sym), last = q?.last ?? null;
    const blocked = active && plan && plan.source === "brief" ? ruleBlocks(active.rules, { score: plan.score ?? null, setup: plan.setup, symbol: sym }) : null;
    const v = verdictFor({ symbol: sym, last, plan, rating: ratings[sym]?.rating ?? null, forecast: fcs[sym] ?? null, regime, blocked, council: cmap.get(sym) ?? null, ml: mlmap.get(sym) ?? null, trend: trends.get(sym) ?? null, ctx, deep: deepMap.get(sym) ?? null });
    const a = amap.get(sym) as (Record<string, unknown> & { enabled: boolean }) | undefined;
    rows.push({ symbol: sym, last, change_pct: q?.change_pct ?? null, plan, rating: ratings[sym]?.rating ?? null, forecast: fcs[sym] ?? null, verdict: v, ml: mlmap.get(sym) ?? null, trend: trends.get(sym) ?? null, auto: a ?? null, in_watchlist: wl.includes(sym), six: cmap.get(sym) ? { consensus: cmap.get(sym)!.consensus, label: cmap.get(sym)!.label, agree: cmap.get(sym)!.agree, radar: cmap.get(sym)!.radar.score } : null });
  }
  rows.sort((x, y) => Number(!!y.auto?.enabled) - Number(!!x.auto?.enabled) || y.verdict.score - x.verdict.score);
  const preset = await getSetting<Preset>(db, `master_preset:${user}`, "balanced"), amount = await getSetting<number>(db, `master_amount:${user}`, 500);
  // A style may arm more charts than the desk lets trade at once: say the real number, not the style's.
  const cap = Math.min(acct.s.auto_max_positions, (await deskConfig(db)).max_concurrent);
  const presets = Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { ...p, max: Math.min(p.max, cap), text: p.text.replace(/at most \d+ at a time/, `at most ${Math.min(p.max, cap)} at a time`) }])) as typeof PRESETS;
  return { kind, day: ny.date, rows, radar: councils.slice(0, 5).map((c) => ({ symbol: c.symbol, score: c.radar.score, consensus: c.consensus, label: c.label, buy_share: c.radar.buy_share, rvol: c.radar.rvol })), regime, preset, presets, amount, cash: r2(acct.cash), kill_switch: acct.s.kill_switch, kill_reason: acct.s.kill_reason, strategy: active ? active.version : null, kelly: await kellyRead(db),
    on: rows.filter((r) => r.auto?.enabled).length, in_trade: rows.filter((r) => (r.auto as { position?: unknown } | null)?.position).length };
}

/** The master switch: turn Auto on for every symbol the preset accepts (best verdicts first, up to the preset's cap), or everything off. */
export async function masterApply(db: D1Database, user: string, kind: "stocks" | "crypto", inp: { on?: unknown; preset?: unknown; amount_usd?: unknown }) {
  const preset: Preset = inp.preset === "conservative" || inp.preset === "balanced" || inp.preset === "active" ? inp.preset : await getSetting<Preset>(db, `master_preset:${user}`, "balanced");
  const amount = Number(inp.amount_usd) >= 50 ? Math.min(10_000_000, Number(inp.amount_usd)) : await getSetting<number>(db, `master_amount:${user}`, 500);
  await setSetting(db, `master_preset:${user}`, preset); await setSetting(db, `master_amount:${user}`, amount);
  if (inp.on === undefined) return { ok: true, preset, amount, changed: 0 };
  const view = await masterView(db, user, kind), P = PRESETS[preset];
  let changed = 0; const errors: string[] = [];
  if (inp.on === true) {
    const pick = view.rows.filter((r) => (r.verdict.action === "buy" || r.verdict.action === "consider") && r.verdict.score >= P.min).slice(0, P.max);
    for (const r of pick) { const res = await setAuto(db, user, { symbol: r.symbol, amount_usd: amount, rule: P.rule, enabled: true }); if (res.error) errors.push(`${r.symbol}: ${res.error}`); else changed++; }
  } else {
    for (const r of view.rows.filter((x) => x.auto?.enabled)) { await setAuto(db, user, { symbol: r.symbol, enabled: false }); changed++; }
  }
  return { ok: true, preset, amount, changed, errors };
}
