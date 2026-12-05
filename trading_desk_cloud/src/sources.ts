// What every page shows about limits and results comes from here, so two screens cannot disagree:
//  · configView: the desk config plus the thresholds in force for this account, in one object.
//  · sourceStats: closed paper trades grouped by the part of the desk that placed them, with expectancy in R and
//    its lower bound. This is the table the per-source kill switches sit next to.
//  · tradeLog: every closed trade with its source, plan, R and exit reason (the journal's automatic half).
import { getSetting, getSettings, setSetting } from "./db";
import { DEFAULT_DESK, DESK_BOUNDS, SOURCES, SOURCE_LABEL, DAY_SCREENS, INTRADAY_SLOTS, deskConfig, sourceOf } from "./deskcfg";
import { exitPolicy } from "./exits";
import { getAccount, ensurePaper } from "./paper";
import { PRESETS, type Preset } from "./master";
import { scoreGate } from "./learn";

const r2 = (n: number) => Math.round(n * 100) / 100;
export async function configView(db: D1Database, user: string) {
  const cfg = await deskConfig(db), a = await getAccount(db, user), s = (await getSettings(db)) as unknown as Record<string, unknown>;
  const preset = await getSetting<Preset>(db, `master_preset:${user}`, "balanced"), P = PRESETS[preset] ?? PRESETS.balanced;
  let useScore = true; try { useScore = (await scoreGate(db)).use_score; } catch { useScore = true; }
  const eff = {
    score_used: useScore, max_armed_note: P.max > Math.min(a.s.auto_max_positions, cfg.max_concurrent) ? `${P.label} may arm up to ${P.max} charts, but only ${Math.min(a.s.auto_max_positions, cfg.max_concurrent)} trades can be open at once` : "",
    min_score: a.s.auto_min_score, verdict_min: P.min, preset: P.label, deep_min_score: Number(s.deep_min_score) || 0, risk_pct: a.s.risk_pct,
    max_trades_per_day: Math.min(a.s.auto_max_trades_day, cfg.max_trades_per_day), max_concurrent: Math.min(a.s.auto_max_positions, cfg.max_concurrent), max_armed: P.max,
  };
  return { config: cfg, defaults: DEFAULT_DESK, bounds: DESK_BOUNDS, sources: SOURCES.map((id) => ({ id, label: SOURCE_LABEL[id], off: cfg.sources_off.includes(id) })), effective: eff,
    // The one sentence every page shows.
    mode: cfg.desk_mode, day_screens: DAY_SCREENS, intraday_slots: INTRADAY_SLOTS,
    summary: cfg.desk_mode !== "full" ? `Swing mode: the desk trades swing plans only (held up to ${(await exitPolicy(db)).swing_hold_days} sessions, stop ${(await exitPolicy(db)).swing_stop_atr} × daily ATR); day trades, candle signals and the intraday routines are off.${cfg.swing_requires_deep ? " A plan is traded only after a fresh Deep Analysis agrees." : ""} At most ${eff.max_trades_per_day} entries a day, ${eff.max_concurrent} open at once; ${eff.risk_pct}% of equity at risk per trade; new entries stop at -${cfg.daily_loss_halt_pct}% on the day or -${cfg.weekly_loss_halt_pct}% on the week.` : `Automatic trading: ${useScore ? `scan picks scoring ${eff.min_score}+` : "scan picks on the allow-list (the score is set aside: it has not separated winners from losers)"} and Auto Trader verdicts ${eff.verdict_min}+ (${eff.preset}); at most ${eff.max_trades_per_day} entries a day, ${eff.max_concurrent} open at once, ${cfg.max_entries_per_symbol_per_day} per symbol; ${eff.risk_pct}% of equity at risk per trade; new entries stop at -${cfg.daily_loss_halt_pct}% on the day or -${cfg.weekly_loss_halt_pct}% on the week. Deep Analysis runs on picks scoring ${eff.deep_min_score}+.` };
}

