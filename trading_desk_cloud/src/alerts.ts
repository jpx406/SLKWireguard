// Alerts out of the app: Telegram and / or a generic webhook. Both are optional Worker secrets
// (`wrangler secret put TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ALERT_WEBHOOK_URL`); with neither set, nothing is sent.
//  · queueAlert(db, …)   safe from anywhere (the paper engine only has `db`): writes a row to an outbox. Never throws.
//  · flushAlerts(env)    every minute from runSchedule: sends the queued rows.
//  · alertChecks(env)    every minute from runSchedule: queues what no single code path owns (routine health,
//                        a source switched off, the end-of-day summary).
//  · sendAlert(env, db, …) sends to every configured channel. Never throws, 5 s per channel, drops a repeat of the
//                        same event + title within 10 minutes, keeps the last 50 in alert_log.
// No token, chat id or webhook URL is ever stored, logged or returned: only "ok" or a scrubbed error text.
import type { Env } from "./env";
import { getSetting, setSetting } from "./db";
import { ALERT_EVENTS, ALERT_EVENT_LABEL, SOURCE_LABEL, deskConfig } from "./deskcfg";
import { routineHealth, type BriefRow } from "./health";
import { SLOTS, getAutopilot, isTradingDay, nyNow, sessionTimes } from "./briefs";

export type AlertEvent = (typeof ALERT_EVENTS)[number] | "test";
export type AlertInput = { event: AlertEvent; title: string; text: string; data?: unknown; /** send at most once ever for this key (e.g. one halt per day) */ key?: string };
export type ChannelResult = { ok: boolean; error?: string };
export type SendResult = { sent: boolean; skipped?: string; channels: { telegram?: ChannelResult; webhook?: ChannelResult } };

const TIMEOUT_MS = 5000, DEDUPE_S = 600, KEEP = 50;
const nowS = () => Math.floor(Date.now() / 1000);
const r2 = (n: number) => Math.round(n * 100) / 100;
/** 201.8 -> "201.80"; sub-dollar prices keep 4 decimals. */
export const px = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "-" : Math.abs(n) < 1 ? n.toFixed(4) : n.toFixed(2));
const money = (n: number) => `${n >= 0 ? "+" : "-"}${Math.abs(n).toFixed(2)}`;
const rText = (r: number | null) => (r == null ? "" : `, ${r >= 0 ? "+" : ""}${r.toFixed(2)}R`);

const schema = new WeakSet<object>();
async function ensure(db: D1Database) {
  if (schema.has(db)) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS alert_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, event TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, data TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS alert_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, event TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, channels TEXT NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS alert_keys (key TEXT PRIMARY KEY, at INTEGER NOT NULL)"),
  ]);
  schema.add(db);
}

// ------------------------------------------------------------------------------------------- channels
const webhookUrl = (env: Env): URL | null => {
  try { const u = new URL(String(env.ALERT_WEBHOOK_URL || "")); return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) ? u : null; } catch { return null; }
};
/** Which channels have their secrets set. Booleans only. */
export const alertChannels = (env: Env) => ({ telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), webhook: !!webhookUrl(env) });

/** Error text safe to store and show: every secret value is cut out, whatever the upstream or the runtime put in it. */
function scrub(env: Env, s: string): string {
  let out = String(s);
  for (const secret of [env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, env.ALERT_WEBHOOK_URL]) if (secret && secret.length >= 4) out = out.split(secret).join("[hidden]");
  return out.replace(/https?:\/\/\S+/g, "[url]").slice(0, 200);
}
async function post(env: Env, url: string, payload: unknown, describe: (status: number, bodyText: string) => string | null): Promise<ChannelResult> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(TIMEOUT_MS) });
    let bodyText = ""; try { bodyText = (await res.text()).slice(0, 500); } catch { /* no body */ }
    const err = describe(res.status, bodyText);
    return err ? { ok: false, error: scrub(env, err) } : { ok: true };
  } catch (e) {
    const name = (e as Error)?.name || "";
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timed out after 5 seconds" : scrub(env, `could not connect (${String((e as Error)?.message || e)})`) };
  }
}
const sendTelegram = (env: Env, text: string) => post(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
  { chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 3900), disable_web_page_preview: true }, // no parse_mode: plain text, nothing to escape
  (status, bodyText) => { let j: { ok?: boolean; description?: string } = {}; try { j = JSON.parse(bodyText); } catch { /* not JSON */ }
    return status >= 200 && status < 300 && j.ok !== false ? null : `Telegram answered ${status}${j.description ? `: ${j.description}` : ""}`; });
