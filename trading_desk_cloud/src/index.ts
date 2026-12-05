// Trading Desk on Cloudflare: static UI (./public) + JSON API under /api, behind Cloudflare Access.
import type { Env } from "./env";
import { loginOptions, loginFinish } from "./passkeys";
import { forgotPassword, authenticate, login, logout, type Identity } from "./auth";
import { ensureSchema, DEFAULT_SETTINGS } from "./db";
import { QuoteHub } from "./stream";
import { ensureBriefSchema, runSchedule, setClockShift } from "./briefs";

import { json, bad, HttpError, site, setupMarket, type Ctx } from "./http";
import { accountRoutes } from "./routes/account";
import { deskRoutes } from "./routes/desk";
import { labRoutes } from "./routes/research";
import { scanRoutes } from "./routes/scans";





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

async function api(req: Request, env: Env, url: URL, who: Identity): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  const m = req.method;
  await ensureSchema(env.DB);
  await ensureBriefSchema(env.DB);
  // The routes live in four modules; each returns null when the request is not its own. Order matters and is the
  // same as when they were one long function.
  const c: Ctx = { req, env, url, who, path, m, agentReady: !!(env.AGENT_ID && env.ENVIRONMENT_ID && env.ANTHROPIC_API_KEY) };
  for (const route of [accountRoutes, deskRoutes, labRoutes, scanRoutes]) { const r = await route(c); if (r) return r; }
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
