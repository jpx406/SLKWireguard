// Trading Desk on Cloudflare: static UI (./public) + JSON API under /api, behind Cloudflare Access.
import type { Env } from "./env";
import { loginOptions, loginFinish, registerOptions, registerFinish, listPasskeys, deletePasskey, deleteUserPasskeys } from "./passkeys";
import { forgotPassword, authenticate, login, logout, listUsers, createUser, updateUser, deleteUser, changeOwnPassword, type Identity } from "./auth";
import { autoTradeNewBriefs, hasAccount, leaderboard, cancelOrder, closePosition, getAccount, placeOrder, resetAccount, runEngine, sanitizePaperSettings, summary, updatePosition } from "./paper";
import { ensureSchema, getSettings, setSetting, getSetting, normalizeTrade, tradeStats, DEFAULT_SETTINGS, type Trade } from "./db";
import { candles, quotes, INTERVALS, SYMBOL_RE, setMarketBase, configureMarket, marketInfo, testAlpaca, type DataSource } from "./market";
import { ENGINES, capBlocks, isEngine, recordSpend, usageReport } from "./cost";
import { deepAfterBriefs, finalizeDeep, latestRatings, listDeep, startDeep } from "./deep";
import { listAuto, planFor, removeAuto, setAuto } from "./autochart";
import { backtestSignals, buildPlaybook, evaluatePicks, learnSummary, paperLearn, patternStats } from "./learn";
import { addWatch, deleteThesis, deleteWatch, finalizeTheses, getThesis, listTheses, startThesis, updateThesis } from "./thesis";
import { optionsFlow, setFlowBase } from "./flow";
import { tvProxy } from "./tvproxy";
import { customDef, deleteConvert, finalizeConvert, getConvert, listConvert, startConvert, verifyConvert } from "./pineconv";
import { catalog, rankStrategies, runStrategy, type Bar as SBar } from "./strategies";
import { TV_DAYS, TV_INTERVALS, finished, listTvAuto, removeTvAuto, setTvAuto } from "./tvauto";
import { addPromotion, decidePromotion, listPromoted, removePromotion } from "./promote";
import { researchRoutes } from "./nightly";
import { normalizePicks } from "./picks";
import { briefHealth } from "./health";
import { exposureFor } from "./exposure";
import { mlView, saveMlSettings, trainTask } from "./ml/engine";
import { KRONOS_INTERVALS, evaluateForecasts, finalizeKronos, forecastScore, kronosStats, latestForecasts, listKronos, rearmKronos, runBuiltin, startKronos } from "./kronos";
import { isCrypto } from "./market";
import { activeRules, decideVersion, failureReport, finalizeStrategy, listVersions, proposeFromStats, proposeWithClaude, retireActive, sanitizeRules, scoreGate, validateRules } from "./strategy";
import { summary as paperSummary, setKillSwitch } from "./paper";
import { kellyRead, marketRegime, recentRiskLog, regimeAccuracy, portfolioRisk } from "./risk";
import { masterApply, masterView } from "./master";
import { pairDetail, scanPairs } from "./pairs";
import { calibrateExits, exitsView, sanitizeExit } from "./exits";
import { QuoteHub, streamRoute } from "./stream";
import { deskConfig, saveDeskConfig } from "./deskcfg";
import { alertsView, testAlert } from "./alerts";
import { housekeep, housekeepingView } from "./housekeeping";
import { brokerView } from "./broker";
import { deepScorecard, scoreDeep } from "./deepscore";
import { investView } from "./invest";
import { configView, sourceStats, tradeLog, saveTradeTags } from "./sources";
import { deskAuto, listSessions, replayArgs, replayDay, replayDays, saveSession } from "./replay";
import { councilFor } from "./agents";
import { configContext, createSession, listAgentSkills, runTurn, syncConfigFile, CONFIG_MOUNT } from "./agent";
import { DEFAULT_FILTERS, EXCHANGES, SECTORS, describeFilters, sanitizeFilters } from "./filters";
import { RESULT_FORMAT, SLOTS, ensureBriefSchema, finalizeBriefs, getAutopilot, getScanFilters, CALENDAR, isTradingDay, nyNow, runSchedule, setClockShift, startBrief, type Autopilot, type SlotId } from "./briefs";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const bad = (detail: string, status = 400) => json({ detail }, status);

async function body<T>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "Invalid JSON body"); }
}
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

function parseConfig(raw: string) {
  if (!raw.trim()) return { config: null, error: null };
  try { return { config: JSON.parse(raw) as Record<string, unknown>, error: null }; }
  catch (e) { return { config: null, error: String((e as Error).message) }; }
}

/** Point market data at the configured source (setting cached for 30 s per isolate). */
let srcCache: { at: number; v: DataSource } | null = null;
async function setupMarket(env: Env) {
  setMarketBase(env.MARKET_DATA_BASE); setFlowBase(env.FLOW_DATA_BASE);
  if (!srcCache || Date.now() - srcCache.at > 30_000) {
    let v: DataSource = "auto";
    try { await ensureSchema(env.DB); v = await getSetting<DataSource>(env.DB, "data_source", "auto"); } catch { /* default */ }
    srcCache = { at: Date.now(), v };
  }
  configureMarket({ source: srcCache.v, keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY, alpacaBase: env.ALPACA_DATA_BASE });
}

// Claude-powered actions cost money: only the admin and users the admin allows may run them.
const AI_ROUTES = [/^\/chat$/, /^\/briefs\/run$/, /^\/deep\/run$/, /^\/kronos\/run$/, /^\/crypto\/forecast$/, /^\/strategy\/propose$/, /^\/thesis$/, /^\/thesis\/[a-z0-9]+\/update$/, /^\/pineconv$/];
// Shared settings: admin only.
const ADMIN_WRITES = [/^\/settings$/, /^\/guide$/, /^\/autopilot$/, /^\/scan-filters$/, /^\/users/];

