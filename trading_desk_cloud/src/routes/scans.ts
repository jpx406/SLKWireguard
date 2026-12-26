// Routes: crypto desk, the learning loop, winners, plans, Deep Analysis, scans and routines, journal.
// Moved verbatim out of the single router that used to hold every route (src/index.ts); the order of the checks is unchanged.
import type { Env } from "../env";
import { addCash, resetAccount, summary } from "../paper";
import { getSettings, setSetting, getSetting, normalizeTrade, tradeStats, type Trade } from "../db";
import { candles, quotes, INTERVALS, SYMBOL_RE, marketInfo, marketStatus } from "../market";
import { ENGINES, capBlocks, isEngine, recordSpend, usageReport } from "../cost";
import { deepAfterBriefs, finalizeDeep, latestRatings, listDeep, startDeep } from "../deep";
import { listAuto, planFor, setAuto } from "../autochart";
import { backtestSignals, buildPlaybook, evaluatePicks, learnSummary, paperLearn, patternStats } from "../learn";
import { normalizePicks } from "../picks";
import { briefHealth } from "../health";
import { finalizeKronos, forecastScore, latestForecasts, startKronos } from "../kronos";
import { isCrypto } from "../market";
import { scoreGate } from "../strategy";
import { summary as paperSummary } from "../paper";
import { deepScorecard, scoreDeep } from "../deepscore";
import { finalizeRedflag, listRedflags } from "../redflag";
import { configContext, createSession, listAgentSkills, runTurn, syncConfigFile, CONFIG_MOUNT } from "../agent";
import { DEFAULT_FILTERS, EXCHANGES, SECTORS, describeFilters, sanitizeFilters } from "../filters";
import { RESULT_FORMAT, SLOTS, ensureBriefSchema, finalizeBriefs, getAutopilot, getScanFilters, CALENDAR, isTradingDay, nyNow, startBrief, type Autopilot, type SlotId } from "../briefs";
import { json, bad, body, HttpError, parseConfig, site, AI_ROUTES, ADMIN_WRITES, setupMarket, resetMarketSource, type Ctx } from "../http";

export async function scanRoutes(c: Ctx): Promise<Response | null> {
  const { req, env, url, who, path, m, agentReady } = c;
  void req; void env; void url; void who; void path; void m; void agentReady; void HttpError; void body; void bad; void json; void parseConfig; void site; void AI_ROUTES; void ADMIN_WRITES; void setupMarket; void resetMarketSource;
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
  if (path === "/paper/deposit" && m === "POST") {
    const amount = Math.round(Number((await body<{ amount?: unknown }>(req)).amount) * 100) / 100, cur = (await summary(env.DB, who.user)).account.starting_cash;
    if (!(amount >= 1 && cur + amount <= 100_000_000)) return bad("The amount must be at least $1, and the account can hold at most $100,000,000.");
    await addCash(env.DB, who.user, amount);
    return json(await summary(env.DB, who.user));
  }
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
      resetMarketSource(); await setupMarket(env);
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
    if (agentReady) { await finalizeDeep(env); await deepAfterBriefs(env); try { await finalizeRedflag(env); } catch { /* shown next time */ } }
    const ds = await getSettings(env.DB);
    // Scorecard: ratings whose 5 / 10 / 20-session horizons have passed are checked against what the price did.
    let scorecard: unknown = null; try { await scoreDeep(env.DB, 4); scorecard = await deepScorecard(env.DB); } catch { scorecard = null; }
    return json({ runs: await listDeep(env.DB), ratings: await latestRatings(env.DB), ready: agentReady && !!env.VAULT_ID, vault: !!env.VAULT_ID, deep_min_score: ds.deep_min_score, deep_max_per_brief: ds.deep_max_per_brief, scorecard, redflags: await listRedflags(env.DB) });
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
    try { return json(await candles(sym, iv, days)); } catch (e) { return bad(`Data error: ${(e as Error).message}`, marketStatus(e)); }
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

  return null;
}