const sendWebhook = (env: Env, a: AlertInput, at: number) => post(env, webhookUrl(env)!.href,
  { event: a.event, title: a.title, text: a.text, at: new Date(at * 1000).toISOString(), data: a.data ?? null },
  (status) => (status >= 200 && status < 300 ? null : `the webhook answered ${status}`));

/** Send now. force = a test message: skips the event switch and the repeat check. */
export async function sendAlert(env: Env, db: D1Database, a: AlertInput, opt: { force?: boolean } = {}): Promise<SendResult> {
  try {
    const ch = alertChannels(env), title = String(a.title || "").slice(0, 160), body = String(a.text || "").slice(0, 3500), at = nowS();
    if (!ch.telegram && !ch.webhook) return { sent: false, skipped: "no channel configured", channels: {} };
    await ensure(db);
    if (!opt.force) {
      if (!(await deskConfig(db)).alert_events.includes(a.event)) return { sent: false, skipped: "this event is switched off", channels: {} };
      const dup = await db.prepare("SELECT 1 FROM alert_log WHERE event = ? AND title = ? AND at > ? LIMIT 1").bind(a.event, title, at - DEDUPE_S).first();
      if (dup) return { sent: false, skipped: "same alert sent less than 10 minutes ago", channels: {} };
    }
    const message = body.startsWith(title) || !title ? body : `${title}\n${body}`;
    const [telegram, webhook] = await Promise.all([ch.telegram ? sendTelegram(env, message) : null, ch.webhook ? sendWebhook(env, { ...a, title, text: body }, at) : null]);
    const channels: SendResult["channels"] = { ...(telegram ? { telegram } : {}), ...(webhook ? { webhook } : {}) };
    try {
      await db.prepare("INSERT INTO alert_log (at, event, title, text, channels) VALUES (?, ?, ?, ?, ?)").bind(at, a.event, title, body, JSON.stringify(channels)).run();
      await db.prepare("DELETE FROM alert_log WHERE id <= (SELECT MAX(id) FROM alert_log) - ?").bind(KEEP).run();
    } catch { /* the history is a convenience */ }
    return { sent: !!(telegram?.ok || webhook?.ok), channels };
  } catch (e) { return { sent: false, skipped: scrub(env, `alert failed (${String((e as Error)?.message || e)})`), channels: {} }; }
}

// ------------------------------------------------------------------------------------------- outbox
/** Queue an alert for the next cron minute. Safe from any code path: never throws, never blocks trading logic. */
export async function queueAlert(db: D1Database, a: AlertInput): Promise<boolean> {
  try {
    await ensure(db);
    if (a.key) { const first = await db.prepare("INSERT OR IGNORE INTO alert_keys (key, at) VALUES (?, ?)").bind(String(a.key).slice(0, 200), nowS()).run(); if (!first.meta.changes) return false; }
    let data: string | null = null; try { data = a.data === undefined ? null : JSON.stringify(a.data).slice(0, 4000); } catch { data = null; }
    await db.prepare("INSERT INTO alert_outbox (at, event, title, text, data) VALUES (?, ?, ?, ?, ?)").bind(nowS(), a.event, String(a.title).slice(0, 160), String(a.text).slice(0, 3500), data).run();
    return true;
  } catch { return false; }
}
/** Send what is queued (oldest first, 20 per minute). A row is taken out before it is sent, so it cannot go twice. */
export async function flushAlerts(env: Env): Promise<{ sent: number; dropped: number }> {
  const out = { sent: 0, dropped: 0 };
  try {
    const db = env.DB; await ensure(db);
    const { results } = await db.prepare("SELECT id, at, event, title, text, data FROM alert_outbox ORDER BY id LIMIT 20").all<{ id: number; at: number; event: string; title: string; text: string; data: string | null }>();
    if (!results.length) return out;
    const ch = alertChannels(env), on = ch.telegram || ch.webhook, t = nowS();
    for (const row of results) {
      const taken = await db.prepare("DELETE FROM alert_outbox WHERE id = ?").bind(row.id).run();
      if (!taken.meta.changes) continue;
      if (!on || t - row.at > 6 * 3600) { out.dropped++; continue; } // nowhere to send it, or too old to be news
      let data: unknown; try { data = row.data ? JSON.parse(row.data) : undefined; } catch { data = undefined; }
      const r = await sendAlert(env, db, { event: row.event as AlertEvent, title: row.title, text: row.text, data });
      if (r.sent) out.sent++; else out.dropped++;
    }
  } catch (e) { console.error("alerts flush", String((e as Error)?.message || e).slice(0, 120)); }
  return out;
}

