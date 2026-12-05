// Nightly strategy selection: strategy tester -> promotion / approval -> paper auto-trader.
// Each trading day shortly after the New York close every APPROVED promotion (promote.ts) is tested again on fresh bars:
//   1. the validation it needed to be approved: 30+ out-of-sample trades and a positive out-of-sample result;
//   2. a recent-performance check: its last 20 trades together did not lose money.
// The outcome is stored per promotion and day. Only when the desk setting "run approved strategies automatically" is
// ON (default OFF, admin only) does anything else happen: a promotion that passed gets its PAPER auto-trader armed for
// the user who promoted it (tvauto.ts, with the default amount), and one that failed gets it paused with the reason in
// the auto-trader's note. Nothing that is not an approved promotion is ever armed, nothing here places an order, and
// the auto-trader still goes through the same risk gate as before (kill switch, drawdown guard, market regime).
// This file also holds the API routes for the walk-forward test, the portfolio test and the nightly check.
import type { Env } from "./env";
import type { Identity } from "./auth";
import { isTradingDay, nyNow, sessionTimes } from "./briefs";
import { getSetting, getSettings, setSetting } from "./db";
import { SYMBOL_RE, candles } from "./market";
import { customDef } from "./pineconv";
import { PF_MAX_SYMBOLS, portfolioTest } from "./portfolio";
import { listPromoted, validatePromotion, type Promotion } from "./promote";
import { STRATEGIES, runStrategy, type Bar } from "./strategies";
import { TV_DAYS, TV_INTERVALS, finished, getTvAuto, noteTvAuto, setTvAuto, tvDef, type TvAuto } from "./tvauto";
import { walkForward } from "./walkforward";

export const NIGHTLY_RECENT_TRADES = 20;
export const NIGHTLY_MAX_PER_RUN = 20;
const AUTO_KEY = "strategy_auto_run", AMOUNT_KEY = "strategy_auto_amount_usd", LAST_DAY_KEY = "strategy_nightly_last_day", LAST_KEY = "strategy_nightly_last";
const DEFAULT_AMOUNT = 1000, MARK = "Nightly check:";
const r2 = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------------------------------------- the decision (pure)
export type NightlyDecision = { passed: boolean; reasons: string[]; recent_trades: number; recent_net_pct: number | null };
/** `recent`: the results (in percent) of the latest closed trades, oldest first; only the last 20 are used. */
export function nightlyDecision(x: { out_sample: { trades?: number | null; net_pct?: number | null } | null | undefined; recent: number[] }): NightlyDecision {
  const v = validatePromotion(x.out_sample), last = (x.recent || []).filter((p) => Number.isFinite(p)).slice(-NIGHTLY_RECENT_TRADES);
  const net = last.length ? r2((last.reduce((f, p) => f * Math.max(0, 1 + p / 100), 1) - 1) * 100) : null, recentBad = net != null && net < 0;
  const reasons: string[] = [];
  if (!v.validated) reasons.push(v.why.replace(/^Not validated: /, "").replace(/\.$/, ""));
  if (recentBad) reasons.push(`the last ${last.length} trades together lost money (${net}%)`);
  if (!reasons.length) reasons.push(v.why.replace(/^Validated: /, "").replace(/\.$/, ""), net == null ? "no recent trades to check" : `the last ${last.length} trades together did not lose money (${net > 0 ? "+" : ""}${net}%)`);
  return { passed: v.validated && !recentBad, reasons, recent_trades: last.length, recent_net_pct: net };
}

