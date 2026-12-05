// Routes: settings, users, sign-in devices, the paper account and the chart autopilot.
// Moved verbatim out of the single router that used to hold every route (src/index.ts); the order of the checks is unchanged.
import type { Env } from "../env";
import { registerOptions, registerFinish, listPasskeys, deletePasskey, deleteUserPasskeys } from "../passkeys";
import { listUsers, createUser, updateUser, deleteUser, changeOwnPassword } from "../auth";
import { hasAccount, leaderboard, cancelOrder, closePosition, getAccount, placeOrder, runEngine, sanitizePaperSettings, summary, updatePosition } from "../paper";
import { getSettings, setSetting, getSetting } from "../db";
import { SYMBOL_RE, marketInfo, testAlpaca } from "../market";
import { listAuto, removeAuto, setAuto } from "../autochart";
import { json, bad, body, HttpError, parseConfig, site, AI_ROUTES, ADMIN_WRITES, setupMarket, resetMarketSource, type Ctx } from "../http";

export async function accountRoutes(c: Ctx): Promise<Response | null> {
  const { req, env, url, who, path, m, agentReady } = c;
  void req; void env; void url; void who; void path; void m; void agentReady; void HttpError; void body; void bad; void json; void parseConfig; void site; void AI_ROUTES; void ADMIN_WRITES; void setupMarket; void resetMarketSource;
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
  return null;
}