// ------------------------------------------------------------------------------------------- messages (plain text)
type FillOrder = { id: string; user: string; symbol: string; side: string; qty: number; stop: number | null; target: number | null; source: string; src?: string | null };
/** "Filled: long 19 AAPL at 201.80, stop 194.90, target 222.50 (Scan routines)" */
export function fillAlert(o: FillOrder, price: number, src?: string | null): AlertInput {
  const label = SOURCE_LABEL[src || o.src || ""] || o.source, head = `Filled: ${o.side} ${o.qty} ${o.symbol} at ${px(price)}`;
  return { event: "fill", title: head, text: `${head}${o.stop != null ? `, stop ${px(o.stop)}` : ""}${o.target != null ? `, target ${px(o.target)}` : ""} (${label})`,
    data: { order_id: o.id, user: o.user, symbol: o.symbol, side: o.side, qty: o.qty, price, stop: o.stop, target: o.target, source: src || o.src || o.source } };
}
type ExitPos = { id: string; user: string; symbol: string; side: string; qty: number; entry: number; source: string; src?: string | null; init_stop?: number | null; qty0?: number | null };
/** R = the trade's whole result (the half sold earlier included) over what the first stop put at risk. */
export function rMultiple(p: { entry: number; init_stop?: number | null; qty0?: number | null; qty: number }, pnl: number): number | null {
  const risk = p.init_stop != null ? Math.abs(p.entry - p.init_stop) * (p.qty0 || p.qty) : 0;
  return risk > 0 ? r2(pnl / risk) : null;
}
/** "Closed: long AAPL at 222.50 (target), P&L +393.30, +3.00R (Scan routines)" */
export function exitAlert(p: ExitPos, price: number, reason: string, pnl: number): AlertInput {
  const r = rMultiple(p, pnl), label = SOURCE_LABEL[p.src || ""] || p.source, head = `Closed: ${p.side} ${p.symbol} at ${px(price)}`;
  return { event: "exit", title: `${head} (${reason})`, text: `${head} (${reason}), P&L ${money(pnl)}${rText(r)} (${label})`,
    data: { position_id: p.id, user: p.user, symbol: p.symbol, side: p.side, qty: p.qty, entry: p.entry, exit: price, reason, pnl, r, source: p.src || p.source } };
}
/** A loss halt or the kill switch. `key` makes a daily / weekly halt go out once, not on every blocked entry. */
export function haltAlert(user: string, reason: string, key?: string): AlertInput {
  const kind = /^daily loss halt/.test(reason) ? "Daily loss halt" : /^weekly loss halt/.test(reason) ? "Weekly loss halt" : "Kill switch on";
  return { event: "halt", title: `${kind} (${user})`, text: `${kind} for ${user}: ${reason.replace(/^(daily|weekly) loss halt: /, "")}. No new automatic entries.`, data: { user, reason }, ...(key ? { key: `halt:${key}:${user}` } : {}) };
}
export function guardAlert(horizon: string, text: string, day: string): AlertInput {
  return { event: "guard", title: `Edge guard paused ${horizon} trades`, text: `Edge guard paused ${horizon} trades: ${text}`, data: { horizon }, key: `guard:${horizon}:${day}` };
}

