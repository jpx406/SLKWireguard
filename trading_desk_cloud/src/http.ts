// Small HTTP helpers shared by every route module.
import type { Env } from "./env";
import type { Identity } from "./auth";
import { ensureSchema, getSetting } from "./db";
import { configureMarket, setMarketBase, type DataSource } from "./market";
import { setFlowBase } from "./flow";

export const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
export const bad = (detail: string, status = 400) => json({ detail }, status);

export async function body<T>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "Invalid JSON body"); }
}
export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

/** What every route handler gets. A handler returns a Response when the request is its own, or null to let the next one try. */
export type Ctx = { req: Request; env: Env; url: URL; who: Identity; path: string; m: string; agentReady: boolean };

export function parseConfig(raw: string) {
  if (!raw.trim()) return { config: null, error: null };
  try { return { config: JSON.parse(raw) as Record<string, unknown>, error: null }; }
  catch (e) { return { config: null, error: String((e as Error).message) }; }
}

export function site(env: Env, url: URL): { origin: string; host: string } {
  if (env.DEV_ORIGIN) { try { const o = new URL(env.DEV_ORIGIN); if (o.hostname === "localhost" || o.hostname === "127.0.0.1") return { origin: o.origin, host: o.hostname }; } catch { /* ignore a bad value */ } }
  return { origin: url.origin, host: url.hostname };
}

// Claude-powered actions cost money: only the admin and users the admin allows may run them.
export const AI_ROUTES = [/^\/chat$/, /^\/briefs\/run$/, /^\/deep\/run$/, /^\/kronos\/run$/, /^\/crypto\/forecast$/, /^\/strategy\/propose$/, /^\/thesis$/, /^\/thesis\/[a-z0-9]+\/update$/, /^\/pineconv$/];
// Shared settings: admin only.
export const ADMIN_WRITES = [/^\/settings$/, /^\/guide$/, /^\/autopilot$/, /^\/scan-filters$/, /^\/users/];

/** Point market data at the configured source (setting cached for 30 s per isolate). */
let srcCache: { at: number; v: DataSource } | null = null;
export async function setupMarket(env: Env) {
  setMarketBase(env.MARKET_DATA_BASE); setFlowBase(env.FLOW_DATA_BASE);
  if (!srcCache || Date.now() - srcCache.at > 30_000) {
    let v: DataSource = "auto";
    try { await ensureSchema(env.DB); v = await getSetting<DataSource>(env.DB, "data_source", "auto"); } catch { /* default */ }
    srcCache = { at: Date.now(), v };
  }
  configureMarket({ source: srcCache.v, keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY, alpacaBase: env.ALPACA_DATA_BASE });
}
/** Forget the cached data source (after the admin changes it) so the next request reads it again. */
export function resetMarketSource() { srcCache = null; }
