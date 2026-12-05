// Alpaca PAPER mirror (off by default; desk config `broker_mirror`). When an AUTOMATIC order fills in the app's own
// simulator, the same order is also sent to the user's Alpaca PAPER account, so broker-style fills can be compared
// with the simulator's. This is a simulated account at the broker: no real money.
//
// SAFETY: this file can only talk to https://paper-api.alpaca.markets. paperBase() is the one place the address is
// decided and alpaca() is the one place a request leaves; every request goes through both. The only override is
// ALPACA_PAPER_BASE for tests, and any host other than paper-api.alpaca.markets, localhost or 127.0.0.1 is REFUSED
// (the mirror switches itself off with a clear message). The live trading host is never contacted.
//
//  · queueMirror(db, order, fill)  from the paper engine's fill(): one row per automatic, whole-share stock order. Never throws.
//  · flushBroker(env)              every minute from runSchedule: submit queued rows, read back fills, and when the
//                                  app's position has closed, cancel the open legs and close the Alpaca position.
import type { Env } from "./env";
import { getSetting, setSetting } from "./db";
import { deskConfig, saveDeskConfig } from "./deskcfg";
import { isCrypto } from "./market";

export const ALPACA_PAPER = "https://paper-api.alpaca.markets";
const ALLOWED_HOSTS = ["paper-api.alpaca.markets", "localhost", "127.0.0.1"];
const TIMEOUT_MS = 8000, STALE_QUEUE_S = 15 * 60, MAX_CLOSE_TRIES = 6;
export const NOT_PAPER_KEYS = "Alpaca refused the keys: these keys are not paper-trading keys (or lack trading permission). The mirror is switched off; fix ALPACA_KEY_ID / ALPACA_SECRET_KEY, then switch it on again.";

export class BrokerRefused extends Error {}
/** THE host guard. Returns the origin every request is built on, or throws. Only the paper host (https) or a local test server pass. */
export function paperBase(env: { ALPACA_PAPER_BASE?: string }): string {
  const raw = String(env.ALPACA_PAPER_BASE ?? "").trim() || ALPACA_PAPER;
  let u: URL;
  try { u = new URL(raw); } catch { throw new BrokerRefused("The broker address is not a valid URL. The mirror only talks to paper-api.alpaca.markets."); }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (!ALLOWED_HOSTS.includes(u.hostname) || u.username || u.password) throw new BrokerRefused(`Refused: "${u.hostname}" is not the Alpaca PAPER host. The mirror only talks to paper-api.alpaca.markets and never to a live account.`);
  if (!local && (u.protocol !== "https:" || u.port)) throw new BrokerRefused("Refused: the Alpaca PAPER host must be reached over https on the default port.");
  if (local && u.protocol !== "http:" && u.protocol !== "https:") throw new BrokerRefused("Refused: a local test server must be http or https.");
  return u.origin;
}
const hasKeys = (env: Env) => !!(env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY);