/** GET /api/version (no login): the id of the running deploy. Open pages compare it with the one they loaded under. */
async function versionInfo(env: Env): Promise<Response> {
  const m = env.CF_VERSION_METADATA;
  let version = (m?.id || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
  if (!version) { // no metadata binding (an older wrangler.toml): fall back to the page's own fingerprint
    try { version = ((await env.ASSETS.fetch("https://assets.local/index.html", { method: "HEAD" })).headers.get("etag") || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8); } catch { /* unknown */ }
  }
  return Response.json({ version: version || "dev", at: m?.timestamp || null }, { headers: { "Cache-Control": "no-store" } });
}

/** The site a passkey belongs to: the request's own host. Local `wrangler dev` reports the route's host, so DEV_ORIGIN (in .dev.vars only) names the real one there. */
function site(env: Env, url: URL): { origin: string; host: string } {
  if (env.DEV_ORIGIN) { try { const o = new URL(env.DEV_ORIGIN); if (o.hostname === "localhost" || o.hostname === "127.0.0.1") return { origin: o.origin, host: o.hostname }; } catch { /* ignore a bad value */ } }
  return { origin: url.origin, host: url.hostname };
}

async function api(req: Request, env: Env, url: URL, who: Identity): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  const m = req.method;
  await ensureSchema(env.DB);
  await ensureBriefSchema(env.DB);
  // Each non-admin user keeps their own watchlist; the admin's is the shared one the scans use.
  if (who.role !== "admin" && path === "/settings") {
    const key = `watchlist:${who.user}`;
    if (m === "PUT") {
      const patch = (await body<{ settings?: Record<string, unknown> }>(req)).settings ?? {};
      if (Object.keys(patch).some((k) => k !== "watchlist")) return bad("Only the admin can change shared settings. You can change your own watchlist.", 403);
      const wl = Array.isArray(patch.watchlist) ? patch.watchlist.map((x) => String(x).trim().toUpperCase()).filter((x) => SYMBOL_RE.test(x)) : [];
      await setSetting(env.DB, key, [...new Set(wl)].slice(0, 40));
    }
    const s = await getSettings(env.DB);
    return json({ ...s, trader_config: "", watchlist: await getSetting(env.DB, key, s.watchlist) });
  }
  if (who.role !== "admin" && (path.startsWith("/users") || (m !== "GET" && ADMIN_WRITES.some((r) => r.test(path)))))
    return bad("Only the admin can change this.", 403);
  if (!who.ai && m !== "GET" && AI_ROUTES.some((r) => r.test(path))) return bad("Your account is not allowed to run Claude scans or chat. Ask the admin.", 403);

  if (path === "/market/test" && m === "GET") {
    if (who.role !== "admin") return bad("Only the admin can test the data connection.", 403);
    return json({ iex: await testAlpaca("iex"), sip: await testAlpaca("sip"), info: marketInfo() });
  }
  if (path === "/me" && m === "GET") return json({ user: who.user, role: who.role, ai: who.ai, password_login: !!env.LOGIN_PASSWORD, must_change: !!who.must_change, recovery: !!who.recovery, passkey: !!who.passkey });
  if (path === "/me/password" && m === "POST") {
    const b = await body<{ current?: string; next?: string }>(req);
    return changeOwnPassword(env, who, String(b.current ?? ""), String(b.next ?? ""));
  }
  // Face ID / fingerprint devices of the signed-in user.
  if (path === "/me/passkeys" && m === "GET") return json(await listPasskeys(env.DB, who.user));
  if (path === "/me/passkeys/options" && m === "POST") { if (!env.LOGIN_PASSWORD) return bad("Password login is not enabled."); return json(await registerOptions(env, who, site(env, url).host)); }
  if (path === "/me/passkeys" && m === "POST") {
    const err = await registerFinish(env, who, site(env, url).origin, await body<Record<string, unknown>>(req));
    return err ? bad(err) : json(await listPasskeys(env.DB, who.user));
  }
  const pk = path.match(/^\/me\/passkeys\/([A-Za-z0-9_-]{1,1024})$/);
  if (pk && m === "DELETE") { await deletePasskey(env.DB, who.user, pk[1]); return json(await listPasskeys(env.DB, who.user)); }

  // ---- users (admin)
  if (path === "/users" && m === "GET") return json(await listUsers(env.DB));
  if (path === "/users" && m === "POST") {
    const b = await body<{ username?: string; password?: string; ai?: boolean; role?: string }>(req);
    const err = await createUser(env.DB, String(b.username ?? "").trim().toLowerCase(), String(b.password ?? ""), b.ai === true, b.role === "admin" ? "admin" : "user");
    return err ? bad(err) : json(await listUsers(env.DB));
  }
  const um = path.match(/^\/users\/([a-z0-9_.-]{3,32})$/);
  if (um && m === "PUT") {
    const b = await body<{ password?: string; reset?: boolean; ai?: boolean; role?: string }>(req);
    const err = await updateUser(env.DB, um[1], {
      ...(b.reset === true ? { reset: true } : {}),
      ...(typeof b.password === "string" && b.password ? { password: b.password } : {}),
      ...(typeof b.ai === "boolean" ? { ai: b.ai } : {}),
      ...(b.role === "admin" || b.role === "user" ? { role: b.role } : {}),
    });
    return err ? bad(err) : json(await listUsers(env.DB));
  }
  if (um && m === "DELETE") { await deleteUser(env.DB, um[1]); if (um[1] !== "admin") await deleteUserPasskeys(env.DB, um[1]); return json(await listUsers(env.DB)); }

  // ---- paper trading (per user)
  if (path === "/paper" && m === "GET") {
    // ?user=<name> views someone else's account read-only; every write below always uses the caller's own account.
    const target = url.searchParams.get("user") || who.user;
    if (target !== who.user && !(target.length <= 100 && (await hasAccount(env.DB, target)))) return bad("No paper account for that user.", 404);
    await runEngine(env.DB, target);
    return json({ ...(await summary(env.DB, target)), read_only: target !== who.user });
  }
  if (path === "/paper/accounts" && m === "GET") return json(await leaderboard(env.DB));
  if (path === "/paper/orders" && m === "POST") {
    const b = await body<Record<string, unknown>>(req);
    const r = await placeOrder(env.DB, who.user, {
      symbol: String(b.symbol ?? ""), side: b.side === "short" ? "short" : "long",
      type: b.type === "limit" || b.type === "stop" ? b.type : "market",
      price: b.price as number | null, qty: b.qty as number | null, amount_usd: b.amount_usd as number | null,
      stop: b.stop as number | null, target: b.target as number | null, note: b.note == null ? null : String(b.note), source: "manual",
      exit_mode: b.exit_mode === "eod" || b.exit_mode === "hold" ? b.exit_mode : null,
    });
    return r.error ? bad(r.error) : json(r);
  }
  const om = path.match(/^\/paper\/orders\/([a-z0-9]{6,32})$/);
  if (om && m === "DELETE") return (await cancelOrder(env.DB, who.user, om[1])) ? json({ ok: true }) : bad("Order not found or no longer working.", 404);
  const pm = path.match(/^\/paper\/positions\/([a-z0-9]{6,32})(\/close)?$/);
  if (pm && pm[2] && m === "POST") { const r = await closePosition(env.DB, who.user, pm[1]); return r.error ? bad(r.error) : json(r); }
  if (pm && !pm[2] && m === "PUT") {
    const b = await body<{ stop?: unknown; target?: unknown; exit_mode?: unknown }>(req);
    const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
    const err = await updatePosition(env.DB, who.user, pm[1], "stop" in b ? n(b.stop) : undefined, "target" in b ? n(b.target) : undefined,
      b.exit_mode === "eod" || b.exit_mode === "hold" ? b.exit_mode : undefined);
    return err ? bad(err) : json({ ok: true });
  }
  if (path === "/paper/settings" && m === "PUT") {
    const a = await getAccount(env.DB, who.user);
    const next = sanitizePaperSettings((await body<{ settings: unknown }>(req)).settings, a.s);
    await env.DB.prepare("UPDATE paper_accounts SET settings = ? WHERE user = ?").bind(JSON.stringify(next), who.user).run();
    return json(next);
  }
  // Chart autopilot: an amount of paper money that trades one symbol automatically (entries from the plan or a
  // strong candle signal, exits at the stop / target or on a reversal signal).
  if (path === "/paper/auto" && m === "GET") return json(await listAuto(env.DB, who.user));
  if (path === "/paper/auto" && m === "PUT") {
    const r = await setAuto(env.DB, who.user, await body<{ symbol: unknown; amount_usd?: unknown; rule?: unknown; enabled?: unknown; stop?: unknown; target?: unknown }>(req));
    return r.error ? bad(r.error) : json({ ...r, rows: await listAuto(env.DB, who.user) });
  }
  const am = path.match(/^\/paper\/auto\/([A-Za-z0-9.\-]{1,15})$/);
  if (am && m === "DELETE") { await removeAuto(env.DB, who.user, am[1]); return json({ ok: true, rows: await listAuto(env.DB, who.user) }); }
  // The one desk config: limits, switches and order-engine parameters every automatic path reads, plus the
  // thresholds in force for this account, so every page shows the same numbers.
  if (path === "/config" && m === "GET") return json(await configView(env.DB, who.user));
  if (path === "/config" && m === "PUT") {
    if (who.role !== "admin") return bad("Only the admin changes the desk config.", 403);
    const b = await body<{ config?: unknown; reset?: unknown }>(req); await saveDeskConfig(env.DB, b.config, b.reset === true);
    return json(await configView(env.DB, who.user));
  }
  // Alerts out of the app (Telegram / webhook), database housekeeping, and the optional Alpaca PAPER mirror.
  if (path === "/alerts" && m === "GET") return json(await alertsView(env, who.role === "admin"));
  if (path === "/alerts/test" && m === "POST") { if (who.role !== "admin") return bad("Only the admin sends a test alert.", 403); return json(await testAlert(env, who.user)); }
  if (path === "/housekeeping" && m === "GET") { if (who.role !== "admin") return bad("Admin only.", 403); return json(await housekeepingView(env.DB)); }
  if (path === "/housekeeping/run" && m === "POST") { if (who.role !== "admin") return bad("Admin only.", 403); await housekeep(env.DB); return json(await housekeepingView(env.DB)); }
  if (path === "/broker" && m === "GET") return json(await brokerView(env, who.role === "admin"));
  // Invest: one simple recommendation per symbol from everything the desk knows, with how far each input can be trusted.
  if (path === "/invest" && m === "GET") return json(await investView(env.DB, who.user));
  // Results per part of the desk (the table next to the per-source kill switches) and the automatic trade log.
  if (path === "/sources" && m === "GET") return json(await sourceStats(env.DB, who.user, Math.max(7, Math.min(365, Number(url.searchParams.get("days")) || 90))));
  if (path === "/tradelog" && m === "GET") return json(await tradeLog(env.DB, who.user));
  if (path === "/tradelog/note" && m === "PUT") {
    const b = await body<{ id?: unknown; note?: unknown }>(req), id = String(b.id || "");
    if (!/^[a-z0-9]{6,40}$/i.test(id)) return bad("Bad trade id");
    const own = await env.DB.prepare("SELECT 1 FROM paper_positions WHERE id = ? AND user = ?").bind(id, who.user).first(); if (!own) return bad("Trade not found", 404);
    const notes = (await getSetting<Record<string, string>>(env.DB, `trade_notes:${who.user}`, {})) || {}; const text = String(b.note || "").slice(0, 600);
    if (text) notes[id] = text; else delete notes[id];
    await setSetting(env.DB, `trade_notes:${who.user}`, notes); return json({ ok: true });
  }
  if (path === "/tradelog/tags" && m === "PUT") {
    const r = await saveTradeTags(env.DB, who.user, await body<{ id?: unknown; setup?: unknown; mistake?: unknown }>(req));
    return "error" in r ? bad(r.error, r.status ?? 400) : json(r);
  }
  // Replay: one past day bar by bar, for practice. Reads market data only; never touches the paper account.
  if (path === "/replay/days" && m === "GET") {
    const a = replayArgs(url.searchParams.get("symbol"), url.searchParams.get("interval")); if ("error" in a) return bad(a.error);
    try { return json(await replayDays(a.symbol, a.interval)); } catch (e) { return bad(`Data error: ${(e as Error).message}`, 502); }
  }
  if (path === "/replay/day" && m === "GET") {
    const a = replayArgs(url.searchParams.get("symbol"), url.searchParams.get("interval"), url.searchParams.get("day"), true); if ("error" in a) return bad(a.error);
    try { const r = await replayDay(a.symbol, a.interval, a.day!); return "error" in r ? bad(r.error!, 404) : json(r); } catch (e) { return bad(`Data error: ${(e as Error).message}`, 502); }
  }
  if (path === "/replay/auto" && m === "POST") {
    const b = await body<{ symbol?: unknown; interval?: unknown; day?: unknown }>(req), a = replayArgs(b.symbol, b.interval, b.day, true); if ("error" in a) return bad(a.error);
    try { const r = await deskAuto(env.DB, a.symbol, a.interval, a.day!); return "error" in r ? bad(r.error!, 404) : json(r); } catch (e) { return bad(`Data error: ${(e as Error).message}`, 502); }
  }
  if (path === "/replay/sessions" && m === "GET") return json(await listSessions(env.DB, who.user));
  if (path === "/replay/session" && m === "POST") { const r = await saveSession(env.DB, who.user, await body<unknown>(req)); return "error" in r ? bad(r.error) : json(r); }
  // Live price stream (websocket) for signed-in users; a plain GET says whether it is available.
  if (path === "/stream" && m === "GET") return streamRoute(req, env, marketInfo().active);
  // Exit engine: the stop / target policy in force, what was learned from the desk's own plans, and the edge guard.
  if (path === "/exits" && m === "GET") return json(await exitsView(env.DB));
  if (path === "/exits" && m === "PUT") {
    if (who.role !== "admin") return bad("Only the admin changes the exit policy.", 403);
    const b = await body<{ policy?: unknown; reset?: unknown }>(req);
    await setSetting(env.DB, "exit_policy_user", b.reset === true ? null : sanitizeExit(b.policy, sanitizeExit((await getSetting<Record<string, unknown> | null>(env.DB, "exit_policy_user", null)) || {})));
    return json(await exitsView(env.DB));
  }
  if (path === "/exits/calibrate" && m === "POST") { if (who.role !== "admin") return bad("Admin only.", 403); await calibrateExits(env.DB); return json(await exitsView(env.DB)); }
  // Self-improving loop: failure analyzer, proposals (stats or Claude), validation, versions with approve / reject.
  const agentReady = !!(env.AGENT_ID && env.ENVIRONMENT_ID && env.ANTHROPIC_API_KEY);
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
    return json({ runs: await listKronos(env.DB), latest: await latestForecasts(env.DB), ready: agentReady, intervals: KRONOS_INTERVALS, kronos_gate: (await deskConfig(env.DB)).kronos_gate, score: await forecastScore(env.DB), stats: await kronosStats(env.DB) });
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
  // Crypto desk: a per-user pair list, live quotes, Kronos forecasts, crypto paper positions, the FOMO app link.
  const cwKey = `crypto_watchlist:${who.user}`;
  if (path === "/crypto" && m === "GET") {
    const s = await getSettings(env.DB);
    const wl = await getSetting<string[]>(env.DB, cwKey, s.crypto_watchlist);
    if (agentReady) await finalizeKronos(env);
    const q = await quotes(wl);
    const pos = (await env.DB.prepare("SELECT * FROM paper_positions WHERE user = ? AND status = 'open'").bind(who.user).all<{ symbol: string }>()).results.filter((p) => isCrypto(p.symbol));
    return json({ watchlist: wl, quotes: q, forecasts: await latestForecasts(env.DB, wl), positions: pos, fomo_link: s.fomo_link, auto: Object.fromEntries((await listAuto(env.DB, who.user)).filter((a) => isCrypto(a.symbol)).map((a) => [a.symbol, a])) });
  }
  if (path === "/crypto/dashboard" && m === "GET") {
    const ps = await paperSummary(env.DB, who.user);
    const pos = ps.positions.filter((p) => isCrypto(p.symbol)), trades = ps.trades.filter((t) => isCrypto(t.symbol));
    const realized = trades.reduce((a, t) => a + (t.pnl ?? 0), 0), unreal = pos.reduce((a, p) => a + (p.unrealized ?? 0), 0), wins = trades.filter((t) => (t.pnl ?? 0) > 0).length;
    let cum = 0; const curve = [...trades].sort((a, b) => (a.closed_at ?? 0) - (b.closed_at ?? 0)).map((t) => ({ day: t.day_closed || "", equity: (cum += t.pnl ?? 0) }));
    const wl = await getSetting<string[]>(env.DB, cwKey, (await getSettings(env.DB)).crypto_watchlist);
    const q = await quotes(wl);
    const scan = await env.DB.prepare("SELECT id, day, label, status, created_at, data FROM briefs WHERE slot = 'cryptoscan' AND status = 'done' ORDER BY created_at DESC LIMIT 1").first<{ id: string; day: string; label: string; status: string; created_at: string; data: string | null }>();
    let scanData: { market?: unknown; picks?: unknown[] } | null = null; try { scanData = scan?.data ? JSON.parse(scan.data) : null; } catch { scanData = null; }
    const outcomes = (await env.DB.prepare("SELECT symbol, slot, status, r_result, day, score, side FROM pick_outcomes WHERE slot = 'cryptoscan' AND symbol != '-' ORDER BY created_at DESC LIMIT 60").all()).results;
    return json({ positions: pos, trades: trades.slice(0, 30), realized: Math.round(realized * 100) / 100, unrealized: Math.round(unreal * 100) / 100, wins, closed: trades.length, curve, quotes: q, forecasts: await latestForecasts(env.DB, wl), forecast_score: await forecastScore(env.DB),
      scan: scan ? { id: scan.id, day: scan.day, created_at: scan.created_at, market: scanData?.market ?? null, picks: scanData?.picks ?? [] } : null, outcomes, auto: (await listAuto(env.DB, who.user)).filter((a) => isCrypto(a.symbol)) });
  }
  if (path === "/crypto/watchlist" && m === "PUT") {
    const b = await body<{ watchlist?: unknown }>(req);
    const wl = (Array.isArray(b.watchlist) ? b.watchlist : []).map((x) => String(x).trim().toUpperCase()).filter((x) => SYMBOL_RE.test(x) && isCrypto(x)).slice(0, 30);
    await setSetting(env.DB, cwKey, wl);
    return json({ watchlist: wl });
  }
  if (path === "/crypto/forecast" && m === "POST") {
    // Forecast every pair on the list (one sandbox session each, queued by the finalize loop).
    const b = await body<{ interval?: unknown }>(req);
    const wl = await getSetting<string[]>(env.DB, cwKey, (await getSettings(env.DB)).crypto_watchlist);
    const out: Record<string, unknown> = {};
    for (const sym of wl) out[sym] = await startKronos(env, sym, String(b.interval ?? "60m"), null, who.user);
    return json(out);
  }
  // Learning loop: outcomes of every recommendation, the playbook, pattern reliability and the signal backtester.
  if (path === "/learn" && m === "GET") {
    const days = Math.max(7, Math.min(365, Number(url.searchParams.get("days")) || 90));
    try { await evaluatePicks(env.DB, 8); } catch { /* data hiccup */ }
    let playbook = await getSetting<{ at: number } | null>(env.DB, "learn_playbook", null);
    if (!playbook || Date.now() / 1000 - playbook.at > 24 * 3600) { try { playbook = await buildPlaybook(env.DB); } catch { /* later */ } }
    const s = await getSettings(env.DB);
    let score_calibration = null; try { score_calibration = await scoreGate(env.DB, true); } catch { /* shown as unavailable */ }
    return json({ ...(await learnSummary(env.DB, days)), paper: await paperLearn(env.DB, days), playbook, learn_apply: s.learn_apply, learn_min_n: s.learn_min_n, score_calibration });
  }
  if (path === "/learn/run" && m === "POST") {
    if (who.role !== "admin") return bad("Admin only.", 403);
    const r = await evaluatePicks(env.DB, 40);
    return json({ ...r, playbook: await buildPlaybook(env.DB) });
  }
  const pstat = path.match(/^\/learn\/patterns\/([A-Za-z0-9.\-^=]{1,15})$/);
  if (pstat && m === "GET") {
    const iv = url.searchParams.get("interval") || "5m";
    if (!INTERVALS[iv]) return bad("Unknown interval");
    try { return json(await patternStats(env.DB, pstat[1].toUpperCase(), iv, url.searchParams.get("refresh") === "1")); } catch (e) { return bad(String((e as Error).message)); }
  }
  if (path === "/learn/backtest" && m === "POST") {
    const b = await body<{ symbol?: unknown; interval?: unknown; days?: unknown; min_strength?: unknown; hold_bars?: unknown }>(req);
    const symbol = String(b.symbol || "").toUpperCase(), iv = String(b.interval || "5m");
    if (!SYMBOL_RE.test(symbol)) return bad("Bad symbol"); if (!INTERVALS[iv]) return bad("Unknown interval");
    const days = Math.max(2, Math.min(730, Number(b.days) || (iv === "1d" ? 365 : 30)));
    const bars = (await candles(symbol, iv, days)) as { time: number; open: number; high: number; low: number; close: number; volume: number }[];
    const done = bars.filter((x) => x.time + (iv === "1d" ? 86400 : 300) <= Date.now() / 1000);
    return json({ symbol, interval: iv, days, ...backtestSignals(done, { minStrength: Math.max(1, Math.min(3, Number(b.min_strength) || 2)), holdBars: Math.max(2, Math.min(200, Number(b.hold_bars) || (iv === "1d" ? 10 : 24))) }) });
  }
  // Winners / copy desk: the latest "winners" brief with the ratings and chart autopilots of its picks.
  if (path === "/winners" && m === "GET") {
    await ensureBriefSchema(env.DB);
    const { results } = await env.DB.prepare("SELECT * FROM briefs WHERE slot = 'winners' ORDER BY created_at DESC LIMIT 8").all<Record<string, unknown>>();
    const parse = (v: unknown, dflt: unknown) => { try { return typeof v === "string" ? JSON.parse(v) : dflt; } catch { return dflt; } };
    const briefs = results.map((r) => { const data = parse(r.data, null) as Record<string, unknown> | null; return { ...r, picks: normalizePicks(parse(r.picks, [])).picks, data: data && typeof data === "object" && Array.isArray(data.picks) ? { ...data, picks: normalizePicks(data.picks).picks } : data }; });
    const auto = await listAuto(env.DB, who.user);
    return json({ briefs, ratings: await latestRatings(env.DB), auto: Object.fromEntries(auto.map((a) => [a.symbol, a])), slot: SLOTS.find((s) => s.id === "winners") });
  }
  // Put an amount of paper money on several winners at once (chart autopilot, entries from the plan or a candle signal).
  if (path === "/winners/auto" && m === "POST") {
    const b = await body<{ symbols?: unknown; amount_usd?: unknown; rule?: unknown }>(req);
    const syms = (Array.isArray(b.symbols) ? b.symbols : []).map((s) => String(s).toUpperCase()).filter((s) => SYMBOL_RE.test(s)).slice(0, 20);
    if (!syms.length) return bad("Pick at least one symbol.");
    const out: Record<string, unknown> = {};
    for (const s of syms) out[s] = await setAuto(env.DB, who.user, { symbol: s, amount_usd: b.amount_usd, rule: b.rule ?? "both", enabled: true });
    return json({ results: out, rows: await listAuto(env.DB, who.user) });
  }
  // The plan a chart watches for this symbol (your position / order, today's recommendation, or a Deep Analysis).
  const plm = path.match(/^\/plan\/([A-Za-z0-9.\-^=]{1,15})$/);
  if (plm && m === "GET") return json({ symbol: plm[1].toUpperCase(), plan: await planFor(env.DB, who.user, plm[1].toUpperCase()) });
  if (path === "/paper/reset" && m === "POST") {
    const cash = Number((await body<{ starting_cash?: unknown }>(req)).starting_cash);
    if (!(cash >= 100 && cash <= 100_000_000)) return bad("Starting cash must be between $100 and $100,000,000.");
    await resetAccount(env.DB, who.user, Math.round(cash * 100) / 100);
    return json(await summary(env.DB, who.user));
  }

  if (path === "/status" && m === "GET") {
    const s = await getSettings(env.DB);
    const { config, error } = parseConfig(s.trader_config);
    return json({
      config, config_error: error, config_mount: CONFIG_MOUNT,
      paper: config ? config.paper !== false : null,
      agent_ready: !!(env.ANTHROPIC_API_KEY && env.AGENT_ID && env.ENVIRONMENT_ID),
      market: marketInfo(),
      calendar: CALENDAR,
      server_time: new Date().toISOString(),
    });
  }

  if (path === "/settings" && m === "GET") return json(await getSettings(env.DB));
  if (path === "/settings" && m === "PUT") {
    const patch = (await body<{ settings: Record<string, unknown> }>(req)).settings ?? {};
    if ("watchlist" in patch) {
      const wl = Array.isArray(patch.watchlist) ? patch.watchlist.map((x) => String(x).trim().toUpperCase()).filter((x) => SYMBOL_RE.test(x)) : [];
      await setSetting(env.DB, "watchlist", [...new Set(wl)].slice(0, 40));
    }
    if ("data_source" in patch) {
      const v = String(patch.data_source);
      if (!["auto", "yahoo", "alpaca_iex", "alpaca_sip"].includes(v)) return bad("Unknown data source.");
      await setSetting(env.DB, "data_source", v);
      srcCache = null; await setupMarket(env);
    }
    if ("session_budget_usd" in patch) {
      const b = Number(patch.session_budget_usd);
      if (!(b > 0 && b <= 100)) return bad("Session budget must be between 0 and 100 USD.");
      await setSetting(env.DB, "session_budget_usd", b);
    }
    if ("daily_cap_usd" in patch) {
      const c = Number(patch.daily_cap_usd);
      if (!(c >= 0 && c <= 10_000)) return bad("Daily cap must be between 0 (no cap) and 10,000 USD.");
      await setSetting(env.DB, "daily_cap_usd", Math.round(c * 100) / 100);
    }
    if ("reuse_research" in patch) await setSetting(env.DB, "reuse_research", patch.reuse_research !== false);
    if ("deep_min_score" in patch) {
      const n = Number(patch.deep_min_score);
      if (!(n >= 0 && n <= 100)) return bad("Deep-analysis score threshold: 0 (off) to 100.");
      await setSetting(env.DB, "deep_min_score", Math.round(n));
    }
    if ("learn_apply" in patch) await setSetting(env.DB, "learn_apply", !!patch.learn_apply);
    if ("kronos_samples" in patch) { const n = Number(patch.kronos_samples); if (!(n >= 1 && n <= 100)) return bad("Kronos samples: 1 to 100."); await setSetting(env.DB, "kronos_samples", Math.round(n)); }
    if ("fomo_link" in patch) { const v = String(patch.fomo_link || "").trim(); if (v && !/^https:\/\/[^\s]{3,200}$/.test(v)) return bad("FOMO link must be an https URL."); await setSetting(env.DB, "fomo_link", v); }
    if ("crypto_watchlist" in patch) await setSetting(env.DB, "crypto_watchlist", (Array.isArray(patch.crypto_watchlist) ? patch.crypto_watchlist : []).map((x) => String(x).trim().toUpperCase()).filter((x) => SYMBOL_RE.test(x) && isCrypto(x)).slice(0, 30));
    if ("learn_min_n" in patch) { const n = Number(patch.learn_min_n); if (!(n >= 5 && n <= 100)) return bad("Playbook minimum trades per group: 5 to 100."); await setSetting(env.DB, "learn_min_n", Math.round(n)); }
    if ("deep_max_per_brief" in patch) {
      const n = Number(patch.deep_max_per_brief);
      if (!(n >= 1 && n <= 20)) return bad("Deep analyses per brief: 1 to 20.");
      await setSetting(env.DB, "deep_max_per_brief", Math.round(n));
    }
    if ("engines" in patch) {
      const e = (patch.engines && typeof patch.engines === "object" ? patch.engines : {}) as Record<string, unknown>;
      const keys = new Set([...SLOTS.map((x) => x.id as string), "chat", "deep", "kronos", "strategy", "thesis", "pineconv"]);
      await setSetting(env.DB, "engines", Object.fromEntries(Object.entries(e).filter(([k, v]) => keys.has(k) && isEngine(v) && v !== "default")));
    }
    if ("trader_config" in patch) {
      const raw = String(patch.trader_config ?? "");
      if (raw.length > 100_000) return bad("Config too large.");
      const { error } = parseConfig(raw);
      if (error) return bad(`trader/config.json is not valid JSON: ${error}`);
      await setSetting(env.DB, "trader_config", raw);
      if (env.ANTHROPIC_API_KEY) await syncConfigFile(env, raw);
    }
    return json(await getSettings(env.DB));
  }

  // ---- Deep Analysis (TradingAgents in the sandbox)
  if (path === "/deep" && m === "GET") {
    if (agentReady) { await finalizeDeep(env); await deepAfterBriefs(env); }
    const ds = await getSettings(env.DB);
    // Scorecard: ratings whose 5 / 10 / 20-session horizons have passed are checked against what the price did.
    let scorecard: unknown = null; try { await scoreDeep(env.DB, 4); scorecard = await deepScorecard(env.DB); } catch { scorecard = null; }
    return json({ runs: await listDeep(env.DB), ratings: await latestRatings(env.DB), ready: agentReady && !!env.VAULT_ID, vault: !!env.VAULT_ID, deep_min_score: ds.deep_min_score, deep_max_per_brief: ds.deep_max_per_brief, scorecard });
  }
  if (path === "/deep/run" && m === "POST") {
    if (!env.AGENT_ID || !env.ENVIRONMENT_ID || !env.ANTHROPIC_API_KEY) return bad("Agent not configured.", 503);
    const b = await body<{ symbol?: string }>(req);
    const r = await startDeep(env, String(b.symbol ?? ""), who.user);
    return r.error ? bad(r.error) : json({ id: r.id });
  }
  const dm = path.match(/^\/deep\/([a-z0-9]{6,32})$/);
  if (dm && m === "GET") {
    const r = await env.DB.prepare("SELECT * FROM deep_runs WHERE id = ?").bind(dm[1]).first<Record<string, unknown>>();
    if (!r) return bad("Not found", 404);
    return json({ ...r, data: r.data ? JSON.parse(String(r.data)) : null });
  }
  if (path === "/ratings" && m === "GET") return json(await latestRatings(env.DB));

  if (path === "/usage" && m === "GET") {
    if (who.role !== "admin") return bad("Only the admin can see Claude spending.", 403);
    const s = await getSettings(env.DB);
    return json({ ...(await usageReport(env.DB, nyNow().date)), daily_cap_usd: s.daily_cap_usd, deep_min_score: s.deep_min_score, deep_max_per_brief: s.deep_max_per_brief, learn_apply: s.learn_apply, learn_min_n: s.learn_min_n, kronos_gate: s.kronos_gate, kronos_samples: s.kronos_samples, fomo_link: s.fomo_link, reuse_research: s.reuse_research, engines: s.engines,
      engine_options: Object.entries(ENGINES).map(([id, e]) => ({ id, label: e.label })), slots: SLOTS.map(({ id, label }) => ({ id, label })) });
  }

  if (path === "/guide" && m === "GET") return json({ markdown: await getSetting(env.DB, "guide_md", "") });
  if (path === "/guide" && m === "PUT") {
    const md = String((await body<{ markdown: string }>(req)).markdown ?? "");
    if (md.length > 500_000) return bad("Guide too large.");
    await setSetting(env.DB, "guide_md", md);
    return json({ ok: true });
  }

  if (path === "/skills" && m === "GET") {
    if (!env.AGENT_ID || !env.ANTHROPIC_API_KEY) return json([]);
    return json(await listAgentSkills(env));
  }

  if (path === "/chat" && m === "POST") {
    if (!env.AGENT_ID || !env.ENVIRONMENT_ID || !env.ANTHROPIC_API_KEY) return bad("Agent not configured. Run setup/setup-agent.mjs and set AGENT_ID, ENVIRONMENT_ID and the ANTHROPIC_API_KEY secret.", 503);
    const b = await body<{ prompt?: string; session_id?: string | null }>(req);
    const prompt = String(b.prompt ?? "").trim();
    if (!prompt) return bad("Empty prompt");
    if (prompt.length > 50_000) return bad("Prompt too long");
    let sid = b.session_id ?? null;
    if (sid && !/^[A-Za-z0-9_-]{8,128}$/.test(sid)) return bad("Bad session id");
    let text = prompt;
    const s = await getSettings(env.DB), day = nyNow().date;
    const capped = await capBlocks(env.DB, s.daily_cap_usd, day);
    if (capped) return bad(capped, 429);
    const engine = isEngine(s.engines?.chat) ? s.engines.chat : "default";
    if (!sid) {
      sid = await createSession(env, s.session_budget_usd, engine);
      text = configContext(s.trader_config) + prompt;
    }
    const chatSid = sid;
    const onCost = (cost: string | null) => recordSpend(env.DB, { session_id: chatSid, kind: "chat", user: who.user, day, cost, engine });
    return new Response(runTurn(env, sid, text, onCost), { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }

  if (path === "/briefs" && m === "GET") {
    const agentReady = !!(env.AGENT_ID && env.ENVIRONMENT_ID && env.ANTHROPIC_API_KEY);
    if (agentReady) await finalizeBriefs(env);
    const { results } = await env.DB.prepare("SELECT * FROM briefs ORDER BY created_at DESC LIMIT 30").all<Record<string, unknown>>();
    const ny = nyNow();
    return json({
      autopilot: await getAutopilot(env.DB), result_format: RESULT_FORMAT,
      slots: SLOTS.map(({ id, label, et }) => ({ id, label, et })),
      trading_day: isTradingDay(ny), ny_minutes: ny.minutes, agent_ready: agentReady,
      briefs: results.map((r) => {
        const parse = (v: unknown, d: unknown) => { try { return v ? JSON.parse(String(v)) : d; } catch { return d; } };
        const params = parse(r.params, null);
        // Picks are normalised on the way out too, so briefs stored before the parser fix show clean tickers and per-row R:R.
        const data = parse(r.data, null) as Record<string, unknown> | null, clean = (v: unknown) => normalizePicks(v).picks;
        return { ...r, picks: clean(parse(r.picks, [])), data: data && typeof data === "object" && Array.isArray(data.picks) ? { ...data, picks: clean(data.picks) } : data, params, filters: params ? describeFilters(sanitizeFilters(params)) : null };
      }),
      ny_date: ny.date,
    });
  }
  // Routine health: last success, last cost and failures / skips in 7 days per routine, plus what deserves a banner.
  if (path === "/briefs/health" && m === "GET") {
    await ensureBriefSchema(env.DB);
    return json({ ...(await briefHealth(env.DB, SLOTS.map(({ id, label, et }) => ({ id, label, et })), await getAutopilot(env.DB))), ny_date: nyNow().date });
  }
  if (path === "/briefs/run" && m === "POST") {
    if (!env.AGENT_ID || !env.ENVIRONMENT_ID || !env.ANTHROPIC_API_KEY) return bad("Agent not configured.", 503);
    const rb = await body<{ slot: string; filters?: unknown }>(req);
    const slot = String(rb.slot) as SlotId;
    if (!SLOTS.some((s) => s.id === slot)) return bad("Unknown brief");
    const running = await env.DB.prepare("SELECT 1 FROM briefs WHERE status IN ('starting','running') AND slot = ? LIMIT 1").bind(slot).first();
    if (running) return bad("That brief is already running.", 409);
    return json({ id: await startBrief(env, slot, undefined, rb.filters ? sanitizeFilters(rb.filters) : undefined) });
  }
  if (path === "/scan-filters" && m === "GET") {
    const f = await getScanFilters(env.DB);
    return json({ filters: f, defaults: DEFAULT_FILTERS, sectors: SECTORS, exchanges: EXCHANGES, summary: describeFilters(f) });
  }
  if (path === "/scan-filters" && m === "PUT") {
    const f = sanitizeFilters((await body<{ filters: unknown }>(req)).filters);
    await setSetting(env.DB, "scan_filters", f);
    return json({ filters: f, summary: describeFilters(f) });
  }
  if (path === "/autopilot" && m === "PUT") {
    const b = await body<Partial<Autopilot>>(req);
    const cur = await getAutopilot(env.DB);
    const next: Autopilot = { enabled: typeof b.enabled === "boolean" ? b.enabled : cur.enabled, slots: { ...cur.slots } };
    for (const s of SLOTS) if (typeof b.slots?.[s.id] === "boolean") next.slots[s.id] = b.slots[s.id];
    await setSetting(env.DB, "autopilot", next);
    return json(next);
  }

  const cm = path.match(/^\/candles\/([^/]+)$/);
  if (cm && m === "GET") {
    const sym = decodeURIComponent(cm[1]).toUpperCase(), iv = url.searchParams.get("interval") || "5m";
    if (!SYMBOL_RE.test(sym)) return bad("Bad symbol");
    if (!(iv in INTERVALS)) return bad("Bad interval");
    const daysQ = url.searchParams.get("days");
    const days = daysQ === null ? undefined : Number(daysQ);
    if (days !== undefined && !(days >= 1 && days <= 3650)) return bad("days must be 1-3650");
    try { return json(await candles(sym, iv, days)); } catch (e) { return bad(`Data error: ${(e as Error).message}`, 502); }
  }
  if (path === "/quotes" && m === "GET") {
    const syms = (url.searchParams.get("symbols") || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 40);
    if (syms.some((s) => !SYMBOL_RE.test(s))) return bad("Bad symbol");
    return json(await quotes(syms));
  }

  if (path === "/journal" && m === "GET") {
    const { results } = await env.DB.prepare("SELECT * FROM journal WHERE user = ? ORDER BY date DESC, created_at DESC LIMIT 2000").bind(who.user).all<Trade>();
    return json(results.map(tradeStats));
  }
  if (path === "/journal" && m === "POST") {
    const t = { id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), ...normalizeTrade((await body<{ trade: Record<string, unknown> }>(req)).trade ?? {}) };
    if (!t.symbol) return bad("Symbol required");
    await env.DB.prepare("INSERT INTO journal (id,date,symbol,side,qty,entry,stop,exit,fees,setup,notes,user) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(t.id, t.date, t.symbol, t.side, t.qty, t.entry, t.stop, t.exit, t.fees, t.setup, t.notes, who.user).run();
    return json(tradeStats(t));
  }
  const jm = path.match(/^\/journal\/([A-Za-z0-9]{1,32})$/);
  if (jm && m === "DELETE") {
    await env.DB.prepare("DELETE FROM journal WHERE id = ? AND user = ?").bind(jm[1], who.user).run();
    return json({ ok: true });
  }

  return bad("Not found", 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (env.DEV_CLOCK_SHIFT_SEC) setClockShift(Number(env.DEV_CLOCK_SHIFT_SEC));
    if (url.pathname.startsWith("/api/")) await setupMarket(env);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    if (req.method === "GET" && url.pathname === "/api/version") return versionInfo(env);
    if (req.method === "POST" && url.pathname === "/api/login") {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return bad("JSON required", 415);
      await ensureSchema(env.DB);
      return login(req, env);
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/login/")) {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return bad("JSON required", 415);
      await ensureSchema(env.DB);
      if (url.pathname === "/api/login/forgot") return forgotPassword(req, env);
      if (url.pathname === "/api/login/passkey/options") return json(await loginOptions(env, site(env, url).host));
      if (url.pathname === "/api/login/passkey") return loginFinish(req, env, site(env, url).origin, site(env, url).host);
    }
    if (req.method === "POST" && url.pathname === "/api/logout") return logout();
    const who = await authenticate(req, env);
    if (who instanceof Response) return who;
    // First sign-in with the initial password: nothing works until the user has chosen their own.
    if (who.must_change && !/^\/api\/me(\/password)?$/.test(url.pathname)) return Response.json({ detail: "Change your password first.", must_change: true }, { status: 403 });
    if (req.method !== "GET" && req.headers.get("content-type")?.split(";")[0] !== "application/json") return bad("JSON required", 415);
    try {
      return await api(req, env, url, who);
    } catch (e) {
      if (e instanceof HttpError) return bad(e.message, e.status);
      const err = e as { status?: number; message?: string };
      return bad(err.message || "Server error", err.status && err.status >= 400 && err.status < 600 ? 502 : 500);
    }
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (env.DEV_CLOCK_SHIFT_SEC) setClockShift(Number(env.DEV_CLOCK_SHIFT_SEC));
    ctx.waitUntil(setupMarket(env).then(() => runSchedule(env)));
  },
} satisfies ExportedHandler<Env>;

export { DEFAULT_SETTINGS, QuoteHub };
