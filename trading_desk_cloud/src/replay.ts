// Market replay: one past trading day, bar by bar, for practice. Nothing here reads or writes the paper account.
//  · replayDays: which New York trading days have intraday bars for a symbol (5m: about 59 days, 1m: about 7).
//  · replayDay: that day's regular-session bars, the three sessions before it for context (ctx: true), and what
//    was known before the open: the previous close and the daily ATR(14).
//  · deskAuto: what the desk's candle-signal rule (backtestSignals, with the exit policy in force) would have done
//    on that day, and for each trade whether today's desk filters would have let it through.
//  · saveSession / listSessions: a small history of finished practice sessions per user.
import { candles, isCrypto, MAX_DAYS, SYMBOL_RE } from "./market";
import { atrAsOf, exitPolicy } from "./exits";
import { backtestSignals, type SignalTrade } from "./learn";
import { deskConfig, inBlackout, type DeskConfig } from "./deskcfg";
import { nyNow, sessionTimes } from "./briefs";

export type RBar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export const REPLAY_INTERVALS = ["5m", "1m"] as const;
const STEP: Record<string, number> = { "5m": 300, "1m": 60 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: number) => Math.round(n * 100) / 100, r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const nyOf = (t: number) => nyNow(new Date(t * 1000));

/** Bars grouped by New York date, oldest day first. Stocks: the regular session only (09:30 to the close, 13:00 on
 *  early-close days). Crypto trades around the clock, so the whole New York day counts. */
export function sessionsOf(bars: RBar[], crypto = false): { day: string; bars: RBar[] }[] {
  const out: { day: string; bars: RBar[] }[] = [];
  for (const b of bars) {
    const ny = nyOf(b.time);
    if (!crypto) { const s = sessionTimes(ny.date); if (ny.minutes < s.open || ny.minutes >= s.close) continue; }
    const last = out[out.length - 1];
    if (last && last.day === ny.date) last.bars.push(b); else out.push({ day: ny.date, bars: [b] });
  }
  return out;
}
/** A day is offered for replay when it has enough bars to be worth stepping through. */
export const MIN_DAY_BARS = 12;
export function daysOf(bars: RBar[], crypto: boolean, now: number, step: number) {
  const today = nyOf(now).date;
  return sessionsOf(bars, crypto).filter((d) => d.bars.length >= MIN_DAY_BARS).map((d) => {
    const last = d.bars[d.bars.length - 1], ny = nyOf(last.time), close = crypto ? 1440 : sessionTimes(d.day).close;
    // Finished = the session's last bar is in (or the day is over), so a day still trading is marked, not hidden.
    return { day: d.day, bars: d.bars.length, complete: d.day < today || ny.minutes + step / 60 >= close };
  }).reverse();
}
export function pickDay(bars: RBar[], crypto: boolean, day: string, contextDays = 3) {
  const ss = sessionsOf(bars, crypto), i = ss.findIndex((s) => s.day === day);
  if (i < 0) return null;
  const ctx = ss.slice(Math.max(0, i - contextDays), i).flatMap((s) => s.bars);
  return { bars: ss[i].bars, context: ctx };
}

type Args = { symbol: string; interval: string; day?: string };
export function replayArgs(symbolIn: unknown, intervalIn: unknown, dayIn?: unknown, needDay = false): Args | { error: string } {
  const symbol = String(symbolIn || "").trim().toUpperCase(), interval = String(intervalIn || "5m"), day = String(dayIn || "");
  if (!SYMBOL_RE.test(symbol)) return { error: "Bad symbol" };
  if (!(REPLAY_INTERVALS as readonly string[]).includes(interval)) return { error: "Bar size must be 5m or 1m" };
  if (needDay && !DAY_RE.test(day)) return { error: "Pick a day (YYYY-MM-DD)" };
  return { symbol, interval, day };
}
const intraday = async (symbol: string, interval: string) => (await candles(symbol, interval, MAX_DAYS[interval])) as RBar[];

export async function replayDays(symbol: string, interval: string) {
  const bars = await intraday(symbol, interval);
  return { symbol, interval, days: daysOf(bars, isCrypto(symbol), Math.floor(Date.now() / 1000), STEP[interval]), max_days: MAX_DAYS[interval] };
}