export type Row = { id: string; symbol: string; side: string; qty: number; entry: number; stop: number | null; exit: number | null; pnl: number | null; source: string; note: string | null; exit_reason: string | null;
  opened_at: number; closed_at: number | null; src: string | null; init_stop: number | null; qty0: number | null; day_closed: string | null };
export const rOf = (t: Row) => { const st = t.init_stop ?? t.stop, q = t.qty0 ?? t.qty, risk = st != null ? Math.abs(t.entry - st) * q : 0; return risk > 0 && t.pnl != null ? t.pnl / risk : null; };
export function statOf(ts: Row[]) {
  const n = ts.length, wins = ts.filter((t) => (t.pnl ?? 0) > 0).length, pnl = ts.reduce((a, t) => a + (t.pnl ?? 0), 0), gp = ts.filter((t) => (t.pnl ?? 0) > 0).reduce((a, t) => a + (t.pnl ?? 0), 0), gl = -ts.filter((t) => (t.pnl ?? 0) <= 0).reduce((a, t) => a + (t.pnl ?? 0), 0);
  const rs = ts.map(rOf).filter((x): x is number => x !== null), avg = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
  const se = rs.length > 1 && avg !== null ? Math.sqrt(rs.reduce((a, b) => a + (b - avg) ** 2, 0) / (rs.length - 1) / rs.length) : null;
  return { trades: n, wins, win_pct: n ? r2((wins / n) * 100) : null, pnl: r2(pnl), profit_factor: gl > 0 ? r2(gp / gl) : n && gp > 0 ? 99 : null, avg_r: avg === null ? null : r2(avg), r_n: rs.length,
    r_low: avg !== null && se !== null ? r2(avg - 1.96 * se) : null, r_high: avg !== null && se !== null ? r2(avg + 1.96 * se) : null };
}
async function closed(db: D1Database, user: string, days: number): Promise<Row[]> {
  await ensurePaper(db);
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  return (await db.prepare("SELECT id, symbol, side, qty, entry, stop, exit, pnl, source, note, exit_reason, opened_at, closed_at, src, init_stop, qty0, day_closed FROM paper_positions WHERE user = ? AND status = 'closed' AND closed_at >= ? ORDER BY closed_at DESC LIMIT 2000").bind(user, since).all<Row>()).results;
}
/** Results per part of the desk. `verdict` says what the numbers allow: a source is "earning" only on 30+ trades with a positive lower bound. */
export async function sourceStats(db: D1Database, user: string, days = 90) {
  const cfg = await deskConfig(db), ts = await closed(db, user, days), by = new Map<string, Row[]>();
  for (const t of ts) { const k = t.src || sourceOf(t); by.set(k, [...(by.get(k) || []), t]); }
  const order = ["manual", ...SOURCES];
  const rows = order.filter((k) => by.has(k) || k !== "manual").map((k) => { const st = statOf(by.get(k) || []);
    const verdict = st.trades < 30 ? "too few trades to judge" : st.r_low !== null && st.r_low > 0 ? "earning: positive beyond chance" : st.r_high !== null && st.r_high < 0 ? "losing beyond chance" : st.pnl > 0 ? "positive, not yet proven" : "negative, not yet proven";
    return { id: k, label: SOURCE_LABEL[k] || k, off: cfg.sources_off.includes(k), switchable: k !== "manual", ...st, verdict }; });
  return { days, rows, all: statOf(ts), note: "Trade-level results from closed paper trades. R uses the stop the trade started with. A source should run automatically only when it shows 30+ trades with a positive lower bound." };
}
// ---------------------------------------------------------------- journal: tags and review
// Tags sit next to the notes, one setting per user: trade_tags:<user> = { <trade id>: { setup: [...], mistake: [...] } }.
export type TradeTags = { setup: string[]; mistake: string[] };
export type TagMap = Record<string, TradeTags>;
export const TAG_MAX = 6, TAG_LEN = 30;
export const SETUP_SUGGEST = ["breakout", "pullback", "reversal", "news"];
export const MISTAKE_SUGGEST = ["chased", "stop too tight", "moved stop", "too big", "no plan", "revenge trade", "exited early", "none"];
const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} '&+./%-]*$/u;
/** One group of tags as sent by the browser: plain text, lower case, at most 6 of at most 30 characters, no repeats. */
export function cleanTags(v: unknown, group = "tags"): { tags: string[] } | { error: string } {
  if (v === undefined || v === null) return { tags: [] };
  if (!Array.isArray(v)) return { error: `${group}: send a list of tags` };
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") return { error: `${group}: every tag must be text` };
    const t = x.trim().replace(/\s+/g, " ").toLowerCase(); if (!t) continue;
    if (t.length > TAG_LEN) return { error: `${group}: a tag can be at most ${TAG_LEN} characters` };
    if (!TAG_RE.test(t)) return { error: `${group}: tags are plain words (letters, numbers, spaces and ' & + . / % -)` };
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > TAG_MAX) return { error: `${group}: at most ${TAG_MAX} tags` };
  return { tags: out };
}
/** Both groups of one trade. "none" (no mistake) cannot stand next to a real mistake: the real ones win. */
export function cleanTradeTags(b: { setup?: unknown; mistake?: unknown }): TradeTags | { error: string } {
  const s = cleanTags(b.setup, "setup"); if ("error" in s) return s;
  const m = cleanTags(b.mistake, "mistake"); if ("error" in m) return m;
  return { setup: s.tags, mistake: m.tags.length > 1 ? m.tags.filter((t) => t !== "none") : m.tags };
}
const tagsOf = (map: TagMap, id: string): TradeTags => { const t = map[id]; return { setup: Array.isArray(t?.setup) ? t.setup : [], mistake: Array.isArray(t?.mistake) ? t.mistake : [] }; };
async function readTags(db: D1Database, user: string): Promise<TagMap> { try { return (await getSetting<TagMap>(db, `trade_tags:${user}`, {})) || {}; } catch { return {}; } }

