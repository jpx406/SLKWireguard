// ML engine, part 4: the app side. Fetches history, trains, stores the models in D1, runs live inference and
// re-checks an old model on the bars that arrived after it was trained (its real out-of-sample record).
//
// Two tasks, each for stocks and for crypto:
//   direction  BUY / SELL / HOLD on daily bars: will the price reach +2 ATR before -2 ATR in the next 20 sessions?
//              It reads the swing feature list (SWING_FEATURES) with a three-layer network and deeper trees, and it is a
//              station of the swing decision chain: a proven model that confidently disagrees stops a swing pick.
//              BUY or SELL only above the confidence threshold (0.70 by default), otherwise HOLD.
//   filter     grades the desk's own candle signals (A, B, C, skip) by how such signals fared before.
// A model drives anything only after it proved itself on data it never saw; until then it is display-only.
import type { Env } from "../env";
import { MarketError, candles, isCrypto } from "../market";
import { getSetting, getSettings, setSetting } from "../db";
import { backtestSignals, dailyAtrOfBars, walkSignalExit } from "../learn";
import { DEFAULT_EXIT } from "../exits";
import { FEATURES, FEATURE_HELP, SIGNAL_FEATURES, SWING_FEATURES, SWING_WARMUP, featureRows, labelAt, sameFeatures, signalContext, signalVector, swingRows, type Bar, type SignalHit } from "./features";
import { GRADES, PROFILES, SWING_FIT, buildSamples, decide, expectOf, filterScore, gradeOf, outcomeClass, predict, score, trainAll, trainFilter, type Expect, type FilterModel, type FilterReport, type FilterSample, type ModelJson, type Report, type Sample } from "./train";

export type Task = "direction" | "filter";
export type Market = "stocks" | "crypto";
const STOCKS = ["SPY", "QQQ", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "NFLX", "JPM", "XOM", "BAC", "WMT", "KO", "DIS", "INTC", "CSCO", "PFE", "BA", "CAT", "V", "UNH", "HD", "CRM", "ORCL", "COST", "PLTR", "SOFI"];
const CRYPTO = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "DOGE-USD", "ADA-USD", "AVAX-USD", "LINK-USD"];
const FILTER_IV: Record<Market, { interval: string; days: number; hold: number }> = { stocks: { interval: "5m", days: 59, hold: 24 }, crypto: { interval: "60m", days: 700, hold: 12 } };
const Patterns = () => (globalThis as unknown as { TDCandles: { PATTERNS: string[] } }).TDCandles.PATTERNS;

let ready = false;
async function ensure(db: D1Database) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS ml_models (id TEXT PRIMARY KEY, task TEXT NOT NULL, market TEXT NOT NULL, created_at INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 0,
      report TEXT NOT NULL, model TEXT NOT NULL, live TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS ml_signals (task TEXT NOT NULL, market TEXT NOT NULL, symbol TEXT NOT NULL, bar_time INTEGER NOT NULL, at INTEGER NOT NULL, decision TEXT NOT NULL,
      confidence REAL NOT NULL, probs TEXT, price REAL, model_id TEXT, PRIMARY KEY (task, symbol, bar_time))`),
    db.prepare("CREATE TABLE IF NOT EXISTS ml_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, task TEXT, market TEXT, ok INTEGER, note TEXT, ms INTEGER)"),
    // Every candle signal the filter graded live, and what it did afterwards (settleSignals). status: open, then stop / target / time, or expired (no bars left to replay it on).
    db.prepare(`CREATE TABLE IF NOT EXISTS ml_signal_log (symbol TEXT NOT NULL, time INTEGER NOT NULL, pattern TEXT NOT NULL, dir TEXT NOT NULL, grade TEXT NOT NULL, entry REAL NOT NULL, stop REAL NOT NULL, target REAL,
      created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', r REAL, exit_time INTEGER, model_id TEXT, PRIMARY KEY (symbol, time, pattern))`),
    db.prepare("CREATE INDEX IF NOT EXISTS ml_signal_log_status ON ml_signal_log (status, created_at)"),
  ]);
  ready = true;
}
export type MlSettings = { threshold: number; filter: boolean; verdict: boolean; retrain: boolean };
export async function mlSettings(db: D1Database): Promise<MlSettings> { return { threshold: 0.7, filter: false, verdict: true, retrain: true, ...(await getSetting<Partial<MlSettings>>(db, "ml_settings", {})) }; }
export async function saveMlSettings(db: D1Database, p: Partial<MlSettings>) {
  const s = await mlSettings(db);
  if (p.threshold !== undefined) { const t = Number(p.threshold); if (!(t >= 0.5 && t <= 0.95)) return "Confidence threshold: 0.50 to 0.95."; s.threshold = Math.round(t * 100) / 100; }
  for (const k of ["filter", "verdict", "retrain"] as const) if (p[k] !== undefined) s[k] = !!p[k];
  await setSetting(db, "ml_settings", s); cache.clear(); return null;
}