export async function replayDay(symbol: string, interval: string, day: string) {
  const crypto = isCrypto(symbol), got = pickDay(await intraday(symbol, interval), crypto, day);
  if (!got) return { error: `No ${interval} bars for ${symbol} on ${day}. ${interval === "1m" ? "1-minute bars go back about 7 days" : "5-minute bars go back about 59 days"}.` };
  // Known before the open: the previous daily close and the daily ATR from completed days only.
  let atr: number | null = null, prevClose: number | null = null;
  try {
    const daily = (await candles(symbol, "1d", 120)) as RBar[], before = daily.filter((b) => new Date(b.time * 1000).toISOString().slice(0, 10) < day);
    atr = atrAsOf(daily, day); prevClose = before.length ? before[before.length - 1].close : null;
  } catch { /* the replay works without them */ }
  if (prevClose === null && got.context.length) prevClose = got.context[got.context.length - 1].close;
  const mark = (b: RBar, ctx: boolean) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, ctx });
  return { symbol, interval, day, step: STEP[interval], crypto, bars: [...got.context.map((b) => mark(b, true)), ...got.bars.map((b) => mark(b, false))],
    day_bars: got.bars.length, context_bars: got.context.length, atr: atr === null ? null : r4(atr), prev_close: prevClose === null ? null : r4(prevClose) };
}

export type Verdict = "allowed" | "blocked" | "needs_grade";
/** Would today's desk filters let this candle signal trade? `closeMinutes` = New York minutes when its bar closed
 *  (that is when the live rule sees it). Order of the checks is the order the live rule applies them. */
export function filterVerdict(cfg: Pick<DeskConfig, "signal_blackout_ny" | "candle_patterns_blocked" | "candle_patterns_research" | "candle_grades_allowed">, pattern: string, closeMinutes: number, crypto = false): { verdict: Verdict; blocked: boolean; why: string } {
  if (!crypto && inBlackout(cfg.signal_blackout_ny, closeMinutes)) return { verdict: "blocked", blocked: true, why: `Blocked: no candle-signal entries ${cfg.signal_blackout_ny.join(", ")} New York` };
  if (cfg.candle_patterns_blocked.includes(pattern)) return { verdict: "blocked", blocked: true, why: "Blocked: this pattern is switched off" };
  if (cfg.candle_patterns_research.includes(pattern)) return { verdict: "allowed", blocked: false, why: "Allowed: on the research list, trades without a grade" };
  const g = cfg.candle_grades_allowed;
  return { verdict: "needs_grade", blocked: true, why: g.length ? `Would need an allowed ML grade (${g.join(", ")}); the grade a signal had on a past day is not known here` : "Blocked: no ML grade is allowed and the pattern is not on the research list" };
}

/** The candle-signal rule on the bars up to the end of `day`; only the trades whose signal bar is on that day. */
export function autoTrades(bars: RBar[], crypto: boolean, day: string, step: number, cfg: Parameters<typeof filterVerdict>[0], opts: { stopAtr?: number; minRR?: number } = {}) {
  const ss = sessionsOf(bars, crypto), i = ss.findIndex((s) => s.day === day);
  if (i < 0) return null;
  const upTo = ss.slice(0, i + 1).flatMap((s) => s.bars), hold = Math.max(2, Math.round(7200 / step)); // two hours, as on 5-minute bars
  const bt = backtestSignals(upTo, { holdBars: hold, stopAtr: opts.stopAtr, minRR: opts.minRR });
  const trades = bt.trades.filter((t: SignalTrade) => nyOf(t.time).date === day).map((t: SignalTrade) => {
    const ny = nyOf(t.time + step), v = filterVerdict(cfg, t.pattern, nyOf(t.time).minutes + step / 60, crypto);
    return { time: t.time, exit_time: t.exit_time, pattern: t.pattern, label: t.label, side: t.dir === "bullish" ? "long" : "short", entry: t.entry, stop: t.stop, target: t.target, exit: t.exit, r: t.r, reason: t.reason,
      seen_at: ny.minutes, ...v };
  });
  const sum = (ts: typeof trades) => ({ trades: ts.length, wins: ts.filter((t) => t.r > 0).length, total_r: r2(ts.reduce((a, t) => a + t.r, 0)) });
  return { trades, all: sum(trades), allowed: sum(trades.filter((t) => t.verdict === "allowed")), hold_bars: hold, cost_bps: bt.cost_bps };
}

