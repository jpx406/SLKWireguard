// Routes: desk config, alerts, housekeeping, Invest, per-source results, journal data, replay, price stream, exit engine.
// Moved verbatim out of the single router that used to hold every route (src/index.ts); the order of the checks is unchanged.
import type { Env } from "../env";
import { setSetting, getSetting } from "../db";
import { marketInfo, marketStatus } from "../market";
import { calibrateExits, exitsView, sanitizeExit } from "../exits";
import { streamRoute } from "../stream";
import { saveDeskConfig } from "../deskcfg";
import { alertsView, testAlert } from "../alerts";
import { housekeep, housekeepingView } from "../housekeeping";
import { brokerView } from "../broker";
import { investView } from "../invest";
import { configView, sourceStats, tradeLog, saveTradeTags } from "../sources";
import { deskAuto, listSessions, replayArgs, replayDay, replayDays, saveSession } from "../replay";
import { json, bad, body, HttpError, parseConfig, site, AI_ROUTES, ADMIN_WRITES, setupMarket, resetMarketSource, type Ctx } from "../http";

export async function deskRoutes(c: Ctx): Promise<Response | null> {
  const { req, env, url, who, path, m, agentReady } = c;
  void req; void env; void url; void who; void path; void m; void agentReady; void HttpError; void body; void bad; void json; void parseConfig; void site; void AI_ROUTES; void ADMIN_WRITES; void setupMarket; void resetMarketSource;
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
    try { return json(await replayDays(a.symbol, a.interval)); } catch (e) { return bad(`Data error: ${(e as Error).message}`, marketStatus(e)); }
  }
  if (path === "/replay/day" && m === "GET") {
    const a = replayArgs(url.searchParams.get("symbol"), url.searchParams.get("interval"), url.searchParams.get("day"), true); if ("error" in a) return bad(a.error);
    try { const r = await replayDay(a.symbol, a.interval, a.day!); return "error" in r ? bad(r.error!, 404) : json(r); } catch (e) { return bad(`Data error: ${(e as Error).message}`, marketStatus(e)); }
  }
  if (path === "/replay/auto" && m === "POST") {
    const b = await body<{ symbol?: unknown; interval?: unknown; day?: unknown }>(req), a = replayArgs(b.symbol, b.interval, b.day, true); if ("error" in a) return bad(a.error);
    try { const r = await deskAuto(env.DB, a.symbol, a.interval, a.day!); return "error" in r ? bad(r.error!, 404) : json(r); } catch (e) { return bad(`Data error: ${(e as Error).message}`, marketStatus(e)); }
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
  return null;
}