async function universe(db: D1Database, market: Market) {
  const s = await getSettings(db), wl = market === "crypto" ? s.crypto_watchlist : s.watchlist.filter((x) => !isCrypto(x));
  return [...new Set([...(market === "crypto" ? CRYPTO : STOCKS), ...wl.map((x) => x.toUpperCase())])].slice(0, 40);
}
const bench = (market: Market) => (market === "crypto" ? "BTC-USD" : "SPY");
async function bars(symbol: string, interval: string, days: number): Promise<Bar[]> { return (await candles(symbol, interval, days)) as Bar[]; }
/** Drop a bar that is still forming, so features only ever see finished bars. */
function closedBars(b: Bar[], interval: string): Bar[] { if (!b.length) return b; const step = interval === "1d" ? 86400 : interval === "60m" ? 3600 : 300, now = Date.now() / 1000; return now < b[b.length - 1].time + step ? b.slice(0, -1) : b; }

export type Skipped = { symbol: string; why: string };
const list = (sk: Skipped[]) => { const by = new Map<string, string[]>(); for (const s of sk) by.set(s.why, [...(by.get(s.why) || []), s.symbol]);
  return [...by].map(([why, syms]) => `${syms.slice(0, 5).join(", ")}${syms.length > 5 ? ` and ${syms.length - 5} more` : ""} (${why})`).join("; "); };
/** Load the training history one symbol at a time and hand each to `use`. A symbol without data is left out and named.
 *  It stops with a clear error when the benchmark is missing, when the data source is down or limiting requests
 *  (three symbols in a row), or when fewer than half the symbols loaded: a model fitted on what is left would
 *  silently replace a better one. */
export async function loadHistory(symbols: string[], benchmark: string, minBars: number, get: (symbol: string) => Promise<Bar[]>, use: (symbol: string, b: Bar[], market: Bar[] | null) => void): Promise<Skipped[]> {
  let mk: Bar[]; try { mk = await get(benchmark); } catch (e) { throw new Error(`The price history of ${benchmark}, which every symbol is compared with, could not be loaded. ${(e as Error).message}`); }
  if (mk.length < minBars) throw new Error(`${benchmark}, which every symbol is compared with, has only ${mk.length} bars of history; at least ${minBars} are needed.`);
  const skipped: Skipped[] = []; let used = 0, failing = 0;
  for (const s of symbols) {
    let b: Bar[];
    try { b = s === benchmark ? mk : await get(s); failing = 0; }
    catch (e) {
      const kind = e instanceof MarketError ? e.kind : "down";
      if (kind === "rate" || kind === "down") { if (++failing >= 3) throw new Error(`Price history stopped loading after ${used} of ${symbols.length} symbols. ${(e as Error).message}`); }
      else failing = 0;
      skipped.push({ symbol: s, why: kind === "symbol" ? "unknown symbol" : kind === "rate" ? "rate limited" : kind === "range" ? "lookback refused" : "no answer" }); continue;
    }
    if (b.length < minBars) { skipped.push({ symbol: s, why: b.length ? "history too short" : "no bars" }); continue; }
    use(s, b, s === benchmark ? null : mk); used++;
  }
  if (used * 2 < symbols.length) throw new Error(`Only ${used} of ${symbols.length} symbols had enough price history to train on. Left out: ${list(skipped)}.`.slice(0, 300));
  return skipped;
}
async function directionSamples(db: D1Database, market: Market): Promise<{ samples: Sample[]; skipped: Skipped[] }> {
  const p = PROFILES.swing; const parts: Sample[][] = [];
  const skipped = await loadHistory(await universe(db, market), bench(market), SWING_WARMUP + PROFILES.swing.label.horizon + 1, async (s) => closedBars(await bars(s, p.interval, p.days), p.interval),
    (s, b, mk) => { parts.push(buildSamples(s, b, mk, p.label, SWING_FIT.rows)); });
  return { samples: parts.flat(), skipped };
}
/** The filter's training rows for one chart (pure): every past candle signal with its features as known at the
 *  signal bar, and its label = the realized R at the FIXED horizon `hold` (see train.ts). A signal whose window was
 *  cut short by the end of the data is left out, so every label covers the same horizon. */
export function signalSamples(sym: string, b: Bar[], market: Bar[] | null, patterns: string[], hold: number, since = 0): FilterSample[] {
  const rows = new Map(featureRows(b, market).map((r) => [r.time, r])), ctx = signalContext(b), out: FilterSample[] = [];
  for (const t of backtestSignals(b, { minStrength: 1, holdBars: hold }).trades) {
    const r = rows.get(t.time); if (!r || t.time <= since) continue;
    if (t.reason === "time" && r.i + hold >= b.length) continue; // the fixed window had not finished
    out.push({ t: t.time, end: t.exit_time ?? t.time, sym, x: signalVector(r, t, patterns, b, ctx), r: t.r, y: outcomeClass(t.r) });
  }
  return out;
}
async function filterSamples(db: D1Database, market: Market, patterns: string[]): Promise<{ samples: FilterSample[]; skipped: Skipped[] }> {
  const f = FILTER_IV[market]; const parts: FilterSample[][] = [];
  const skipped = await loadHistory(await universe(db, market), bench(market), 300, async (s) => closedBars(await bars(s, f.interval, f.days), f.interval),
    (s, b, mk) => { parts.push(signalSamples(s, b, mk, patterns, f.hold)); });
  return { samples: parts.flat(), skipped };
}