export async function deskAuto(db: D1Database, symbol: string, interval: string, day: string) {
  const crypto = isCrypto(symbol), bars = await intraday(symbol, interval), cfg = await deskConfig(db), pol = await exitPolicy(db);
  const res = autoTrades(bars, crypto, day, STEP[interval], cfg, { stopAtr: pol.day_stop_atr, minRR: pol.day_min_rr });
  if (!res) return { error: `No ${interval} bars for ${symbol} on ${day}.` };
  return { symbol, interval, day, ...res, rules: { stop_atr: pol.day_stop_atr, min_rr: pol.day_min_rr, blackout: cfg.signal_blackout_ny, blocked: cfg.candle_patterns_blocked, research: cfg.candle_patterns_research, grades: cfg.candle_grades_allowed },
    note: `The desk's candle-signal rule with today's settings: enter at the close of the pattern bar, stop at least ${pol.day_stop_atr} of the daily ATR away, target ${pol.day_min_rr} times the risk, out after ${res.hold_bars} bars or at the last bar of the day. R is after ${res.cost_bps / 100}% trading costs. Past ML grades are not stored, so a pattern that needs a grade is marked, not counted as allowed.` };
}

// ---------------------------------------------------------------- practice history
let ready = false;
async function ensureReplay(db: D1Database) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS replay_sessions (id TEXT PRIMARY KEY, user TEXT NOT NULL, symbol TEXT NOT NULL, day TEXT NOT NULL, interval TEXT NOT NULL,
    trades INTEGER NOT NULL, total_r REAL NOT NULL, pnl REAL NOT NULL, benchmark_pct REAL, created_at INTEGER NOT NULL)`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS replay_sessions_user ON replay_sessions (user, created_at)").run();
  ready = true;
}
export type SessionIn = { symbol: string; day: string; interval: string; trades: number; total_r: number; pnl: number; benchmark_pct: number | null };
/** Validate what the browser sends at the end of a practice session. */
export function cleanSession(x: unknown): SessionIn | { error: string } {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>, a = replayArgs(o.symbol, o.interval, o.day, true);
  if ("error" in a) return a;
  const num = (v: unknown, lo: number, hi: number) => { const n = Number(v); return v !== null && v !== undefined && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
  const trades = num(o.trades, 0, 500), totalR = num(o.total_r, -1000, 1000), pnl = num(o.pnl, -1e6, 1e6), bench = num(o.benchmark_pct, -100, 1000);
  if (trades === null || !Number.isInteger(trades)) return { error: "trades must be a whole number from 0 to 500" };
  if (totalR === null) return { error: "total_r is not a number" };
  if (pnl === null) return { error: "pnl is not a number" };
  return { symbol: a.symbol, day: a.day!, interval: a.interval, trades, total_r: r2(totalR), pnl: r2(pnl), benchmark_pct: bench === null ? null : r2(bench) };
}
export async function saveSession(db: D1Database, user: string, x: unknown) {
  const s = cleanSession(x); if ("error" in s) return s;
  await ensureReplay(db);
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  await db.prepare("INSERT INTO replay_sessions (id, user, symbol, day, interval, trades, total_r, pnl, benchmark_pct, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .bind(id, user, s.symbol, s.day, s.interval, s.trades, s.total_r, s.pnl, s.benchmark_pct, Math.floor(Date.now() / 1000)).run();
  return listSessions(db, user);
}
export async function listSessions(db: D1Database, user: string) {
  await ensureReplay(db);
  const { results } = await db.prepare("SELECT id, symbol, day, interval, trades, total_r, pnl, benchmark_pct, created_at FROM replay_sessions WHERE user = ? ORDER BY created_at DESC LIMIT 60").bind(user).all<SessionIn & { id: string; created_at: number }>();
  const n = results.length, withTrades = results.filter((s) => s.trades > 0);
  return { sessions: results, summary: { sessions: n, total_r: r2(results.reduce((a, s) => a + s.total_r, 0)), pnl: r2(results.reduce((a, s) => a + s.pnl, 0)),
    positive: withTrades.filter((s) => s.total_r > 0).length, with_trades: withTrades.length, beat_benchmark: results.filter((s) => s.benchmark_pct !== null && s.pnl / 100 > s.benchmark_pct).length } };
}
