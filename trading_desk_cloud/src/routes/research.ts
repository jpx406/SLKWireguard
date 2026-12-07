// Routes: the self-improving loop, dashboard, analysts, Auto Trader, Quant and pairs, Kronos, TradingView modules, strategies, ML, options flow, research.
// Moved verbatim out of the single router that used to hold every route (src/index.ts); the order of the checks is unchanged.
import { rangeRecord } from "./../range";
import type { Env } from "../env";
import { getSettings, getSetting } from "../db";
import { candles, INTERVALS, SYMBOL_RE } from "../market";
import { planFor } from "../autochart";
import { backtestSignals, learnSummary } from "../learn";
import { addWatch, deleteThesis, deleteWatch, finalizeTheses, getThesis, listTheses, startThesis, updateThesis } from "../thesis";
import { optionsFlow } from "../flow";
import { tvProxy } from "../tvproxy";
import { customDef, deleteConvert, finalizeConvert, getConvert, listConvert, startConvert, verifyConvert } from "../pineconv";
import { catalog, rankStrategies, runStrategy, type Bar as SBar } from "../strategies";
import { TV_DAYS, TV_INTERVALS, finished, listTvAuto, removeTvAuto, setTvAuto } from "../tvauto";
import { addPromotion, decidePromotion, listPromoted, removePromotion } from "../promote";
import { researchRoutes } from "../nightly";
import { exposureFor } from "../exposure";
import { mlView, saveMlSettings, trainTask } from "../ml/engine";
import { KRONOS_INTERVALS, evaluateForecasts, finalizeKronos, forecastScore, kronosStats, latestForecasts, listKronos, rearmKronos, runBuiltin, startKronos } from "../kronos";
import { isCrypto } from "../market";
import { activeRules, decideVersion, failureReport, finalizeStrategy, listVersions, proposeFromStats, proposeWithClaude, retireActive, sanitizeRules, validateRules } from "../strategy";
import { summary as paperSummary, setKillSwitch } from "../paper";
import { kellyRead, marketRegime, recentRiskLog, regimeAccuracy, portfolioRisk } from "../risk";
import { masterApply, masterView } from "../master";
import { pairDetail, scanPairs } from "../pairs";
import { deskConfig } from "../deskcfg";
import { councilFor } from "../agents";
import { nyNow } from "../briefs";
import { json, bad, body, HttpError, parseConfig, site, AI_ROUTES, ADMIN_WRITES, setupMarket, resetMarketSource, type Ctx } from "../http";