type ModelRow = { id: string; task: Task; market: Market; created_at: number; active: number; report: string; model: string; live: string | null };
const cache = new Map<string, { at: number; row: ModelRow | null }>();
async function activeRow(db: D1Database, task: Task, market: Market): Promise<ModelRow | null> {
  const k = `${task}:${market}`, hit = cache.get(k); if (hit && Date.now() - hit.at < 300_000) return hit.row;
  await ensure(db);
  const row = await db.prepare("SELECT * FROM ml_models WHERE task = ? AND market = ? AND active = 1 ORDER BY created_at DESC LIMIT 1").bind(task, market).first<ModelRow>();
  cache.set(k, { at: Date.now(), row: row ?? null }); return row ?? null;
}

/** Train one task for one market, score the model it replaces on the bars that came after it, and make the new one active. */
export async function trainTask(env: Env, task: Task, market: Market, o: { fast?: boolean } = {}): Promise<{ id?: string; note?: string; error?: string }> {
  const db = env.DB; await ensure(db); const t0 = Date.now(), s = await mlSettings(db);
  // The run is logged before it starts (ok = NULL): when the server is stopped mid-training nothing below gets to run,
  // and this row is then the only trace of it (see runState).
  const run = (await db.prepare("INSERT INTO ml_runs (at, task, market, ok, note, ms) VALUES (?, ?, ?, NULL, '', 0)").bind(Math.floor(t0 / 1000), task, market).run()).meta.last_row_id;
  let old: ModelRow | null = null;
  try {
    const prev = old = await db.prepare("SELECT * FROM ml_models WHERE task = ? AND market = ? AND active = 1 ORDER BY created_at DESC LIMIT 1").bind(task, market).first<ModelRow>();
    let report: Report | FilterReport, model: ModelJson | FilterModel, live: unknown = null, tFit = Date.now(), skipped: Skipped[];
    if (task === "direction") {
      const got = await directionSamples(db, market), samples = got.samples; skipped = got.skipped;
      if (prev) { const om = JSON.parse(prev.model) as ModelJson, after = samples.filter((x) => x.t > prev.created_at); if (sameFeatures(om.features, SWING_FEATURES) && after.length >= 30) live = { since: prev.created_at, ...score(after.map((x) => predict(om, x.x)), after, s.threshold).gated, n: after.length }; }
      tFit = Date.now();
      const r = trainAll(PROFILES.swing, samples, { threshold: s.threshold, fast: o.fast, max_train: 16000, features: SWING_FIT.features, hidden: SWING_FIT.hidden, depth: SWING_FIT.depth }); report = r.report; model = r.model;
    } else {
      const pats = Patterns(), got = await filterSamples(db, market, pats), samples = got.samples; skipped = got.skipped;
      // An old model built on a different feature list cannot read today's rows: it is not re-scored, only replaced.
      if (prev) { const om = JSON.parse(prev.model) as FilterModel, after = sameFeatures(om.features, SIGNAL_FEATURES) ? samples.filter((x) => x.t > prev.created_at) : []; if (after.length >= 30) { const g = after.map((x) => gradeOf(om, filterScore(om, signalVector0(x.x, om, pats)))); const avg = (a: FilterSample[]) => (a.length ? Math.round((a.reduce((q, v) => q + v.r, 0) / a.length) * 1e3) / 1e3 : null); live = { since: prev.created_at, n: after.length, skip: { n: g.filter((x) => x === "skip").length, avg_r: avg(after.filter((_, i) => g[i] === "skip")) }, keep: { n: g.filter((x) => x !== "skip").length, avg_r: avg(after.filter((_, i) => g[i] !== "skip")) } }; } }
      tFit = Date.now();
      const f = FILTER_IV[market], r = trainFilter(`Candle-signal filter (${market}, ${f.interval === "60m" ? "1-hour" : "5-minute"} bars)`, f.interval, samples, pats, { fast: o.fast, max_train: 16000 }); report = r.report; model = r.model;
    }
    // Honest timing. On Cloudflare Workers the clock stands still while code computes and only moves on I/O, so a
    // timer wrapped around pure computation always reads 0 ms ("trained in 0.0s"). One database round trip lets the
    // clock catch up; the time since the data was loaded is then the real duration of the fit (plus that round trip).
    await db.prepare("SELECT 1").first();
    report.train_ms = Date.now() - tFit;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16), now = Math.floor(Date.now() / 1000);
    const note = `${task === "direction" ? (report as Report).edge_reason : (report as FilterReport).reason}${skipped.length ? ` Left out of the training: ${list(skipped)}.` : ""}`;
    await db.batch([
      ...(old && live ? [db.prepare("UPDATE ml_models SET live = ? WHERE id = ?").bind(JSON.stringify(live), old.id)] : []),
      db.prepare("UPDATE ml_models SET active = 0 WHERE task = ? AND market = ?").bind(task, market),
      db.prepare("INSERT INTO ml_models (id, task, market, created_at, active, report, model) VALUES (?, ?, ?, ?, 1, ?, ?)").bind(id, task, market, now, JSON.stringify(report), JSON.stringify(model)),
      // Keep the last four per task and market; the model column of older ones is the bulk.
      db.prepare("DELETE FROM ml_models WHERE task = ? AND market = ? AND id NOT IN (SELECT id FROM ml_models WHERE task = ? AND market = ? ORDER BY created_at DESC LIMIT 4)").bind(task, market, task, market),
      db.prepare("UPDATE ml_runs SET at = ?, ok = 1, note = ?, ms = ? WHERE id = ?").bind(now, note, Date.now() - t0, run),
    ]);
    cache.clear(); return { id, note };
  } catch (e) {
    const note = `${String((e as Error).message || e).slice(0, 300)}${old ? " The model in use was not changed." : ""}`;
    console.error("ml train", task, market, note);
    try { await db.prepare("UPDATE ml_runs SET at = ?, ok = 0, note = ?, ms = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000), note, Date.now() - t0, run).run(); } catch (e2) { console.error("ml run log", e2); }
    return { error: note };
  }
}
export type Run = { at: number; task: string; market: string; ok: number | null; note: string; ms: number };
/** A run still open after ten minutes was cut off by the server (pure). */
export const runState = (r: Run, now: number): Run => (r.ok !== null ? r : now - r.at < 600 ? { ...r, note: "Training is running." }
  : { ...r, ok: 0, note: "Training did not finish: the server stopped it part-way, most likely at its processing-time limit. No model was replaced." });
/** An old model's pattern list may differ from today's: re-index the pattern feature by name. */
function signalVector0(x: number[], m: FilterModel, pats: string[]) { const v = x.slice(), pi = FEATURES.length + 1, name = pats[v[pi]]; v[pi] = name ? m.patterns.indexOf(name) : -1; return v; }

const LIVE_DAYS = 560; // calendar days of daily bars for a live read: the 52-week features need 252 sessions and some room
export type Live = { symbol: string; decision: "BUY" | "SELL" | "HOLD"; confidence: number; probs: number[]; price: number; bar_time: number; proven: boolean };
/** Today's direction read for some symbols, from the last finished daily bar. Each read is stored once per bar. */
export async function directionNow(db: D1Database, market: Market, symbols: string[]): Promise<Live[]> {
  const row = await activeRow(db, "direction", market); if (!row) return [];
  const m = JSON.parse(row.model) as ModelJson, rep = JSON.parse(row.report) as Report, s = await mlSettings(db), p = PROFILES.swing, out: Live[] = [];
  if (!sameFeatures(m.features, SWING_FEATURES)) return []; // trained on another feature list: needs retraining
  let mk: Bar[] | null = null; try { mk = await bars(bench(market), p.interval, LIVE_DAYS); } catch { mk = null; }
  for (const sym of symbols.slice(0, 40)) {
    try {
      const b = closedBars(await bars(sym, p.interval, LIVE_DAYS), p.interval), rows = swingRows(b, sym === bench(market) ? null : mk), last = rows[rows.length - 1]; if (!last) continue;
      const probs = predict(m, last.x), d = decide(probs, s.threshold);
      out.push({ symbol: sym, ...d, confidence: Math.round(d.confidence * 1e3) / 1e3, probs: probs.map((v) => Math.round(v * 1e3) / 1e3), price: last.close, bar_time: last.time, proven: rep.edge });
    } catch { /* skipped */ }
  }
  if (out.length) await db.batch(out.map((o) => db.prepare("INSERT OR IGNORE INTO ml_signals (task, market, symbol, bar_time, at, decision, confidence, probs, price, model_id) VALUES ('direction', ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(market, o.symbol, o.bar_time, Math.floor(Date.now() / 1000), o.decision, o.confidence, JSON.stringify(o.probs), o.price, row.id)));
  return out;
}

/** Grade one candle signal on the bars it formed on. `useful` says whether the filter earned the right to veto. */
export async function gradeSignal(db: D1Database, symbol: string, b: Bar[], hit: SignalHit & { time: number }): Promise<{ grade: "skip" | "C" | "B" | "A"; score: number; useful: boolean; enforce: boolean; tradable?: boolean } | null> {
  const market: Market = isCrypto(symbol) ? "crypto" : "stocks", row = await activeRow(db, "filter", market); if (!row) return null;
  const m = JSON.parse(row.model) as FilterModel, rep = JSON.parse(row.report) as FilterReport, f = FILTER_IV[market];
  // A model trained on another feature list cannot read today's row: it needs retraining, and until then there is no grade.
  if (!sameFeatures(m.features, SIGNAL_FEATURES)) return null;
  let mk: Bar[] | null = null; if (symbol !== bench(market)) { try { mk = await bars(bench(market), f.interval, market === "crypto" ? 30 : 10); } catch { mk = null; } }
  // The daily-trend feature looks back 20 finished days: when the chart handed in is shorter, the longer history is loaded so the live row is built as in training.
  let ctxBars = b; if (b.length && hit.time - b[0].time < CONTEXT_DAYS * 86400) { try { const more = closedBars(await bars(symbol, f.interval, CONTEXT_DAYS + 12), f.interval); if (more.some((x) => x.time === hit.time)) ctxBars = more.filter((x) => x.time <= b[b.length - 1].time); } catch { ctxBars = b; } }
  const sc0 = scoreSignal(m, ctxBars, mk, hit); if (sc0 === null) return null;
  const grade = gradeOf(m, sc0), live = (await liveGrades(db, market))[grade];
  return { grade, score: Math.round(sc0 * 1e3) / 1e3, useful: rep.useful, enforce: rep.useful && (await mlSettings(db)).filter, tradable: !!live?.tradable };
}
const CONTEXT_DAYS = 30; // calendar days: about 21 sessions
/** The filter's score for one signal on a chart (pure): the live row is built by the same signalVector as the training rows. null when the model does not match today's features or the bar is not there. */
export function scoreSignal(m: FilterModel, b: Bar[], market: Bar[] | null, hit: SignalHit & { time: number }): number | null {
  if (!sameFeatures(m.features, SIGNAL_FEATURES)) return null;
  const r = featureRows(b, market).find((x) => x.time === hit.time); if (!r) return null;
  return filterScore(m, signalVector(r, hit, m.patterns, b, signalContext(b)));
}

// ------------------------------------------------------------------------------------------------ live evidence per grade
// Validation says how a grade did on past signals the model never saw. That is still the past. Before a grade may
// place trades it must also have done it LIVE: every signal the filter grades is logged the moment it is graded
// (whether or not it is traded), replayed later on the bars that followed with the same exit rule as the backtest
// (stop floor, target, fixed hold), and a grade is tradable only with at least 50 settled live signals whose
// expectancy is positive even at the pessimistic end (mean − 1.96 × SE > 0).
export const LIVE_MIN_N = 50, LIVE_WINDOW_DAYS = 90;
export type LiveGrade = Expect & { open: number; tradable: boolean };
/** Log one graded live signal (once per symbol, bar and pattern). `stop` / `target` are the pattern's own; the stop floor is applied when it is settled, as in the backtest. */
export async function logSignal(db: D1Database, symbol: string, hit: { time: number; pattern: string; dir: string }, grade: string, entry: number, stop: number, target: number | null) {
  if (!(entry > 0) || !(Math.abs(entry - stop) > 0) || !hit?.time || !(GRADES as readonly string[]).includes(grade)) return;
  await ensure(db);
  const market: Market = isCrypto(symbol) ? "crypto" : "stocks", row = await activeRow(db, "filter", market);
  await db.prepare("INSERT OR IGNORE INTO ml_signal_log (symbol, time, pattern, dir, grade, entry, stop, target, created_at, status, model_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)")
    .bind(symbol.toUpperCase(), hit.time, hit.pattern, hit.dir, grade, entry, stop, target, Math.floor(Date.now() / 1000), row?.id ?? null).run();
  liveCache.delete(market);
}
type LogRow = { symbol: string; time: number; pattern: string; dir: string; grade: string; entry: number; stop: number; target: number | null; created_at: number; status: string; r: number | null };
/** Replay one logged signal on its chart's bars (pure). Same rule as backtestSignals: the stop is the logged pattern
 *  stop but never closer than the exit policy's share of the daily ATR, the target is the policy's multiple of that
 *  risk, the trade is closed after `hold` bars at the latest, costs are charged. null = not decided yet (or the
 *  signal's bar is not in these bars). */
export function settleSignal(b: Bar[], s: { time: number; dir: string; entry: number; stop: number }, hold: number, o: { stopAtr?: number; minRR?: number; costBps?: number } = {}): { status: "stop" | "target" | "time" | "expired"; r: number | null; exit_time: number | null } | null {
  const i = b.findIndex((x) => x.time === s.time); if (i < 0) return null;
  const long = s.dir === "bullish", stopAtr = o.stopAtr ?? DEFAULT_EXIT.day_stop_atr, minRR = o.minRR ?? (stopAtr > 0 ? DEFAULT_EXIT.day_min_rr : 2), dAtr = stopAtr > 0 ? dailyAtrOfBars(b)[i] : null;
  const risk = Math.max(Math.abs(s.entry - s.stop), dAtr ? stopAtr * dAtr : 0);
  if (!(risk > 0) || risk / s.entry > 0.08) return { status: "expired", r: null, exit_time: null }; // the backtest does not take these either
  const stop = long ? s.entry - risk : s.entry + risk, target = long ? s.entry + minRR * risk : s.entry - minRR * risk, w = walkSignalExit(b, i, long, s.entry, stop, target, hold);
  if (!w.complete) return null;
  return { status: w.reason, r: Math.round((((w.exit - s.entry) * (long ? 1 : -1) - (s.entry * (o.costBps ?? 4)) / 10000) / risk) * 100) / 100, exit_time: w.exit_time };
}
/** Settle logged signals whose fixed window has passed. A few symbols per call; signals too old to replay expire. */
export async function settleSignals(db: D1Database, maxSymbols = 4): Promise<{ settled: number; expired: number }> {
  await ensure(db);
  const now = Math.floor(Date.now() / 1000), out = { settled: 0, expired: 0 };
  const { results } = await db.prepare("SELECT * FROM ml_signal_log WHERE status = 'open' ORDER BY created_at LIMIT 200").all<LogRow>();
  const bySym = new Map<string, LogRow[]>(); for (const r of results) { const f = FILTER_IV[isCrypto(r.symbol) ? "crypto" : "stocks"], step = f.interval === "60m" ? 3600 : 300; if (now >= r.time + (f.hold + 2) * step) bySym.set(r.symbol, [...(bySym.get(r.symbol) || []), r]); }
  for (const [sym, rows] of [...bySym.entries()].slice(0, maxSymbols)) {
    const f = FILTER_IV[isCrypto(sym) ? "crypto" : "stocks"], oldest = Math.min(...rows.map((r) => r.time));
    let b: Bar[] = []; try { b = closedBars(await bars(sym, f.interval, Math.ceil((now - oldest) / 86400) + CONTEXT_DAYS), f.interval); } catch { continue; }
    for (const r of rows) {
      const res = settleSignal(b, r, f.hold);
      // Not decided: wait, unless the signal is too old for the data providers to still have its bars.
      if (!res) { if (now - r.time > (f.interval === "60m" ? 120 : 50) * 86400) { await db.prepare("UPDATE ml_signal_log SET status = 'expired' WHERE symbol = ? AND time = ? AND pattern = ?").bind(r.symbol, r.time, r.pattern).run(); out.expired++; } continue; }
      await db.prepare("UPDATE ml_signal_log SET status = ?, r = ?, exit_time = ? WHERE symbol = ? AND time = ? AND pattern = ?").bind(res.status, res.r, res.exit_time, r.symbol, r.time, r.pattern).run();
      if (res.status === "expired") out.expired++; else out.settled++;
    }
  }
  if (out.settled) liveCache.clear();
  return out;
}
/** Live expectancy per grade from settled log rows (pure). */
export function liveExpectancy(rows: { grade: string; status: string; r: number | null }[]): Record<string, LiveGrade> {
  return Object.fromEntries(GRADES.map((g) => { const mine = rows.filter((x) => x.grade === g), e = expectOf(mine.filter((x) => x.r !== null && ["stop", "target", "time"].includes(x.status)).map((x) => x.r!));
    return [g, { ...e, open: mine.filter((x) => x.status === "open").length, tradable: e.n >= LIVE_MIN_N && e.low !== null && e.low > 0 }]; }));
}
const liveCache = new Map<Market, { at: number; v: Record<string, LiveGrade> }>();
/** Live record of each grade over the last 90 days (graded at the time by the model then in use). Cached five minutes. */
export async function liveGrades(db: D1Database, market: Market): Promise<Record<string, LiveGrade>> {
  const hit = liveCache.get(market); if (hit && Date.now() - hit.at < 300_000) return hit.v;
  await ensure(db);
  const { results } = await db.prepare("SELECT symbol, grade, status, r FROM ml_signal_log WHERE created_at >= ?").bind(Math.floor(Date.now() / 1000) - LIVE_WINDOW_DAYS * 86400).all<{ symbol: string; grade: string; status: string; r: number | null }>();
  const v = liveExpectancy(results.filter((x) => isCrypto(x.symbol) === (market === "crypto"))); liveCache.set(market, { at: Date.now(), v }); return v;
}

/** Everything the ML screen shows. */
export async function mlView(db: D1Database, user: string) {
  await ensure(db);
  const { results } = await db.prepare("SELECT id, task, market, created_at, active, report, live FROM ml_models ORDER BY created_at DESC LIMIT 16").all<ModelRow>();
  const s = await getSettings(db), wl = await getSetting<string[]>(db, `watchlist:${user}`, s.watchlist);
  const stocks = wl.filter((x) => !isCrypto(x)), cwl = await getSetting<string[]>(db, `crypto_watchlist:${user}`, s.crypto_watchlist);
  let signals: Live[] = []; try { signals = [...(await directionNow(db, "stocks", stocks)), ...(await directionNow(db, "crypto", cwl))]; } catch { signals = []; }
  const { results: runs } = await db.prepare("SELECT at, task, market, ok, note, ms FROM ml_runs ORDER BY id DESC LIMIT 8").all<Run>();
  // A filter stored before its report listed its features, or with another list, must be retrained before it grades anything.
  const stale = (task: Task, rep: { features?: string[] }) => !sameFeatures(rep.features, task === "filter" ? SIGNAL_FEATURES : SWING_FEATURES);
  let live_grades: Record<string, Record<string, LiveGrade>> = {}; try { live_grades = { stocks: await liveGrades(db, "stocks"), crypto: await liveGrades(db, "crypto") }; } catch { live_grades = {}; }
  return { settings: await mlSettings(db), models: results.map((r) => { const report = JSON.parse(r.report); return { id: r.id, task: r.task, market: r.market, created_at: r.created_at, active: !!r.active, report, live: r.live ? JSON.parse(r.live) : null, needs_retrain: stale(r.task, report) }; }),
    signals, runs: runs.map((r) => runState(r, Math.floor(Date.now() / 1000))), feature_help: FEATURE_HELP, live_grades, swing_check: await swingCheckView(db), live_rule: { min_n: LIVE_MIN_N, window_days: LIVE_WINDOW_DAYS } };
}

/** Weekly retrain, one task per cron minute so no single run does all the work: Sunday from 06:00 UTC. */
export async function mlSchedule(env: Env, now = new Date()) {
  // Every ten minutes: settle the logged live signals whose fixed window has passed (the per-grade live record).
  if (now.getUTCMinutes() % 10 === 3) { try { await settleSignals(env.DB); } catch (e) { console.error("ml settle", e); } }
  if (now.getUTCMinutes() === 13 && now.getUTCHours() === 2) { try { await settleSwingChecks(env.DB); } catch (e) { console.error("ml swing settle", e); } }
  if (now.getUTCHours() !== 6) return;
  const plan: [number, Task, Market][] = [[5, "direction", "stocks"], [15, "filter", "stocks"], [25, "direction", "crypto"], [35, "filter", "crypto"]];
  const job = plan.find(([m]) => m === now.getUTCMinutes()); if (!job || !(await mlSettings(env.DB)).retrain) return;
  // Sunday: the weekly retrain. Any other day: only a direction model that is missing or was built on an older
  // feature list (it cannot read today's rows, so the swing check would stay silent until Sunday).
  if (now.getUTCDay() !== 0) { if (job[1] !== "direction") return; const row = await activeRow(env.DB, "direction", job[2]); if (row && sameFeatures((JSON.parse(row.model) as ModelJson).features, SWING_FEATURES)) return; }
  await trainTask(env, job[1], job[2]);
}

/** One line for the scan prompts: confident, proven direction reads only. */
export async function mlContext(db: D1Database, symbols: string[]): Promise<string> {
  try {
    const row = await activeRow(db, "direction", "stocks"); if (!row || !(JSON.parse(row.report) as Report).edge) return "";
    const live = (await directionNow(db, "stocks", symbols.filter((x) => !isCrypto(x)).slice(0, 12))).filter((x) => x.decision !== "HOLD");
    return live.length ? `Machine-learning swing model (validated out of sample; 2 ATR either way within 20 sessions): ${live.map((x) => `${x.symbol} ${x.decision} ${Math.round(x.confidence * 100)}%`).join(", ")}\n\n` : "";
  } catch { return ""; }
}

// ------------------------------------------------------------------------------------------------ swing check
// The swing model as a station of the swing decision chain (paper.ts, deepmap.ts swingGate). For every swing pick
// the scan proposes it gives one read from the last finished daily bar. It can only STOP a pick, and only when the
// active model has a proven edge on validation and its confidence against the pick's side reaches the threshold.
// Every read is logged, traded or not, and settled later with the model's own label (2 ATR either way within 20
// sessions), so the screen can show what the picks it liked, doubted and opposed went on to do.
export type SwingRead = { decision: "BUY" | "SELL" | "HOLD"; confidence: number; p_up: number; p_down: number; proven: boolean; bar_time: number; price: number; atr_pct: number };
export type SwingCheck = { veto: boolean; text: string; read: SwingRead | null };
/** Pure: what one read means for one pick. */
export function swingCheck(read: SwingRead | null, long: boolean, enforce: boolean): SwingCheck {
  if (!read) return { veto: false, text: "no swing model read", read: null };
  const pc = (v: number) => `${Math.round(v * 100)}%`, against = long ? read.decision === "SELL" : read.decision === "BUY", withIt = long ? read.decision === "BUY" : read.decision === "SELL";
  const what = `swing model: ${pc(read.p_up)} up, ${pc(read.p_down)} down (2 ATR first, 20 sessions)`;
  if (against && read.proven && enforce) return { veto: true, text: `${what}: a proven model is confident against this ${long ? "long" : "short"}`, read };
  return { veto: false, text: `${what}${withIt ? ": agrees" : against ? `: against the plan, but ${read.proven ? "the check is switched off" : "the model has no proven edge, so it cannot stop a trade"}` : ": no confident view"}`, read };
}
let swingReady = false;
async function ensureSwing(db: D1Database) {
  if (swingReady) return; await ensure(db);
  await db.prepare(`CREATE TABLE IF NOT EXISTS ml_swing_log (symbol TEXT NOT NULL, day TEXT NOT NULL, side TEXT NOT NULL, decision TEXT NOT NULL, p_up REAL NOT NULL, p_down REAL NOT NULL, proven INTEGER NOT NULL,
    veto INTEGER NOT NULL, bar_time INTEGER NOT NULL, price REAL NOT NULL, atr_pct REAL NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', outcome INTEGER, fwd REAL, model_id TEXT, PRIMARY KEY (symbol, day))`).run();
  swingReady = true;
}
/** The swing model's read for some stock symbols (one per symbol, from the last finished daily bar). Empty when there is no usable model. */
export async function swingReads(db: D1Database, symbols: string[]): Promise<Map<string, SwingRead>> {
  const out = new Map<string, SwingRead>(), row = await activeRow(db, "direction", "stocks"); if (!row || !symbols.length) return out;
  const m = JSON.parse(row.model) as ModelJson, rep = JSON.parse(row.report) as Report, s = await mlSettings(db), p = PROFILES.swing;
  if (!sameFeatures(m.features, SWING_FEATURES)) return out;
  let mk: Bar[] | null = null; try { mk = await bars("SPY", p.interval, LIVE_DAYS); } catch { mk = null; }
  for (const sym of [...new Set(symbols)].slice(0, 20)) {
    try {
      const b = closedBars(await bars(sym, p.interval, LIVE_DAYS), p.interval), rows = swingRows(b, sym === "SPY" ? null : mk), last = rows[rows.length - 1]; if (!last) continue;
      const probs = predict(m, last.x), d = decide(probs, s.threshold), r3 = (v: number) => Math.round(v * 1e3) / 1e3;
      out.set(sym, { decision: d.decision, confidence: r3(d.confidence), p_up: r3(probs[2]), p_down: r3(probs[0]), proven: rep.edge, bar_time: last.time, price: last.close, atr_pct: last.atr_pct });
    } catch { /* a symbol without data has no read */ }
  }
  return out;
}
/** Remember one read at the moment the pick was decided (once per symbol and day). */
export async function logSwingCheck(db: D1Database, symbol: string, day: string, long: boolean, c: SwingCheck) {
  if (!c.read) return; await ensureSwing(db); const r = c.read, row = await activeRow(db, "direction", "stocks");
  await db.prepare("INSERT OR IGNORE INTO ml_swing_log (symbol, day, side, decision, p_up, p_down, proven, veto, bar_time, price, atr_pct, created_at, model_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(symbol, day, long ? "long" : "short", r.decision, r.p_up, r.p_down, r.proven ? 1 : 0, c.veto ? 1 : 0, r.bar_time, r.price, r.atr_pct, Math.floor(Date.now() / 1000), row?.id ?? null).run();
}
/** Settle logged reads whose 20 sessions have passed, with the label the model was trained on. */
export async function settleSwingChecks(db: D1Database, max = 12): Promise<number> {
  await ensureSwing(db); const p = PROFILES.swing, cutoff = Math.floor(Date.now() / 1000) - 26 * 86400; let n = 0;
  const { results } = await db.prepare("SELECT symbol, day, bar_time, atr_pct, created_at FROM ml_swing_log WHERE status = 'open' AND created_at < ? ORDER BY created_at LIMIT ?").bind(cutoff, max).all<{ symbol: string; day: string; bar_time: number; atr_pct: number; created_at: number }>();
  for (const r of results) {
    try {
      const b = closedBars(await bars(r.symbol, p.interval, 200), p.interval), i = b.findIndex((x) => x.time === r.bar_time), l = i >= 0 ? labelAt(b, i, r.atr_pct, p.label) : null;
      if (l) { await db.prepare("UPDATE ml_swing_log SET status = 'done', outcome = ?, fwd = ? WHERE symbol = ? AND day = ?").bind(l.y, Math.round(l.fwd * 1e4) / 1e4, r.symbol, r.day).run(); n++; }
      else if (r.created_at < cutoff - 60 * 86400) await db.prepare("UPDATE ml_swing_log SET status = 'expired' WHERE symbol = ? AND day = ?").bind(r.symbol, r.day).run();
    } catch { /* tried again tomorrow */ }
  }
  return n;
}
export type SwingBucket = { n: number; up: number; down: number; flat: number; avg_fwd_pct: number | null };
/** Pure: the settled reads grouped by what the model said about the pick's side. */
export function swingRecord(rows: { side: string; decision: string; outcome: number | null; fwd: number | null }[]): Record<"agreed" | "no_view" | "against", SwingBucket> {
  const mk = (): SwingBucket & { s: number } => ({ n: 0, up: 0, down: 0, flat: 0, avg_fwd_pct: null, s: 0 }), b = { agreed: mk(), no_view: mk(), against: mk() };
  for (const r of rows) { if (r.outcome === null) continue; const long = r.side !== "short", k = r.decision === "HOLD" ? "no_view" : (r.decision === "BUY") === long ? "agreed" : "against", x = b[k], sgn = long ? 1 : -1;
    x.n++; const y = long ? r.outcome : 2 - r.outcome; if (y === 2) x.up++; else if (y === 0) x.down++; else x.flat++; x.s += sgn * (r.fwd ?? 0); }
  for (const x of Object.values(b)) { x.avg_fwd_pct = x.n ? Math.round((x.s / x.n) * 1e4) / 100 : null; delete (x as { s?: number }).s; }
  return b;
}
async function swingCheckView(db: D1Database) {
  try {
    await ensureSwing(db);
    const { results } = await db.prepare("SELECT symbol, day, side, decision, p_up, p_down, proven, veto, status, outcome, fwd FROM ml_swing_log ORDER BY created_at DESC LIMIT 400").all<{ symbol: string; day: string; side: string; decision: string; p_up: number; p_down: number; proven: number; veto: number; status: string; outcome: number | null; fwd: number | null }>();
    return { record: swingRecord(results.filter((r) => r.status === "done")), open: results.filter((r) => r.status === "open").length, recent: results.slice(0, 12) };
  } catch { return null; }
}
