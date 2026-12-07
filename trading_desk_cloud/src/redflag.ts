// Red-flag check: one short agent session per scan that looks, for every swing pick, for dated facts that make a
// multi-day long a bad idea whatever the chart says: earnings a few sessions away, a share offering, a guidance cut,
// a regulatory or legal blow, a halt or delisting notice, a going-concern warning.
// It can only veto. It never approves a trade, rates a stock or sizes a position, and a flag without a date and a
// source does not count. The debate (Deep Analysis) costs about fifteen model calls per symbol; this is one session
// for the whole scan.
import type { Env } from "./env";
import { client, configContext, createSession } from "./agent";
import { capBlocks, recordSpend } from "./cost";
import { getSettings } from "./db";
import { nyNow } from "./briefs";
import { deskConfig } from "./deskcfg";
import { isCrypto } from "./market";

export const FLAG_KINDS = ["earnings", "offering", "guidance", "legal", "halt", "going_concern", "other"] as const;
export type Flag = { kind: string; text: string; date: string | null; source: string | null };
export type FlagVerdict = { veto: boolean; flags: Flag[]; earnings_date: string | null; text: string };
/** Earnings this many calendar days ahead or closer veto a new swing long (about five sessions): a report can gap
 *  the price through the stop. Later earnings are shown as a note. */
export const EARNINGS_VETO_DAYS = 7;

let ready = false;
export async function ensureRedflag(db: D1Database) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS redflag_runs (id TEXT PRIMARY KEY, brief_id TEXT NOT NULL UNIQUE, day TEXT NOT NULL, status TEXT NOT NULL, session_id TEXT,
    symbols TEXT, data TEXT, cost TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')), finished_at TEXT)`).run();
  try { await db.prepare("ALTER TABLE briefs ADD COLUMN flag_done INTEGER").run(); } catch { /* exists, or no briefs table yet */ }
  ready = true;
}