// ------------------------------------------------------------------------------------------- per-minute checks
type ClosedRow = { user: string; symbol: string; side: string; qty: number; qty0: number | null; entry: number; init_stop: number | null; pnl: number | null; exit_reason: string | null };
/** The end-of-day message: automatic trades only. Pure. */
export function summaryText(day: string, fills: number, closed: ClosedRow[], openNow: number, halts: string[]): string {
  const pnl = closed.reduce((s, c) => s + (c.pnl ?? 0), 0), wins = closed.filter((c) => (c.pnl ?? 0) > 0).length;
  const rs = closed.map((c) => rMultiple(c, c.pnl ?? 0)).filter((x): x is number => x !== null), rSum = rs.reduce((s, x) => s + x, 0);
  const lines = [`End of day ${day}: ${fills} automatic ${fills === 1 ? "entry" : "entries"} filled, ${closed.length} closed${closed.length ? ` (${wins} up, ${closed.length - wins} down or flat)` : ""}, P&L ${money(pnl)}${rs.length ? ` (${rSum >= 0 ? "+" : ""}${rSum.toFixed(2)}R)` : ""}, ${openNow} still open.`];
  for (const c of closed.slice(0, 12)) lines.push(`${c.symbol} ${c.side}: ${money(c.pnl ?? 0)}${rText(rMultiple(c, c.pnl ?? 0))} (${c.exit_reason || "closed"})`);
  if (closed.length > 12) lines.push(`and ${closed.length - 12} more`);
  lines.push(halts.length ? `Halts today: ${halts.join("; ")}` : "No halts today.");
  return lines.join("\n");
}
async function queueSummary(db: D1Database, ny: { date: string; minutes: number }) {
  const one = async <T>(sql: string, ...b: unknown[]) => { try { return await db.prepare(sql).bind(...b).first<T>(); } catch { return null; } }; // a table may not exist yet
  const fills = (await one<{ n: number }>("SELECT COUNT(*) AS n FROM paper_orders WHERE source != 'manual' AND status = 'filled' AND day = ?", ny.date))?.n ?? 0;
  const openNow = (await one<{ n: number }>("SELECT COUNT(*) AS n FROM paper_positions WHERE source != 'manual' AND status = 'open'"))?.n ?? 0;
  let closed: ClosedRow[] = [], halts: string[] = [];
  try { closed = (await db.prepare("SELECT user, symbol, side, qty, qty0, entry, init_stop, pnl, exit_reason FROM paper_positions WHERE source != 'manual' AND status = 'closed' AND day_closed = ? ORDER BY closed_at").bind(ny.date).all<ClosedRow>()).results; } catch { /* no paper tables yet */ }
  try {
    const rows = (await db.prepare("SELECT user, action, reason FROM risk_log WHERE at >= ? AND (action = 'kill' OR reason LIKE 'daily loss halt%' OR reason LIKE 'weekly loss halt%') ORDER BY id").bind(nowS() - ny.minutes * 60).all<{ user: string; action: string; reason: string }>()).results;
    halts = [...new Set(rows.map((x) => `${x.action === "kill" ? "kill switch" : x.reason.split(":")[0]} (${x.user})`))].slice(0, 8);
  } catch { /* no risk log yet */ }
  const text = summaryText(ny.date, fills, closed, openNow, halts);
  await queueAlert(db, { event: "summary", title: `End of day ${ny.date}`, text, key: `summary:${ny.date}`, data: { day: ny.date, fills, closed: closed.length, pnl: r2(closed.reduce((s, c) => s + (c.pnl ?? 0), 0)), open: openNow, halts } });
}
const parseTs = (s: string) => Date.parse(s.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"));
/** Queue what no single code path owns. Each check stands alone; none can throw. */
export async function alertChecks(env: Env, now: Date = new Date()) {
  const db = env.DB, ny = nyNow(now);
  let events: string[] = [], sourcesOff: string[] = [];
  try { const cfg = await deskConfig(db); events = cfg.alert_events; sourcesOff = cfg.sources_off; } catch { return; }
  // A source switched off since the last look (the first look only remembers).
  try {
    const seen = await getSetting<string[] | null>(db, "alerts_sources_off", null), cur = [...sourcesOff].sort();
    if (!seen || seen.join() !== cur.join()) {
      await setSetting(db, "alerts_sources_off", cur);
      if (seen) for (const s of cur.filter((x) => !seen.includes(x))) await queueAlert(db, { event: "guard", title: `Source switched off: ${SOURCE_LABEL[s] || s}`, text: `Source switched off: ${SOURCE_LABEL[s] || s}. It places no new automatic orders until it is switched back on.`, data: { source: s } });
    }
  } catch { /* next minute */ }
  // Routine health every 5 minutes: the latest run of an enabled routine failed or was skipped, or a spend cap was hit. Once per incident.
  if (events.includes("routine") && ny.minutes % 5 === 0) {
    try {
      const { results } = await db.prepare("SELECT id, day, slot, label, status, cost, error, created_at, finished_at FROM briefs WHERE created_at > datetime('now', '-3 days') ORDER BY created_at DESC LIMIT 300").all<BriefRow>();
      const h = routineHealth(results, SLOTS.map(({ id, label, et }) => ({ id, label, et })), await getAutopilot(db));
      for (const a of h.alerts) {
        const r = h.routines.find((x) => x.id === a.slot), at = r?.last_run ? parseTs(r.last_run.at) : NaN;
        if (!Number.isFinite(at) || Date.now() - at > 86400_000) continue; // an old incident is not news
        const what = a.kind === "limit" ? "spend or usage limit hit" : a.kind === "failed" ? "run failed" : "run skipped";
        await queueAlert(db, { event: "routine", title: `Routine: ${what} (${r?.label || a.slot})`, text: `Routine ${what}. ${a.text}`, key: `routine:${a.key}`, data: { slot: a.slot, kind: a.kind } });
      }
    } catch { /* briefs table not there yet */ }
  }
  // One summary per trading day, from 10 minutes after the regular close (the end-of-day flatten is done by then).
  if (events.includes("summary") && isTradingDay(ny)) {
    try { const close = sessionTimes(ny.date).close; if (ny.minutes >= close + 10 && ny.minutes < close + 240 && !(await db.prepare("SELECT 1 FROM alert_keys WHERE key = ?").bind(`summary:${ny.date}`).first())) await queueSummary(db, ny); } catch { /* next minute */ }
  }
}

// ------------------------------------------------------------------------------------------- API
/** GET /api/alerts. Channels are booleans; the recent list (admin) holds event, title, text, time and per-channel ok / error. */
export async function alertsView(env: Env, admin: boolean) {
  const cfg = await deskConfig(env.DB);
  let recent: { at: number; event: string; title: string; text: string; channels: SendResult["channels"] }[] = [];
  if (admin) try {
    await ensure(env.DB);
    const { results } = await env.DB.prepare("SELECT at, event, title, text, channels FROM alert_log ORDER BY id DESC LIMIT ?").bind(KEEP).all<{ at: number; event: string; title: string; text: string; channels: string }>();
    recent = results.map((x) => { let channels = {}; try { channels = JSON.parse(x.channels); } catch { /* shown without */ } return { at: x.at, event: x.event, title: x.title, text: x.text, channels }; });
  } catch { /* empty list */ }
  return { channels: alertChannels(env), events: cfg.alert_events, all_events: ALERT_EVENTS.map((id) => ({ id, label: ALERT_EVENT_LABEL[id] })), recent };
}
/** POST /api/alerts/test (admin). */
export async function testAlert(env: Env, who: string) {
  const ch = alertChannels(env);
  if (!ch.telegram && !ch.webhook) return { ok: false, channels: {}, detail: "No channel is configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, or ALERT_WEBHOOK_URL, with `wrangler secret put`." };
  const r = await sendAlert(env, env.DB, { event: "test", title: "Trading Desk test alert", text: `Trading Desk test alert: alerts from the paper desk reach this channel (sent by ${who}).`, data: { test: true } }, { force: true });
  return { ok: r.sent, channels: r.channels, detail: r.skipped ?? null };
}