type Reply = { status: number; ok: boolean; json: Record<string, unknown> | null; auth: boolean; message: string };
/** THE request function. Paths are fixed to /v2/…; redirects are not followed, so an answer can never move the call to another host. */
async function alpaca(env: Env, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<Reply> {
  const base = paperBase(env); // throws for anything but the paper host
  if (!/^\/v2\/[A-Za-z0-9_\-.:\/?=&%]+$/.test(path)) throw new BrokerRefused("Refused: not an Alpaca v2 path.");
  const url = new URL(base + path);
  if (url.origin !== base) throw new BrokerRefused("Refused: the request would leave the Alpaca PAPER host.");
  const res = await fetch(url.href, { method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "APCA-API-KEY-ID": env.ALPACA_KEY_ID || "", "APCA-API-SECRET-KEY": env.ALPACA_SECRET_KEY || "", accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  let text = ""; try { text = await res.text(); } catch { /* empty */ }
  let json: Record<string, unknown> | null = null; try { const j = JSON.parse(text); json = j && typeof j === "object" ? j : null; } catch { /* not JSON */ }
  // 401 is always the keys. A 403 with a numeric Alpaca `code` is an order the account may not place (buying power,
  // shares held by another order …): that is one rejected order, not bad keys. A bare 403 ("forbidden.") is the keys.
  const auth = res.status === 401 || (res.status === 403 && !(json && Number(json.code) > 0));
  const message = String((json && json.message) || text || `HTTP ${res.status}`).replace(/\s+/g, " ").slice(0, 200);
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json, auth, message };
}

// ------------------------------------------------------------------------------------------- storage
export type MirrorRow = {
  order_id: string; user: string; symbol: string; side: string; qty: number; sim_fill: number; stop: number | null; target: number | null;
  status: string; alpaca_id: string | null; alpaca_status: string | null; broker_fill: number | null; diff_bps: number | null; error: string | null;
  queued_at: number; updated_at: number; tries: number;
};
// status: queued -> submitting -> submitted -> filled -> closing -> closed; or rejected / skipped / error.
const schema = new WeakSet<object>();
async function ensure(db: D1Database) {
  if (schema.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS broker_mirror (order_id TEXT PRIMARY KEY, user TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL, qty INTEGER NOT NULL,
    sim_fill REAL NOT NULL, stop REAL, target REAL, status TEXT NOT NULL, alpaca_id TEXT, alpaca_status TEXT, broker_fill REAL, diff_bps REAL, error TEXT,
    queued_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS broker_mirror_status ON broker_mirror (status, updated_at)").run();
  schema.add(db);
}
const nowS = () => Math.floor(Date.now() / 1000);
type State = { last_error: string | null; last_error_at: number | null; last_ok_at: number | null };
const getState = (db: D1Database) => getSetting<State>(db, "broker_state", { last_error: null, last_error_at: null, last_ok_at: null });
async function setError(db: D1Database, msg: string) { try { await setSetting(db, "broker_state", { ...(await getState(db)), last_error: msg.slice(0, 300), last_error_at: nowS() }); } catch { /* shown next time */ } }
async function setOk(db: D1Database) { try { const s = await getState(db); if (s.last_error || !s.last_ok_at || nowS() - s.last_ok_at > 3600) await setSetting(db, "broker_state", { last_error: null, last_error_at: null, last_ok_at: nowS() }); } catch { /* cosmetic */ } }
/** Switch the mirror off (desk config) and say why. It stays off until the admin switches it on again. */
async function disable(db: D1Database, msg: string) {
  try { await saveDeskConfig(db, { broker_mirror: false }); } catch { /* the error line still explains */ }
  await setError(db, msg);
}
const set = (db: D1Database, id: string, patch: Partial<MirrorRow>) => {
  const keys = Object.keys(patch) as (keyof MirrorRow)[];
  return db.prepare(`UPDATE broker_mirror SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE order_id = ?`).bind(...keys.map((k) => patch[k] ?? null), nowS(), id).run();
};

// ------------------------------------------------------------------------------------------- pure helpers
/** Alpaca writes share classes with a dot (BRK.B); the app's data symbols use a dash. Anything that is not a plain US stock symbol is not mirrored. */
export function alpacaSymbol(symbol: string): string | null {
  const s = String(symbol || "").toUpperCase().replace("-", ".");
  return /^[A-Z]{1,5}(\.[A-Z])?$/.test(s) ? s : null;
}
const price = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(4)); // Alpaca refuses sub-penny prices above $1
/** The order sent to POST /v2/orders: a market day order; bracket with both exits, OTO with only a stop, plain otherwise. */
export function orderBody(m: { order_id: string; symbol: string; side: string; qty: number; stop: number | null; target: number | null }) {
  const base = { symbol: alpacaSymbol(m.symbol) ?? m.symbol, qty: String(m.qty), side: m.side === "short" ? "sell" : "buy", type: "market", time_in_force: "day", client_order_id: m.order_id };
  if (m.stop != null && m.target != null) return { ...base, order_class: "bracket", take_profit: { limit_price: price(m.target) }, stop_loss: { stop_price: price(m.stop) } };
  if (m.stop != null) return { ...base, order_class: "oto", stop_loss: { stop_price: price(m.stop) } };
  return base;
}
/** Broker fill against the simulator's, in basis points. Positive = the broker fill was WORSE (paid more on a buy, got less on a short sale). */
export function diffBps(side: string, sim: number, broker: number): number | null {
  if (!(sim > 0) || !(broker > 0)) return null;
  return Math.round(((broker - sim) / sim) * 10000 * (side === "short" ? -1 : 1) * 10) / 10;
}

// ------------------------------------------------------------------------------------------- outbox
type FilledOrder = { id: string; user: string; symbol: string; side: string; qty: number; stop: number | null; target: number | null; source: string };
/** Called when an order fills in the simulator. Queues it for the mirror when the mirror is on and the order qualifies
 *  (automatic, a stock, whole shares). Never throws; knows nothing about keys or the network. */
export async function queueMirror(db: D1Database, o: FilledOrder, fillPrice: number): Promise<boolean> {
  try {
    if (o.source === "manual" || isCrypto(o.symbol) || !Number.isInteger(o.qty) || o.qty <= 0 || !(fillPrice > 0) || !alpacaSymbol(o.symbol)) return false;
    if (!(await deskConfig(db)).broker_mirror) return false;
    await ensure(db);
    const t = nowS();
    const r = await db.prepare("INSERT OR IGNORE INTO broker_mirror (order_id, user, symbol, side, qty, sim_fill, stop, target, status, queued_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)")
      .bind(o.id, o.user, o.symbol, o.side, o.qty, fillPrice, o.stop ?? null, o.target ?? null, t, t).run();
    return !!r.meta.changes;
  } catch { return false; }
}

// ------------------------------------------------------------------------------------------- the cron step
const OPEN_AT_BROKER = new Set(["new", "accepted", "pending_new", "partially_filled", "held", "accepted_for_bidding", "pending_replace", "replaced", "calculated", "done_for_day", "suspended"]);
const DEAD_AT_BROKER = new Set(["canceled", "expired", "rejected", "stopped", "pending_cancel"]);
type AOrder = { id?: string; status?: string; filled_avg_price?: string | number | null; filled_qty?: string | number | null; legs?: AOrder[] | null };

/** Store what an Alpaca order object says about our row. */
async function absorb(db: D1Database, m: MirrorRow, o: AOrder) {
  const status = String(o.status || ""), fillPx = Number(o.filled_avg_price);
  const patch: Partial<MirrorRow> = { alpaca_id: String(o.id || m.alpaca_id || ""), alpaca_status: status, error: null };
  if (status === "filled" && fillPx > 0) { patch.status = "filled"; patch.broker_fill = fillPx; patch.diff_bps = diffBps(m.side, m.sim_fill, fillPx); }
  else if (DEAD_AT_BROKER.has(status)) { patch.status = "rejected"; patch.error = `Alpaca ${status} the order`; }
  else patch.status = "submitted";
  await set(db, m.order_id, patch);
  return patch.status!;
}
class AuthStop extends Error {}
const check = (r: Reply) => { if (r.auth) throw new AuthStop(); return r; };

async function submit(env: Env, db: D1Database, m: MirrorRow) {
  const claim = await db.prepare("UPDATE broker_mirror SET status = 'submitting', updated_at = ? WHERE order_id = ? AND status = 'queued'").bind(nowS(), m.order_id).run();
  if (!claim.meta.changes) return; // another run has it
  let r: Reply;
  try { r = check(await alpaca(env, "POST", "/v2/orders", orderBody(m))); }
  catch (e) { if (e instanceof AuthStop || e instanceof BrokerRefused) throw e; await set(db, m.order_id, { status: "queued", tries: m.tries + 1, error: "could not reach Alpaca; will retry" }); return; }
  if (r.ok && r.json) { await absorb(db, m, r.json as AOrder); return; }
  if (r.status === 422 && /client_order_id/i.test(r.message)) { await adopt(env, db, m); return; } // already sent by an earlier run
  if (r.status === 429 || r.status >= 500) { await set(db, m.order_id, { status: "queued", tries: m.tries + 1, error: `Alpaca answered ${r.status}; will retry` }); return; }
  await set(db, m.order_id, { status: "rejected", error: `Alpaca refused the order (${r.status}): ${r.message}` });
}
/** A row whose submit never recorded an answer: find the order by our id; if Alpaca never got it, it is simply not mirrored. */
async function adopt(env: Env, db: D1Database, m: MirrorRow) {
  const r = check(await alpaca(env, "GET", `/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(m.order_id)}`));
  if (r.ok && r.json) await absorb(db, m, r.json as AOrder);
  else if (r.status === 404) await set(db, m.order_id, { status: "skipped", error: "the order did not reach Alpaca" });
}
async function poll(env: Env, db: D1Database, m: MirrorRow) {
  const r = check(await alpaca(env, "GET", `/v2/orders/${encodeURIComponent(m.alpaca_id!)}`));
  if (r.ok && r.json) await absorb(db, m, r.json as AOrder);
  else if (r.status === 404) await set(db, m.order_id, { status: "error", error: "Alpaca no longer knows this order" });
}
/** The app's position is closed: step 1 cancels whatever is still working at Alpaca (the entry if it never filled, else the stop / target legs). */
async function beginClose(env: Env, db: D1Database, m: MirrorRow) {
  const r = check(await alpaca(env, "GET", `/v2/orders/${encodeURIComponent(m.alpaca_id!)}?nested=true`));
  if (!r.ok || !r.json) { if (r.status === 404) await set(db, m.order_id, { status: "error", error: "Alpaca no longer knows this order" }); return; }
  const o = r.json as AOrder, status = String(o.status || ""), fillPx = Number(o.filled_avg_price), filledQty = Number(o.filled_qty) || 0;
  const cancel = async (id?: string) => { if (id) check(await alpaca(env, "DELETE", `/v2/orders/${encodeURIComponent(id)}`)); };
  if (OPEN_AT_BROKER.has(status)) await cancel(o.id);
  for (const leg of o.legs ?? []) if (OPEN_AT_BROKER.has(String(leg.status || ""))) await cancel(leg.id);
  const patch: Partial<MirrorRow> = { alpaca_status: status, tries: 0, error: null };
  if (fillPx > 0 && m.broker_fill == null) { patch.broker_fill = fillPx; patch.diff_bps = diffBps(m.side, m.sim_fill, fillPx); }
  // Nothing bought at the broker: nothing to close there.
  if (filledQty <= 0) { patch.status = "closed"; patch.error = "closed in the app before Alpaca filled the entry: nothing to compare"; }
  else patch.status = "closing";
  await set(db, m.order_id, patch);
}
/** Step 2, a minute later (the cancels have landed): close the Alpaca position so the two books stay in step. */
async function finishClose(env: Env, db: D1Database, m: MirrorRow) {
  const sym = alpacaSymbol(m.symbol)!;
  // Another mirrored trade in the same symbol is still open: close only this trade's shares.
  const others = (await db.prepare("SELECT COUNT(*) AS n FROM broker_mirror WHERE symbol = ? AND order_id != ? AND status IN ('submitted', 'filled')").bind(m.symbol, m.order_id).first<{ n: number }>())?.n ?? 0;
  const r = check(await alpaca(env, "DELETE", `/v2/positions/${encodeURIComponent(sym)}${others ? `?qty=${m.qty}` : ""}`));
  if (r.ok) await set(db, m.order_id, { status: "closed", error: null });
  else if (r.status === 404) await set(db, m.order_id, { status: "closed", error: null, alpaca_status: "flat" }); // the broker's own stop or target already closed it
  else if (m.tries + 1 >= MAX_CLOSE_TRIES) await set(db, m.order_id, { status: "error", tries: m.tries + 1, error: `could not close the Alpaca position (${r.status}): ${r.message}. Close ${sym} in the Alpaca paper account by hand.` });
  else await set(db, m.order_id, { tries: m.tries + 1, error: `closing: Alpaca answered ${r.status}: ${r.message}` });
}

/** Every minute. Does nothing unless the mirror is on, the keys exist and the address passes the host guard. */
export async function flushBroker(env: Env): Promise<{ ran: boolean; reason?: string }> {
  const db = env.DB;
  let on = false; try { on = (await deskConfig(db)).broker_mirror; } catch { return { ran: false, reason: "config" }; }
  if (!on) return { ran: false, reason: "off" };
  if (!hasKeys(env)) { await setError(db, "The mirror is on but ALPACA_KEY_ID / ALPACA_SECRET_KEY are not set."); return { ran: false, reason: "keys" }; }
  try { paperBase(env); } catch (e) { await disable(db, (e as Error).message); return { ran: false, reason: "host" }; }
  try {
    await ensure(db);
    const t = nowS();
    // Not sent in time (the mirror was blocked or Alpaca was down): a late market order would not be the same trade.
    await db.prepare("UPDATE broker_mirror SET status = 'skipped', error = 'not sent within 15 minutes of the simulator fill', updated_at = ? WHERE status = 'queued' AND queued_at < ?").bind(t, t - STALE_QUEUE_S).run();
    const queued = (await db.prepare("SELECT * FROM broker_mirror WHERE status = 'queued' ORDER BY queued_at LIMIT 10").all<MirrorRow>()).results;
    for (const m of queued) await submit(env, db, m);
    const stuck = (await db.prepare("SELECT * FROM broker_mirror WHERE status = 'submitting' AND updated_at < ? LIMIT 5").bind(t - 120).all<MirrorRow>()).results;
    for (const m of stuck) await adopt(env, db, m);
    let live: (MirrorRow & { pos_status: string | null })[] = [];
    try {
      live = (await db.prepare(`SELECT m.*, (SELECT p.status FROM paper_positions p WHERE p.order_id = m.order_id LIMIT 1) AS pos_status
        FROM broker_mirror m WHERE m.status IN ('submitted', 'filled', 'closing') ORDER BY m.updated_at LIMIT 40`).all<MirrorRow & { pos_status: string | null }>()).results;
    } catch { live = []; }
    for (const m of live) {
      try {
        if (m.status === "closing") await finishClose(env, db, m);
        else if (m.pos_status === "closed" && m.alpaca_id) await beginClose(env, db, m);
        else if (m.status === "submitted" && m.alpaca_id) await poll(env, db, m);
      } catch (e) { if (e instanceof AuthStop || e instanceof BrokerRefused) throw e; /* network: next minute */ }
    }
    if (queued.length || stuck.length || live.length) await setOk(db);
    return { ran: true };
  } catch (e) {
    if (e instanceof AuthStop) { await disable(db, NOT_PAPER_KEYS); return { ran: false, reason: "auth" }; }
    if (e instanceof BrokerRefused) { await disable(db, e.message); return { ran: false, reason: "host" }; }
    await setError(db, `Mirror step failed: ${String((e as Error)?.message || e).slice(0, 160)}`);
    return { ran: false, reason: "error" };
  }
}

// ------------------------------------------------------------------------------------------- API
/** GET /api/broker: the switch, whether keys exist (boolean only), the last error, the last 50 mirrored orders and the average difference. */
export async function brokerView(env: Env, admin: boolean) {
  const db = env.DB, cfg = await deskConfig(db);
  let base_ok = true, base_error: string | null = null; try { paperBase(env); } catch (e) { base_ok = false; base_error = (e as Error).message; }
  const state = await getState(db);
  let rows: MirrorRow[] = [], agg: { n: number; avg: number | null } | null = null;
  try {
    await ensure(db);
    if (admin) rows = (await db.prepare("SELECT * FROM broker_mirror ORDER BY queued_at DESC LIMIT 50").all<MirrorRow>()).results;
    agg = await db.prepare("SELECT COUNT(*) AS n, AVG(diff_bps) AS avg FROM broker_mirror WHERE diff_bps IS NOT NULL").first<{ n: number; avg: number | null }>();
  } catch { /* empty */ }
  const n = agg?.n ?? 0, avg = n && agg?.avg != null ? Math.round(agg.avg * 10) / 10 : null, enabled = cfg.broker_mirror;
  const last_error = state.last_error || base_error;
  const summary = `Simulator vs Alpaca paper: ${!enabled ? "mirror off" : !hasKeys(env) ? "mirror on, but the Alpaca keys are not set" : "mirror on"}. ${n
    ? `${n} ${n === 1 ? "order" : "orders"} compared; the Alpaca fill was on average ${Math.abs(avg!)} basis points ${avg! > 0 ? "worse" : avg! < 0 ? "better" : "different (the same)"} than the simulator's.`
    : "No fills compared yet."}${last_error ? ` Last problem: ${last_error}` : ""}`;
  return { enabled, keys: hasKeys(env), base_ok, last_error, rows: rows.map((r) => ({ ...r, difference_bps: r.diff_bps })), compared: n, average_bps: avg, summary,
    note: "Paper account only (paper-api.alpaca.markets). A positive difference means the Alpaca paper fill was worse than the simulator's." };
}