export function redflagPrompt(symbols: string[], date: string, rawConfig: string) {
  return `${configContext(rawConfig)}[Red-flag check] Today is ${date} (New York). I may buy these stocks and hold them for 5 to 20 sessions: ${symbols.join(", ")}.
For EACH symbol, use web search to look for facts that make a new multi-day long a bad idea. Check only these:
- earnings: the date of the next earnings report (confirmed or expected).
- offering: a share or convertible offering, or a large shelf take-down, announced in the last 5 trading days.
- guidance: a guidance cut or profit warning in the last 5 trading days.
- legal: a regulatory action, fraud allegation, major lawsuit or failed drug / product ruling in the last 5 trading days.
- halt: a trading halt, a delisting notice or a listing-compliance warning that is still open.
- going_concern: a going-concern warning in the latest filing.
Rules: report only what you found with a date and a source (the publisher or the URL). Do not give an opinion on the stock, the chart or the valuation. Ordinary bad news, analyst downgrades and price drops are NOT flags. If you find nothing for a symbol, say so with an empty list. Never guess an earnings date: write null when you cannot confirm one.
Do not run any other skill and do not place orders. Spend at most two or three searches per symbol.
End your answer with ONE fenced \`\`\`json block (nothing after it):
{"checks": [{"symbol": "NVDA", "earnings_date": "2026-11-19", "flags": [{"kind": "offering", "text": "one sentence with the fact", "date": "2026-11-12", "source": "sec.gov 424B5"}]}]}`;
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** One symbol's verdict from what the agent reported. Pure: the veto rule lives here, not in the model's wording. */
export function flagVerdict(check: { earnings_date?: unknown; flags?: unknown } | null | undefined, today: string): FlagVerdict {
  const flags: Flag[] = [];
  for (const f of Array.isArray(check?.flags) ? (check!.flags as Record<string, unknown>[]) : []) {
    const kind = String(f?.kind || "").toLowerCase(), text = String(f?.text || "").trim().slice(0, 300), source = String(f?.source || "").trim().slice(0, 200) || null, date = isDate(f?.date) ? f.date : null;
    if (kind === "earnings" || !(FLAG_KINDS as readonly string[]).includes(kind) || !text) continue; // earnings come from earnings_date
    if (!source || !date) continue; // a flag needs a date and a source to count
    const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000;
    if (age < -1 || age > 10) continue; // only recent facts; an old story is already in the price
    flags.push({ kind, text, date, source });
  }
  const ed = isDate(check?.earnings_date) ? check!.earnings_date : null, ahead = ed ? (Date.parse(`${ed}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000 : null;
  const soon = ahead !== null && ahead >= 0 && ahead <= EARNINGS_VETO_DAYS;
  if (soon) flags.unshift({ kind: "earnings", text: `reports earnings on ${ed}, ${Math.round(ahead!)} day${Math.round(ahead!) === 1 ? "" : "s"} away`, date: ed, source: "earnings calendar" });
  const veto = flags.length > 0;
  return { veto, flags, earnings_date: ed, text: veto ? flags.map((f) => `${f.kind.replace("_", " ")}: ${f.text}`).join("; ") : ed && ahead! > EARNINGS_VETO_DAYS ? `no red flag; earnings on ${ed}` : "no red flag found" };
}
/** The last fenced json block of the answer -> a verdict per requested symbol (a symbol the agent skipped has none). */
export function parseRedflags(text: string, symbols: string[], today: string): Record<string, FlagVerdict> | null {
  const last = [...String(text || "").matchAll(/```json\s*([\s\S]*?)```/g)].at(-1); if (!last) return null;
  let o: { checks?: unknown }; try { o = JSON.parse(last[1]); } catch { return null; }
  if (!o || !Array.isArray(o.checks)) return null;
  const out: Record<string, FlagVerdict> = {};
  for (const c of o.checks as Record<string, unknown>[]) { const sym = String(c?.symbol || "").toUpperCase(); if (symbols.includes(sym)) out[sym] = flagVerdict(c, today); }
  return out;
}

/** After a finished scan: one check for all its swing picks (stocks only). */
export async function redflagAfterBriefs(env: Env) {
  await ensureRedflag(env.DB);
  const cfg = await deskConfig(env.DB), ny = nyNow();
  let briefs: { id: string; slot: string; data: string | null }[] = [];
  try { briefs = (await env.DB.prepare("SELECT id, slot, data FROM briefs WHERE status = 'done' AND day = ? AND flag_done IS NULL").bind(ny.date).all<{ id: string; slot: string; data: string | null }>()).results; } catch { return; }
  for (const b of briefs) {
    await env.DB.prepare("UPDATE briefs SET flag_done = 1 WHERE id = ?").bind(b.id).run();
    if (!cfg.swing_redflag) continue;
    let picks: { symbol?: string; horizon?: string; bias?: string }[] = []; try { picks = JSON.parse(b.data || "{}")?.picks ?? []; } catch { continue; }
    const syms = [...new Set(picks.filter((p) => (p.horizon === "swing" || b.slot === "winners") && !/short/i.test(p.bias || "")).map((p) => String(p.symbol || "").toUpperCase()).filter((s) => /^[A-Z0-9.\-]{1,15}$/.test(s) && !isCrypto(s)))].slice(0, 12);
    if (!syms.length) continue;
    const s = await getSettings(env.DB), id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const capped = await capBlocks(env.DB, s.daily_cap_usd, ny.date);
    if (capped) { await env.DB.prepare("INSERT OR IGNORE INTO redflag_runs (id, brief_id, day, status, symbols, error, finished_at) VALUES (?, ?, ?, 'error', ?, ?, datetime('now'))").bind(id, b.id, ny.date, JSON.stringify(syms), capped).run(); continue; }
    await env.DB.prepare("INSERT OR IGNORE INTO redflag_runs (id, brief_id, day, status, symbols) VALUES (?, ?, ?, 'starting', ?)").bind(id, b.id, ny.date, JSON.stringify(syms)).run();
    try {
      const sid = await createSession(env, Math.max(1, s.session_budget_usd));
      await client(env).beta.sessions.events.send(sid, { events: [{ type: "user.message", content: [{ type: "text", text: redflagPrompt(syms, ny.date, s.trader_config) }] }] });
      await env.DB.prepare("UPDATE redflag_runs SET session_id = ?, status = 'running' WHERE brief_id = ?").bind(sid, b.id).run();
    } catch (e) {
      await env.DB.prepare("UPDATE redflag_runs SET status = 'error', error = ?, finished_at = datetime('now') WHERE brief_id = ?").bind(String((e as Error).message || e).slice(0, 500), b.id).run();
    }
  }
}

type Row = { id: string; brief_id: string; day: string; status: string; session_id: string | null; symbols: string | null; data: string | null; cost: string | null; error: string | null; created_at: string; finished_at: string | null };
/** Collect finished checks (cron, and when the Deep Analysis page loads). */
export async function finalizeRedflag(env: Env) {
  await ensureRedflag(env.DB);
  const { results } = await env.DB.prepare("SELECT * FROM redflag_runs WHERE status IN ('starting', 'running')").all<Row>();
  const anthropic = client(env);
  for (const r of results) {
    const ageMin = (Date.now() - Date.parse(r.created_at.replace(" ", "T") + "Z")) / 60000;
    const end = async (status: "done" | "error", data: unknown, cost: string | null, error: string | null) => {
      if (r.session_id) await recordSpend(env.DB, { session_id: r.session_id, kind: "brief", slot: "redflag", day: r.day, cost, engine: null, user: null });
      await env.DB.prepare("UPDATE redflag_runs SET status = ?, data = ?, cost = ?, error = ?, finished_at = datetime('now') WHERE id = ?").bind(status, data ? JSON.stringify(data) : null, cost, error, r.id).run();
    };
    if (!r.session_id) { if (ageMin > 5) await end("error", null, null, "The check never started."); continue; }
    try {
      const s = await anthropic.beta.sessions.retrieve(r.session_id), texts: string[] = [], asks = new Set<string>(), answered = new Set<string>();
      let sawPrompt = false, idle: string | null = null;
      for await (const ev of anthropic.beta.sessions.events.list(r.session_id, { order: "asc" })) {
        if (ev.type === "user.message") { sawPrompt = true; idle = null; }
        if (ev.type === "agent.message") for (const c of ev.content) { if (c.type === "text") texts.push(c.text); }
        if ((ev.type === "agent.tool_use" || ev.type === "agent.mcp_tool_use") && ev.evaluated_permission === "ask") asks.add(ev.id);
        if (ev.type === "user.tool_confirmation") answered.add(ev.tool_use_id);
        if (ev.type === "session.status_idle" && sawPrompt) idle = ev.stop_reason.type;
      }
      const cost = s.usage?.list_cost ? `${s.usage.list_cost.amount} ${s.usage.list_cost.currency}` : null;
      if (idle === "requires_action") { // anything that needs approval is refused: this check only reads the web
        const pending = [...asks].filter((x) => !answered.has(x));
        if (pending.length) await anthropic.beta.sessions.events.send(r.session_id, { events: pending.map((tool_use_id) => ({ type: "user.tool_confirmation" as const, tool_use_id, result: "deny" as const })) });
        continue;
      }
      if (idle || s.status === "terminated") {
        const syms = (() => { try { return JSON.parse(r.symbols || "[]") as string[]; } catch { return []; } })(), data = parseRedflags(texts.join("\n\n"), syms, r.day);
        await end(data ? "done" : "error", data, cost, data ? null : "The check finished without a readable answer.");
      } else if (ageMin > 25) await end("error", null, cost, "Timed out after 25 minutes.");
    } catch (e) {
      if ((e as { status?: number }).status === 404) await env.DB.prepare("UPDATE redflag_runs SET status = 'error', error = 'Session not found', finished_at = datetime('now') WHERE id = ?").bind(r.id).run();
    }
  }
}

export type RedflagState = { state: "none" | "running" | "done" | "error"; by: Record<string, FlagVerdict>; error: string | null };
/** What the check said for one scan (read by the order engine; needs no agent). */
export async function redflagFor(db: D1Database, briefId: string): Promise<RedflagState> {
  try {
    await ensureRedflag(db);
    const r = await db.prepare("SELECT status, data, error FROM redflag_runs WHERE brief_id = ?").bind(briefId).first<{ status: string; data: string | null; error: string | null }>();
    if (!r) return { state: "none", by: {}, error: null };
    if (r.status === "starting" || r.status === "running") return { state: "running", by: {}, error: null };
    if (r.status !== "done") return { state: "error", by: {}, error: r.error };
    return { state: "done", by: JSON.parse(r.data || "{}") as Record<string, FlagVerdict>, error: null };
  } catch { return { state: "none", by: {}, error: null }; }
}
export async function listRedflags(db: D1Database, limit = 10) {
  try { await ensureRedflag(db);
    const { results } = await db.prepare("SELECT id, brief_id, day, status, symbols, data, cost, error, created_at, finished_at FROM redflag_runs ORDER BY created_at DESC LIMIT ?").bind(limit).all<Row>();
    return results.map((r) => ({ id: r.id, day: r.day, status: r.status, cost: r.cost, error: r.error, symbols: (() => { try { return JSON.parse(r.symbols || "[]"); } catch { return []; } })(), checks: (() => { try { return JSON.parse(r.data || "{}"); } catch { return {}; } })() }));
  } catch { return []; }
}