export async function labRoutes(c: Ctx): Promise<Response | null> {
  const { req, env, url, who, path, m, agentReady } = c;
  void req; void env; void url; void who; void path; void m; void agentReady; void HttpError; void body; void bad; void json; void parseConfig; void site; void AI_ROUTES; void ADMIN_WRITES; void setupMarket; void resetMarketSource;
  // Self-improving loop: failure analyzer, proposals (stats or Claude), validation, versions with approve / reject.
  if (path === "/strategy" && m === "GET") {
    if (agentReady) { try { await finalizeStrategy(env); } catch { /* later */ } }
    const days = Math.max(7, Math.min(365, Number(url.searchParams.get("days")) || 90));
    const rep = await failureReport(env.DB, days);
    return json({ failures: rep.failures, keep: rep.keep, score_gate: rep.score_gate, versions: await listVersions(env.DB), active: await activeRules(env.DB), days });
  }
  if (path === "/strategy/propose" && m === "POST") {
    const b = await body<{ mode?: unknown }>(req);
    const r = b.mode === "claude" ? (agentReady ? await proposeWithClaude(env, who.user) : { error: "Agent not configured." }) : await proposeFromStats(env.DB);
    return r.error ? bad(r.error) : json(r);
  }
  if (path === "/strategy/validate" && m === "POST") return json(await validateRules(env.DB, sanitizeRules((await body<{ rules?: unknown }>(req)).rules)));
  if (path === "/strategy/retire" && m === "POST") { if (who.role !== "admin") return bad("Admin only.", 403); return json(await retireActive(env.DB)); }
  const sv = path.match(/^\/strategy\/([a-z0-9]{6,32})\/(approve|reject)$/);
  if (sv && m === "POST") { if (who.role !== "admin") return bad("Only the admin approves strategy versions.", 403); const r = await decideVersion(env.DB, sv[1], sv[2] as "approve" | "reject"); return r.error ? bad(r.error) : json(r); }
  // Dashboard: KPIs, strategy vs benchmark, latest plans, a parameter sweep of the signal rule.
  if (path === "/dashboard" && m === "GET") {
    const ps = await paperSummary(env.DB, who.user), learn = await learnSummary(env.DB, 90);
    let bench: { day: string; pct: number }[] = [];
    try {
      const bars = (await candles("SPY", "1d", 400)) as { time: number; close: number }[];
      const first = ps.curve[0]?.day; const start = bars.find((b) => new Date(b.time * 1000).toISOString().slice(0, 10) >= (first || "0000"));
      if (start) bench = bars.filter((b) => b.time >= start.time).map((b) => ({ day: new Date(b.time * 1000).toISOString().slice(0, 10), pct: Math.round(((b.close - start.close) / start.close) * 10000) / 100 }));
    } catch { bench = []; }
    const eq = [{ day: ps.curve[0]?.day || nyNow().date, pct: 0 }, ...ps.curve.map((c) => ({ day: c.day, pct: Math.round(((c.equity - ps.account.starting_cash) / ps.account.starting_cash) * 10000) / 100 }))];
    // The fair comparison: SPY over the same period × the share of the account that was actually invested (estimated).
    const exposure = await exposureFor(env.DB, who.user, ps.curve[0]?.day, [ps.account.starting_cash, ...ps.curve.map((c) => c.equity)], bench);
    // One row per symbol (its latest plan today), best scores first.
    const picksToday = (await env.DB.prepare(`SELECT symbol, side, setup, score, entry, stop, target, status, r_result, slot FROM pick_outcomes p WHERE day = ? AND symbol != '-'
      AND created_at = (SELECT MAX(created_at) FROM pick_outcomes q WHERE q.symbol = p.symbol AND q.day = p.day) ORDER BY score DESC LIMIT 12`).bind(nyNow().date).all()).results;
    return json({ account: ps.account, positions: ps.positions.slice(0, 12), orders: ps.orders.filter((o) => o.status === "open").slice(0, 12), equity: eq, benchmark: bench, exposure, learn: { all: learn.all, total_r: learn.total_r, max_drawdown_r: learn.max_drawdown_r, picks: learn.picks, settled: learn.settled }, plans_today: picksToday, active_rules: await activeRules(env.DB), forecasts: await latestForecasts(env.DB) });
  }
  // The Six: the agent council for one symbol (rule-based analysts on real bars, cached five minutes).
  const sixm = path.match(/^\/council\/([A-Za-z0-9.\-^=]{1,15})$/);
  if (sixm && m === "GET") {
    const sym = sixm[1].toUpperCase(), plan = await planFor(env.DB, who.user, sym);
    const c = await councilFor(env.DB, sym, plan ? { side: plan.side, stop: plan.stop } : null, !!plan);
    return c ? json(c) : bad(`Not enough price bars for ${sym}.`, 404);
  }
  // Auto Trader: the master control panel (stocks or crypto): rows with verdicts, the master switch and presets.
  if (path === "/master" && m === "GET") return json(await masterView(env.DB, who.user, url.searchParams.get("kind") === "crypto" ? "crypto" : "stocks"));
  if (path === "/master" && m === "PUT") {
    const b = await body<{ kind?: unknown; on?: unknown; preset?: unknown; amount_usd?: unknown }>(req);
    const kind = b.kind === "crypto" ? "crypto" : "stocks";
    const r = await masterApply(env.DB, who.user, kind, b);
    return json({ ...r, view: await masterView(env.DB, who.user, kind) });
  }
  // Kill switch: on = cancel working orders, flatten every position, no automatic entries; off = re-arm.
  if (path === "/paper/kill" && m === "POST") return json(await setKillSwitch(env.DB, who.user, (await body<{ on?: unknown }>(req)).on === true, "manual"));
  // Quant terminal: everything the terminal-style dashboard draws, from real desk data.
  // Pairs trading: cointegration test, reversion speed, drifting hedge ratio and the z-score rule. Analysis and signals only.
  if (path === "/pairs/scan" && m === "GET") {
    const wl = who.role === "admin" ? (await getSettings(env.DB)).watchlist : await getSetting<string[]>(env.DB, `watchlist:${who.user}`, (await getSettings(env.DB)).watchlist);
    return json(await scanPairs(wl || []));
  }
  if (path === "/pairs" && m === "GET") {
    const a = (url.searchParams.get("a") || "").toUpperCase(), b = (url.searchParams.get("b") || "").toUpperCase(), num = (k: string) => { const v = url.searchParams.get(k); return v === null || v === "" || !Number.isFinite(+v) ? undefined : +v; };
    if (!SYMBOL_RE.test(a) || !SYMBOL_RE.test(b)) return bad("Bad symbol"); if (a === b) return bad("Choose two different symbols.");
    try { return json(await pairDetail(a, b, { entry: num("entry"), exit: num("exit"), stop: num("stop"), fee_pct: num("fee") })); } catch (e) { return bad(e instanceof Error ? e.message : "Could not analyse that pair."); }
  }
  if (path === "/quant" && m === "GET") {
    const symbol = (url.searchParams.get("symbol") || "SPY").toUpperCase();
    const crypto = isCrypto(symbol);
    const ps = await paperSummary(env.DB, who.user), learn = await learnSummary(env.DB, 90);
    const rs = (await env.DB.prepare("SELECT r_result, mfe_r, mae_r, status, exit_at FROM pick_outcomes WHERE symbol != '-' AND status IN ('win','loss','timed') AND r_result IS NOT NULL ORDER BY exit_at DESC LIMIT 400").all<{ r_result: number; mfe_r: number | null; mae_r: number | null; status: string; exit_at: number }>()).results.reverse();
    const row = await env.DB.prepare("SELECT peak_equity FROM paper_accounts WHERE user = ?").bind(who.user).first<{ peak_equity: number | null }>();
    const peak = Math.max(row?.peak_equity ?? ps.account.starting_cash, ps.account.equity), dd = peak > 0 ? ((peak - ps.account.equity) / peak) * 100 : 0;
    const regime = await marketRegime(env.DB, crypto);
    let acc: unknown = null; try { acc = regimeAccuracy((await candles(regime.index, "1d", 700)) as never, regime.index); } catch { acc = null; }
    const plans = (await env.DB.prepare(`SELECT symbol, side, score, status, r_result, entry, slot FROM pick_outcomes p WHERE symbol != '-' AND created_at >= ?
      AND created_at = (SELECT MAX(created_at) FROM pick_outcomes q WHERE q.symbol = p.symbol AND q.day = p.day) ORDER BY created_at DESC LIMIT 24`).bind(Math.floor(Date.now() / 1000) - 3 * 86400).all()).results;
    return json({ symbol, account: ps.account, settings: { kill_switch: ps.settings.kill_switch, kill_reason: ps.settings.kill_reason, max_drawdown_pct: ps.settings.max_drawdown_pct, regime_sizing: ps.settings.regime_sizing, sizing: ps.settings.sizing, auto_trade: ps.settings.auto_trade, auto_max_daily_loss: ps.settings.auto_max_daily_loss },
      curve: ps.curve, positions: ps.positions.length, drawdown_pct: Math.round(dd * 100) / 100, peak_equity: peak,
      learn: { all: learn.all, total_r: learn.total_r, max_drawdown_r: learn.max_drawdown_r, sharpe: learn.sharpe_per_trade, picks: learn.picks, settled: learn.settled, curve: learn.curve.slice(-200) },
      outcomes: rs.map((o) => ({ r: o.r_result, mfe: o.mfe_r, mae: o.mae_r })), plans, regime, regime_accuracy: acc, kelly: await kellyRead(env.DB), risk_log: await recentRiskLog(env.DB, who.user, 12), portfolio_risk: await portfolioRisk(ps.positions as never, who.role === "admin" ? (await getSettings(env.DB)).watchlist : await getSetting<string[]>(env.DB, `watchlist:${who.user}`, (await getSettings(env.DB)).watchlist), ps.account.equity).catch(() => null),
      active_rules: await activeRules(env.DB), forecast: (await latestForecasts(env.DB, [symbol]))[symbol] ?? null, watchlist: (await getSettings(env.DB)).watchlist });
  }
  if (path === "/learn/sweep" && m === "POST") {
    const b = await body<{ symbol?: unknown; interval?: unknown; days?: unknown }>(req);
    const symbol = String(b.symbol || "").toUpperCase(), iv = String(b.interval || "5m");
    if (!SYMBOL_RE.test(symbol)) return bad("Bad symbol"); if (!INTERVALS[iv]) return bad("Unknown interval");
    const bars = (await candles(symbol, iv, Math.max(2, Math.min(730, Number(b.days) || (iv === "1d" ? 365 : 30))))) as { time: number; open: number; high: number; low: number; close: number; volume: number }[];
    const done = bars.filter((x) => x.time + (iv === "1d" ? 86400 : 300) <= Date.now() / 1000);
    const holds = iv === "1d" ? [3, 5, 10, 20] : [6, 12, 24, 48], strengths = [1, 2, 3];
    const grid = strengths.map((st) => holds.map((h) => { const r = backtestSignals(done, { minStrength: st, holdBars: h }); return { min_strength: st, hold_bars: h, n: r.all.n, avg_r: r.all.avg_r, total_r: r.all.total_r, oos_avg_r: r.out_of_sample.avg_r, profit_factor: r.all.profit_factor }; }));
    return json({ symbol, interval: iv, bars: done.length, strengths, holds, grid });
  }
  // Kronos forecasts (candlestick foundation model in the sandbox).
  // ---- TradingView modules (screener, yield curves, community scripts): fetched by the desk for signed-in users
  { const tv = await tvProxy(env, req, url, path); if (tv) return tv; }

  // ---- TV Strategies: the classic rule-based strategies, their tester, and a paper auto-trader per symbol
  if (path === "/strategies" && m === "GET") { if (agentReady) await finalizeConvert(env).catch(() => {}); return json({ strategies: catalog(), intervals: TV_INTERVALS, custom: await listConvert(env.DB, who.user) }); }
  // Pine conversion: Claude rewrites a Pine strategy as a rule definition; a check against the original decides if it may auto-trade.
  if (path === "/pineconv" && m === "POST") { if (!agentReady) return bad("The Claude agent is not set up yet (run setup/setup-agent.mjs).", 503); const r = await startConvert(env, who.user, await body<Record<string, unknown>>(req)); return r.error ? bad(r.error) : json(r); }
  const pcv = path.match(/^\/pineconv\/([a-z0-9]{6,32})(\/verify)?$/);
  if (pcv && !pcv[2] && m === "GET") { if (agentReady) await finalizeConvert(env).catch(() => {}); const c = await getConvert(env.DB, who.user, pcv[1]); return c ? json(c) : bad("No such conversion.", 404); }
  if (pcv && !pcv[2] && m === "DELETE") { await deleteConvert(env.DB, who.user, pcv[1]); return json({ ok: true }); }
  if (pcv && pcv[2] && m === "POST") { const r = await verifyConvert(env.DB, who.user, pcv[1], await body<Record<string, unknown>>(req)); return r.error ? bad(r.error) : json(r); }
  if ((path === "/strategies/run" || path === "/strategies/rank") && m === "GET") {
    const q = url.searchParams, symbol = (q.get("symbol") || "SPY").trim().toUpperCase(), iv = q.get("interval") || "1d";
    if (!SYMBOL_RE.test(symbol)) return bad("Bad symbol");
    if (!(TV_INTERVALS as readonly string[]).includes(iv)) return bad("Bar size must be 5m, 15m, 1h or 1D.");
    const dir = q.get("dir") === "long" || q.get("dir") === "short" ? (q.get("dir") as "long" | "short") : "both", fee = Math.min(1, Math.max(0, Number(q.get("fee") ?? 0.02) || 0));
    try {
      const bars = finished((await candles(symbol, iv, TV_DAYS[iv])) as SBar[], iv);
      if (path === "/strategies/rank") { const rows = rankStrategies(bars, { direction: dir, commission_pct: fee }); return json({ symbol, interval: iv, bars: bars.length, buy_hold_pct: rows[0]?.buy_hold_pct ?? null, rows }); }
      let params: Record<string, number> = {}; try { params = JSON.parse(q.get("p") || "{}"); } catch { params = {}; }
      const sid = q.get("id") || "supertrend", cdef = sid.startsWith("c:") ? await customDef(env.DB, who.user, sid) : null;
      if (sid.startsWith("c:") && !cdef) return bad("That converted strategy does not exist.");
      return json({ ...runStrategy(cdef ?? sid, bars, { params, direction: dir, commission_pct: fee }), symbol, interval: iv });
    } catch (e) { return bad(String((e as Error).message || e).slice(0, 200)); }
  }
  // Promote to rule: store a tested strategy with its in-sample / out-of-sample numbers as a proposal; the admin decides.
  // Approval is a record only: nothing here starts trading.
  if (path === "/strategies/promoted" && m === "GET") return json(await listPromoted(env.DB));
  if (path === "/strategies/promoted" && m === "POST") {
    const b = await body<{ id?: unknown; symbol?: unknown; interval?: unknown; direction?: unknown; params?: unknown; fee?: unknown }>(req);
    const symbol = String(b.symbol || "").trim().toUpperCase(), iv = String(b.interval || "1d"), sid = String(b.id || "");
    if (!SYMBOL_RE.test(symbol)) return bad("Bad symbol");
    if (!(TV_INTERVALS as readonly string[]).includes(iv)) return bad("Bar size must be 5m, 15m, 1h or 1D.");
    const dir = b.direction === "long" || b.direction === "short" ? b.direction : "both", fee = Math.min(1, Math.max(0, Number(b.fee ?? 0.02) || 0));
    const params = b.params && typeof b.params === "object" && !Array.isArray(b.params) ? (b.params as Record<string, number>) : {};
    const cdef = sid.startsWith("c:") ? await customDef(env.DB, who.user, sid) : null;
    if (sid.startsWith("c:") ? !cdef : !catalog().some((s) => s.id === sid)) return bad("Unknown strategy.");
    try {
      // The numbers are computed here on finished bars; the browser's own figures are never stored.
      const bars = finished((await candles(symbol, iv, TV_DAYS[iv])) as SBar[], iv);
      const r = await addPromotion(env.DB, who.user, runStrategy(cdef ?? sid, bars, { params, direction: dir, commission_pct: fee }), symbol, iv);
      return r.error ? bad(r.error, 409) : json({ ...r, ...(await listPromoted(env.DB)) });
    } catch (e) { return bad(String((e as Error).message || e).slice(0, 200)); }
  }
  const prm = path.match(/^\/strategies\/promoted\/([a-z0-9]{6,32})(?:\/(approve|reject))?$/);
  if (prm && ((prm[2] && m === "POST") || (!prm[2] && m === "DELETE"))) {
    if (who.role !== "admin") return bad("Only the admin approves, rejects or removes promoted strategies.", 403);
    if (!prm[2]) { await removePromotion(env.DB, prm[1]); return json(await listPromoted(env.DB)); }
    const r = await decidePromotion(env.DB, prm[1], prm[2] as "approve" | "reject", who.user);
    return r.error ? bad(r.error) : json({ ...r, ...(await listPromoted(env.DB)) });
  }
  // Walk-forward test, portfolio test and the nightly re-check of approved strategies (all in nightly.ts; paper only).
  { const rr = await researchRoutes(env, who, req, url, path, m); if (rr) return rr; }
  if (path === "/tvauto" && m === "GET") return json(await listTvAuto(env.DB, who.user));
  if (path === "/tvauto" && m === "PUT") { const err = await setTvAuto(env.DB, who.user, await body<Record<string, unknown>>(req)); return err ? bad(err) : json(await listTvAuto(env.DB, who.user)); }
  const tva = path.match(/^\/tvauto\/([A-Za-z0-9.\-^=]{1,15})$/);
  if (tva && m === "DELETE") { await removeTvAuto(env.DB, who.user, tva[1]); return json(await listTvAuto(env.DB, who.user)); }

  // ---- ML signals: direction model and candle-signal filter
  if (path === "/ml" && m === "GET") return json(await mlView(env.DB, who.user));
  if (path === "/ml/train" && m === "POST") {
    if (who.role !== "admin") return bad("Only the admin trains the models.", 403);
    const b = await body<{ task?: string; market?: string; fast?: boolean }>(req);
    const r = await trainTask(env, b.task === "filter" ? "filter" : "direction", b.market === "crypto" ? "crypto" : "stocks", { fast: b.fast === true });
    return r.error ? bad(r.error) : json(r);
  }
  if (path === "/ml/settings" && m === "PUT") {
    if (who.role !== "admin") return bad("Only the admin changes how the models are used.", 403);
    const err = await saveMlSettings(env.DB, await body<Record<string, unknown>>(req)); return err ? bad(err) : json({ ok: true });
  }

  // ---- Options flow and dealer gamma (Cboe delayed chains)
  if (path === "/flow" && m === "GET") {
    try { return json(await optionsFlow(env, url.searchParams.get("symbol") || "SPY", url.searchParams.get("range") || "month")); }
    catch (e) { return bad(String((e as Error).message || e).slice(0, 200), 502); }
  }

  // ---- Research: thesis tracker and price watches (per user)
  if (path === "/thesis" && m === "GET") { if (agentReady) await finalizeTheses(env); return json(await listTheses(env.DB, who.user)); }
  if (path === "/thesis" && m === "POST") {
    if (!agentReady) return bad("The Claude agent is not set up yet (run setup/setup-agent.mjs).", 503);
    const r = await startThesis(env, await body<Record<string, unknown>>(req), who.user); return r.error ? bad(r.error) : json(r);
  }
  const tm = path.match(/^\/thesis\/([a-z0-9]{6,32})(\/update)?$/);
  if (tm && !tm[2] && m === "GET") { const t = await getThesis(env.DB, who.user, tm[1]); return t ? json(t) : bad("No such thesis.", 404); }
  if (tm && !tm[2] && m === "DELETE") { await deleteThesis(env.DB, who.user, tm[1]); return json({ ok: true }); }
  if (tm && tm[2] && m === "POST") {
    if (!agentReady) return bad("The Claude agent is not set up yet (run setup/setup-agent.mjs).", 503);
    const r = await updateThesis(env, tm[1], String((await body<{ note?: string }>(req)).note ?? ""), who.user); return r.error ? bad(r.error) : json(r);
  }
  if (path === "/watches" && m === "POST") {
    const b = await body<Record<string, unknown>>(req);
    // A watch that wakes the analyst spends Claude money: only for users allowed to.
    const err = await addWatch(env.DB, who.user, { ...b, action: who.ai ? b.action : "notify" }); return err ? bad(err) : json({ ok: true });
  }
  const wm = path.match(/^\/watches\/([a-z0-9]{6,32})$/);
  if (wm && m === "DELETE") { await deleteWatch(env.DB, who.user, wm[1]); return json({ ok: true }); }

  if (path === "/kronos" && m === "GET") {
    if (agentReady) await finalizeKronos(env);
    try { await evaluateForecasts(env.DB, 5); } catch { /* later */ }
    return json({ runs: await listKronos(env.DB), latest: await latestForecasts(env.DB), ready: agentReady, intervals: KRONOS_INTERVALS, kronos_gate: (await deskConfig(env.DB)).kronos_gate, score: await forecastScore(env.DB), stats: await kronosStats(env.DB), range: await rangeRecord(env.DB), range_cfg: { adjust: (await deskConfig(env.DB)).range_adjust, min_reach_pct: (await deskConfig(env.DB)).range_min_reach_pct, kronos_per_scan: (await deskConfig(env.DB)).range_kronos_per_scan } });
  }
  if (path === "/kronos/rearm" && m === "POST") { if (who.role !== "admin") return bad("Admin only.", 403); return json(await rearmKronos(env.DB)); }
  if (path === "/kronos/run" && m === "POST") {
    const b = await body<{ symbol?: unknown; interval?: unknown; pred?: unknown; builtin?: unknown }>(req);
    const r = b.builtin === true ? await runBuiltin(env.DB, String(b.symbol ?? ""), String(b.interval ?? "60m"), b.pred == null ? null : Number(b.pred), who.user)
      : await startKronos(env, String(b.symbol ?? ""), String(b.interval ?? "60m"), b.pred == null ? null : Number(b.pred), who.user);
    return r.error ? bad(r.error) : json(r);
  }
  if (path === "/kronos/latest" && m === "GET") {
    const syms = (url.searchParams.get("symbols") || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
    return json(await latestForecasts(env.DB, syms.length ? syms : undefined));
  }
  const km = path.match(/^\/kronos\/([a-z0-9]{6,32})$/);
  if (km && m === "GET") {
    const r = (await listKronos(env.DB, 200)).find((x) => x.id === km[1]);
    return r ? json(r) : bad("Forecast not found.", 404);
  }
  return null;
}