const NY_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" });
/** New York date, hour and weekday of a timestamp (seconds). */
export function nyStamp(ts: number) { const p = Object.fromEntries(NY_FMT.formatToParts(new Date(ts * 1000)).map((x) => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24, weekday: p.weekday }; }
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const money = (n: number) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
type Line = { key: string; label: string; trades: number; wins: number; win_pct: number | null; pnl: number; avg_r: number | null; r_n: number };
/** The journal's review: results per setup tag, per mistake tag, per source, per hour and weekday of the entry (New
 *  York), and the three mistakes that cost the most. A trade with two tags counts under both. Pure: same numbers as
 *  statOf everywhere else (R uses the stop the trade started with). */
export function reviewOf(ts: Row[], tags: TagMap) {
  const groups = () => new Map<string, Row[]>(), put = (m: Map<string, Row[]>, k: string, t: Row) => { const a = m.get(k); if (a) a.push(t); else m.set(k, [t]); };
  const bySetup = groups(), byMistake = groups(), bySource = groups(), byHour = groups(), byDay = groups(); let untagged = 0, tagged = 0;
  for (const t of ts) {
    const g = tagsOf(tags, t.id);
    if (!g.setup.length && !g.mistake.length) untagged++; else tagged++;
    for (const s of g.setup) put(bySetup, s, t);
    for (const s of g.mistake) put(byMistake, s, t);
    put(bySource, t.src || sourceOf(t), t);
    const ny = nyStamp(t.opened_at); put(byHour, String(ny.hour).padStart(2, "0"), t); put(byDay, ny.weekday, t);
  }
  const line = (key: string, label: string, rows: Row[]): Line => { const s = statOf(rows); return { key, label, trades: s.trades, wins: s.wins, win_pct: s.win_pct, pnl: s.pnl, avg_r: s.avg_r, r_n: s.r_n }; };
  const lines = (m: Map<string, Row[]>, label: (k: string) => string, sort: (a: Line, b: Line) => number) => [...m.entries()].map(([k, rows]) => line(k, label(k), rows)).sort(sort);
  const byTrades = (a: Line, b: Line) => b.trades - a.trades || a.key.localeCompare(b.key), byKey = (a: Line, b: Line) => a.key.localeCompare(b.key);
  const mistakes = lines(byMistake, (k) => k, byTrades);
  const worst = mistakes.filter((m) => m.key !== "none" && m.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 3).map((m) => ({ tag: m.key, trades: m.trades, pnl: m.pnl, win_pct: m.win_pct, avg_r: m.avg_r,
    text: `"${m.key}": ${m.trades} trade${m.trades === 1 ? "" : "s"} lost ${money(m.pnl)} in total${m.win_pct === null ? "" : ` (${Math.round(m.win_pct)}% won${m.avg_r === null ? "" : `, ${m.avg_r > 0 ? "+" : ""}${m.avg_r}R on average`})`}.` }));
  const used = (m: Map<string, Row[]>, base: string[]) => [...new Set([...[...m.entries()].sort((a, b) => b[1].length - a[1].length).map(([k]) => k), ...base])].slice(0, 40);
  return { trades: ts.length, tagged, untagged, by_setup: lines(bySetup, (k) => k, byTrades), by_mistake: mistakes, by_source: lines(bySource, (k) => SOURCE_LABEL[k] || k, byTrades),
    by_hour: lines(byHour, (k) => `${k}:00`, byKey), by_weekday: lines(byDay, (k) => k, (a, b) => WEEKDAYS.indexOf(a.key) - WEEKDAYS.indexOf(b.key)),
    worst_mistakes: worst, suggestions: { setup: used(bySetup, SETUP_SUGGEST), mistake: [...new Set([...MISTAKE_SUGGEST, ...used(byMistake, [])])].slice(0, 40) },
    note: "A trade with two tags counts under both. Hour and weekday are when the trade was entered, New York time. R uses the stop the trade started with; a trade without a stop has no R." };
}
/** How many trades the journal lists (and can be tagged); the review covers the same ones. */
const LOG_MAX = 500;
export async function tradeLog(db: D1Database, user: string, days = 120) {
  const ts = await closed(db, user, days), shown = ts.slice(0, LOG_MAX);
  let notes: Record<string, string> = {}; try { notes = (await getSetting<Record<string, string>>(db, `trade_notes:${user}`, {})) || {}; } catch { notes = {}; }
  const tags = await readTags(db, user);
  return { days, trades: shown.map((t) => { const r = rOf(t), g = tagsOf(tags, t.id); return { id: t.id, symbol: t.symbol, side: t.side, qty: t.qty0 ?? t.qty, entry: t.entry, exit: t.exit, pnl: t.pnl, r: r === null ? null : r2(r), source: t.src || sourceOf(t), source_label: SOURCE_LABEL[t.src || sourceOf(t)] || t.source,
    plan: (t.note || "").slice(0, 200), exit_reason: t.exit_reason, opened_at: t.opened_at, closed_at: t.closed_at, day: t.day_closed, day_opened: nyStamp(t.opened_at).day, note: notes[t.id] || "", setup: g.setup, mistake: g.mistake }; }), stats: statOf(ts), review: reviewOf(shown, tags) };
}
/** PUT /api/tradelog/tags: replace the tags of one of the user's own trades. Returns the fresh review so the screen matches. */
export async function saveTradeTags(db: D1Database, user: string, b: { id?: unknown; setup?: unknown; mistake?: unknown }): Promise<{ error: string; status?: number } | { ok: true; id: string; setup: string[]; mistake: string[]; review: ReturnType<typeof reviewOf> }> {
  const id = String(b.id || "");
  if (!/^[a-z0-9]{6,40}$/i.test(id)) return { error: "Bad trade id" };
  const clean = cleanTradeTags(b); if ("error" in clean) return clean;
  await ensurePaper(db);
  const own = await db.prepare("SELECT 1 FROM paper_positions WHERE id = ? AND user = ?").bind(id, user).first(); if (!own) return { error: "Trade not found", status: 404 };
  const map = await readTags(db, user);
  if (clean.setup.length || clean.mistake.length) map[id] = clean; else delete map[id];
  await setSetting(db, `trade_tags:${user}`, map);
  return { ok: true, id, setup: clean.setup, mistake: clean.mistake, review: (await tradeLog(db, user)).review };
}