// ---------------------------------------------------------------------------------------------- storage
export type NightlyRow = { promotion_id: string; day: string; ran_at: number; passed: boolean | null; reasons: string[]; numbers: Record<string, number | null>; action: string };
let ready = false;
async function ensure(db: D1Database) {
  if (ready) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS strategy_nightly (promotion_id TEXT NOT NULL, day TEXT NOT NULL, ran_at INTEGER NOT NULL, passed INTEGER, reasons TEXT NOT NULL DEFAULT '[]', numbers TEXT NOT NULL DEFAULT '{}', action TEXT, PRIMARY KEY (promotion_id, day))").run();
  // Which auto-traders the nightly check armed itself (so it only ever pauses or replaces its own, never a user's).
  await db.prepare("CREATE TABLE IF NOT EXISTS strategy_nightly_armed (user TEXT NOT NULL, symbol TEXT NOT NULL, promotion_id TEXT NOT NULL, strategy TEXT NOT NULL, armed_at INTEGER NOT NULL, PRIMARY KEY (user, symbol))").run();
  ready = true;
}
const parse = <T>(s: string | null | undefined, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
type Stored = { promotion_id: string; day: string; ran_at: number; passed: number | null; reasons: string; numbers: string; action: string | null };
const viewRow = (r: Stored): NightlyRow => ({ promotion_id: r.promotion_id, day: r.day, ran_at: r.ran_at, passed: r.passed == null ? null : !!r.passed, reasons: parse(r.reasons, []), numbers: parse(r.numbers, {}), action: r.action || "" });
type Armed = { user: string; symbol: string; promotion_id: string; strategy: string; armed_at: number };

export async function nightlySettings(db: D1Database) {
  const amount = Number(await getSetting<number>(db, AMOUNT_KEY, DEFAULT_AMOUNT));
  return { auto_run: (await getSetting<boolean>(db, AUTO_KEY, false)) === true, amount_usd: amount >= 50 && amount <= 1_000_000 ? amount : DEFAULT_AMOUNT };
}
/** Admin only (the route checks). Switching OFF pauses the auto-traders the nightly check armed itself; a user's own stay as they are. */
export async function setNightlySettings(db: D1Database, b: { auto_run?: unknown; amount_usd?: unknown }): Promise<string | null> {
  await ensure(db);
  if (b.amount_usd !== undefined) { const a = Number(b.amount_usd); if (!(a >= 50 && a <= 1_000_000)) return "Amount per trade: $50 to $1,000,000."; await setSetting(db, AMOUNT_KEY, a); }
  if (b.auto_run !== undefined) {
    const on = b.auto_run === true, was = (await getSetting<boolean>(db, AUTO_KEY, false)) === true;
    await setSetting(db, AUTO_KEY, on);
    if (was && !on) {
      const { results } = await db.prepare("SELECT * FROM strategy_nightly_armed").all<Armed>();
      for (const a of results) { const row = await getTvAuto(db, a.user, a.symbol); if (row && row.enabled && row.strategy === a.strategy) await noteTvAuto(db, a.user, a.symbol, `${MARK} paused, because automatic running of approved strategies was switched off. An open paper position stays open: close it under Paper Trading if you want out.`, true); }
    }
  }
  return null;
}

export async function nightlyView(db: D1Database) {
  await ensure(db);
  const { results } = await db.prepare("SELECT * FROM strategy_nightly ORDER BY ran_at DESC LIMIT 400").all<Stored>();
  const latest: Record<string, NightlyRow> = {}; for (const r of results) if (!latest[r.promotion_id]) latest[r.promotion_id] = viewRow(r);
  return { ...(await nightlySettings(db)), last: await getSetting<{ day: string; at: number; checked: number; passed: number; failed: number; unchecked: number; left_for_next: number } | null>(db, LAST_KEY, null), results: latest,
    recent_trades: NIGHTLY_RECENT_TRADES, explain: "Paper money only. Each trading day after the New York close every approved strategy is tested again. When the switch is on, the ones that pass keep (or get) a paper auto-trader and the ones that fail are paused; when it is off the result is only shown. Every automatic entry still goes through the risk gate." };
}

// ---------------------------------------------------------------------------------------------- the nightly run
const sameRule = (row: TvAuto, p: Promotion) => { if (row.strategy !== p.strategy_id || row.interval !== p.interval || row.direction !== p.direction) return false; const have = parse<Record<string, number>>(row.params, {}); return Object.entries(p.params || {}).every(([k, v]) => Number(have[k]) === Number(v)); };
const freshBars = async (symbol: string, interval: string) => finished((await candles(symbol, interval, TV_DAYS[interval])) as Bar[], interval);

/** Re-test every approved promotion and, only when the desk setting is ON, arm the ones that pass and pause the ones that fail. */
export async function nightlySelect(db: D1Database, o: { day?: string; bars?: (symbol: string, interval: string) => Promise<Bar[]> } = {}) {
  await ensure(db);
  const day = o.day ?? nyNow().date, now = Math.floor(Date.now() / 1000), getBars = o.bars ?? freshBars, cfg = await nightlySettings(db);
  const all = (await listPromoted(db)).rows, approved = all.filter((p) => p.status === "approved");
  // The least recently checked go first, so a long list is worked through over several nights.
  const { results: seen } = await db.prepare("SELECT promotion_id, MAX(ran_at) AS at FROM strategy_nightly GROUP BY promotion_id").all<{ promotion_id: string; at: number }>();
  const lastAt = new Map(seen.map((s) => [s.promotion_id, s.at]));
  const batch = approved.slice().sort((a, b) => (lastAt.get(a.id) ?? 0) - (lastAt.get(b.id) ?? 0)).slice(0, NIGHTLY_MAX_PER_RUN);
  // ---- 1. test
  const recs: { p: Promotion; row: NightlyRow }[] = [];
  for (const p of batch) {
    const row: NightlyRow = { promotion_id: p.id, day, ran_at: now, passed: null, reasons: [], numbers: {}, action: "" };
    try {
      const def = await tvDef(db, p.user, p.strategy_id);
      if (!def) { row.passed = false; row.reasons = ["the strategy is no longer available or no longer verified"]; }
      else {
        const r = runStrategy(def, await getBars(p.symbol, p.interval), { params: p.params, direction: p.direction as "both" | "long" | "short", commission_pct: p.commission_pct });
        const d = nightlyDecision({ out_sample: r.out_sample, recent: r.list.map((t) => t.pct) });
        row.passed = d.passed; row.reasons = d.reasons;
        row.numbers = { bars: r.bars, trades: r.trades, net_pct: r.net_pct, in_net_pct: r.in_sample.net_pct, out_net_pct: r.out_sample.net_pct, out_trades: r.out_sample.trades, recent_trades: d.recent_trades, recent_net_pct: d.recent_net_pct, buy_hold_pct: r.buy_hold_pct };
      }
    } catch (e) { row.passed = null; row.reasons = [`could not be re-tested: ${String((e as Error).message || e).slice(0, 160)}`]; }
    recs.push({ p, row });
  }
  // ---- 2. act (only with the switch on, and only ever on approved promotions)
  if (!cfg.auto_run) for (const x of recs) x.row.action = x.row.passed == null ? "Nothing changed (the test could not run)." : "Recorded only: automatic running is switched off.";
  else {
    // One auto-trader per user and symbol: among the promotions that passed, the best out-of-sample result gets it.
    const best = new Map<string, string>();
    for (const x of recs.filter((y) => y.row.passed === true).sort((a, b) => (b.row.numbers.out_net_pct ?? 0) - (a.row.numbers.out_net_pct ?? 0))) { const k = `${x.p.user}|${x.p.symbol}`; if (!best.has(k)) best.set(k, x.p.id); }
    for (const { p, row } of recs) {
      try {
        const cur = await getTvAuto(db, p.user, p.symbol), mine = await db.prepare("SELECT * FROM strategy_nightly_armed WHERE user = ? AND symbol = ?").bind(p.user, p.symbol).first<Armed>();
        const same = !!cur && sameRule(cur, p);
        if (row.passed == null) { row.action = "Nothing changed (the test could not run)."; continue; }
        if (!row.passed) {
          if (same && cur!.enabled) { await noteTvAuto(db, p.user, p.symbol, `${MARK} paused on ${day}: ${row.reasons.join("; ")}. An open paper position stays open: close it under Paper Trading if you want out.`, true); row.action = `Paper auto-trader for ${p.user} paused.`; }
          else row.action = same ? "Paper auto-trader already paused." : "No paper auto-trader to pause.";
          continue;
        }
        if (best.get(`${p.user}|${p.symbol}`) !== p.id) { row.action = `Not armed: another approved strategy on ${p.symbol} did better tonight, and a symbol runs one strategy at a time.`; continue; }
        if (same && cur!.enabled) { row.action = "Paper auto-trader already running."; continue; }
        if (same && !String(cur!.last_note || "").startsWith(MARK)) { row.action = `Not armed: ${p.user} paused this auto-trader by hand.`; continue; }
        if (cur && !same && !(mine && cur.strategy === mine.strategy)) { row.action = `Not armed: ${p.user} already runs a different auto-trader on ${p.symbol}; it was left alone.`; continue; }
        const err = await setTvAuto(db, p.user, { symbol: p.symbol, strategy: p.strategy_id, interval: p.interval, params: p.params, direction: p.direction, amount_usd: same ? cur!.amount_usd : cfg.amount_usd, enabled: true });
        if (err) { row.action = `Not armed: ${err}`; continue; }
        const armed = await getTvAuto(db, p.user, p.symbol);
        await noteTvAuto(db, p.user, p.symbol, `${MARK} armed on ${day} (approved rule, passed). ${String(armed?.last_note || "").replace(/^Armed\. /, "")}`);
        await db.prepare("INSERT INTO strategy_nightly_armed (user, symbol, promotion_id, strategy, armed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user, symbol) DO UPDATE SET promotion_id = excluded.promotion_id, strategy = excluded.strategy, armed_at = excluded.armed_at").bind(p.user, p.symbol, p.id, p.strategy_id, now).run();
        row.action = `Paper auto-trader armed for ${p.user} ($${Math.round(armed?.amount_usd ?? cfg.amount_usd)} per trade). It waits for the strategy's next change.`;
      } catch (e) { row.action = `Nothing changed: ${String((e as Error).message || e).slice(0, 160)}`; }
    }
    // An auto-trader the nightly check armed whose promotion is no longer approved (rejected or removed) is paused.
    const ok = new Set(approved.map((p) => p.id)), { results: armedRows } = await db.prepare("SELECT * FROM strategy_nightly_armed").all<Armed>();
    for (const a of armedRows) {
      if (ok.has(a.promotion_id)) continue;
      const cur = await getTvAuto(db, a.user, a.symbol);
      if (cur && cur.enabled && cur.strategy === a.strategy) await noteTvAuto(db, a.user, a.symbol, `${MARK} paused on ${day}: the rule behind this auto-trader is no longer approved. An open paper position stays open: close it under Paper Trading if you want out.`, true);
      await db.prepare("DELETE FROM strategy_nightly_armed WHERE user = ? AND symbol = ?").bind(a.user, a.symbol).run();
    }
  }
  // ---- 3. record
  for (const { row } of recs) await db.prepare("INSERT INTO strategy_nightly (promotion_id, day, ran_at, passed, reasons, numbers, action) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(promotion_id, day) DO UPDATE SET ran_at = excluded.ran_at, passed = excluded.passed, reasons = excluded.reasons, numbers = excluded.numbers, action = excluded.action")
    .bind(row.promotion_id, row.day, row.ran_at, row.passed == null ? null : row.passed ? 1 : 0, JSON.stringify(row.reasons), JSON.stringify(row.numbers), row.action).run();
  await db.prepare("DELETE FROM strategy_nightly WHERE ran_at < ?").bind(now - 120 * 86400).run();
  const sum = { day, at: now, checked: recs.length, passed: recs.filter((x) => x.row.passed === true).length, failed: recs.filter((x) => x.row.passed === false).length, unchecked: recs.filter((x) => x.row.passed == null).length, left_for_next: approved.length - batch.length };
  await setSetting(db, LAST_KEY, sum);
  return { ...sum, auto_run: cfg.auto_run, rows: recs.map((x) => x.row) };
}

/** Called every minute by the schedule: runs the nightly check once per trading day, from 20 minutes after the regular close (New York). */
export async function nightlyTick(db: D1Database, now = new Date()): Promise<boolean> {
  const ny = nyNow(now); if (!isTradingDay(ny)) return false;
  const close = sessionTimes(ny.date).close; if (ny.minutes < close + 20 || ny.minutes >= close + 240) return false;
  if ((await getSetting<string>(db, LAST_DAY_KEY, "")) === ny.date) return false;
  await setSetting(db, LAST_DAY_KEY, ny.date); // marked first: a failing run is not repeated every minute (the admin can run it by hand)
  await nightlySelect(db, { day: ny.date });
  return true;
}

// ---------------------------------------------------------------------------------------------- API routes
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const bad = (detail: string, status = 400) => json({ detail }, status);
const msg = (e: unknown) => String((e as Error).message || e).slice(0, 240);

/** /api/strategies/walkforward, /api/strategies/portfolio and /api/strategies/nightly*. Returns null for any other path. */
export async function researchRoutes(env: Env, who: Identity, req: Request, url: URL, path: string, m: string): Promise<Response | null> {
  if (!path.startsWith("/strategies/")) return null;
  const q = url.searchParams, d = q.get("direction") ?? q.get("dir"), dir = d === "long" || d === "short" ? d : "both", fee = Math.min(1, Math.max(0, Number(q.get("fee") ?? 0.02) || 0)), iv = q.get("interval") || "1d";
  const defFor = async (sid: string) => (sid.startsWith("c:") ? await customDef(env.DB, who.user, sid) : STRATEGIES.find((s) => s.id === sid) ?? null);
  const obj = (k: string): Record<string, unknown> | undefined => { try { const v = JSON.parse(q.get(k) || "null"); return v && typeof v === "object" && !Array.isArray(v) ? v : undefined; } catch { return undefined; } };

  if (path === "/strategies/walkforward" && m === "GET") {
    const symbol = (q.get("symbol") || "SPY").trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) return bad("Bad symbol");
    if (!(TV_INTERVALS as readonly string[]).includes(iv)) return bad("Bar size must be 5m, 15m, 1h or 1D.");
    const def = await defFor(q.get("id") || "supertrend"); if (!def) return bad("Unknown strategy.");
    try { return json({ ...walkForward(def, await freshBars(symbol, iv), { direction: dir, commission_pct: fee, folds: Number(q.get("folds")) || 5, grid: obj("grid") as Record<string, number[]> | undefined }), symbol, interval: iv }); }
    catch (e) { return bad(msg(e)); }
  }

  if (path === "/strategies/portfolio" && m === "GET") {
    if (!(TV_INTERVALS as readonly string[]).includes(iv)) return bad("Bar size must be 5m, 15m, 1h or 1D.");
    const def = await defFor(q.get("id") || "supertrend"); if (!def) return bad("Unknown strategy.");
    const MAX = 8; let symbols: string[], from = "your list";
    if (q.get("symbols")) {
      symbols = [...new Set(q.get("symbols")!.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
      const wrong = symbols.find((s) => !SYMBOL_RE.test(s)); if (wrong) return bad(`Bad symbol: ${wrong.slice(0, 20)}`);
      if (symbols.length > MAX) return bad(`A portfolio test takes at most ${MAX} symbols here (you gave ${symbols.length}): each one is a price download and a full test.`);
    } else {
      const shared = (await getSettings(env.DB)).watchlist, wl = who.role === "admin" ? shared : await getSetting<string[]>(env.DB, `watchlist:${who.user}`, shared);
      symbols = [...new Set((Array.isArray(wl) ? wl : shared).map((s) => String(s).toUpperCase()).filter((s) => SYMBOL_RE.test(s)))].slice(0, Math.min(MAX, PF_MAX_SYMBOLS)); from = `the first ${symbols.length} of your watchlist`;
    }
    if (!symbols.length) return bad("No symbols: add some to your watchlist or type them in.");
    try {
      const got = await Promise.allSettled(symbols.map((s) => freshBars(s, iv))), bars: Record<string, Bar[]> = {}, failed: { symbol: string; why: string }[] = [];
      got.forEach((g, i) => { if (g.status === "fulfilled") bars[symbols[i]] = g.value; else failed.push({ symbol: symbols[i], why: msg(g.reason) }); });
      if (!Object.keys(bars).length) return bad(`No prices could be loaded: ${failed[0]?.why ?? "unknown error"}`);
      const num = (k: string) => (q.get(k) == null || q.get(k) === "" ? undefined : Number(q.get(k)));
      const r = portfolioTest(def, bars, { params: obj("p") as Record<string, number> | undefined, direction: dir, commission_pct: fee, capital: num("capital"), risk_per_trade_pct: num("risk"), max_concurrent: num("max") });
      return json({ ...r, left_out: [...failed, ...r.left_out], interval: iv, symbols_from: from });
    } catch (e) { return bad(msg(e)); }
  }

  if (path === "/strategies/nightly" && m === "GET") return json(await nightlyView(env.DB));
  if (path === "/strategies/nightly/run" && m === "POST") {
    if (who.role !== "admin") return bad("Only the admin runs the nightly check.", 403);
    try { const run = await nightlySelect(env.DB); return json({ run, ...(await nightlyView(env.DB)) }); } catch (e) { return bad(msg(e)); }
  }
  if (path === "/strategies/nightly/settings" && m === "PUT") {
    if (who.role !== "admin") return bad("Only the admin changes whether approved strategies run automatically.", 403);
    let b: { auto_run?: unknown; amount_usd?: unknown }; try { b = (await req.json()) as typeof b; } catch { return bad("Invalid JSON body"); }
    const err = await setNightlySettings(env.DB, b && typeof b === "object" ? b : {}); return err ? bad(err) : json(await nightlyView(env.DB));
  }
  return null;
}
