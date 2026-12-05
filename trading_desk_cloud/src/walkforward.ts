// Walk-forward test: the honest version of "optimise, then test". The history is cut into rolling folds. In each fold
// the settings are chosen on the fold's first part only (the best net result from a small grid), and those settings are
// then run on the fold's unseen last part. Only the unseen parts are stitched together and judged.
// No look-ahead: a fold's numbers are computed from bars up to the end of that fold's test window and nothing later.
// What is simplified: at the start of each test window the strategy is already "warm" (it has been running on the
// training bars with the chosen settings, so a position opened there is carried in), and switching settings between
// folds costs nothing. Trades are counted out of sample when they were ENTERED inside the test window.
import { STRATEGIES, runStrategy, type Bar, type Def, type ParamDef, type Trade } from "./strategies";

/** The most runStrategy calls one walk-forward request may make (a Worker request has a small CPU budget). */
export const WF_MAX_CALLS = 150;
export const WF_MIN_OOS_TRADES = 30;
export const WF_MIN_POSITIVE_FOLDS = 0.6;
export const WF_MIN_EFFICIENCY = 0.5;
/** The out-of-sample growth per bar must be this many standard errors above zero, or the result is within sampling error. */
export const WF_MIN_T = 2;

type P = Record<string, number>;
type Dir = "both" | "long" | "short";
export type WfOptions = { direction?: Dir; commission_pct?: number; folds?: number; train_share?: number; grid?: Record<string, number[]>; max_calls?: number };
export type WfFold = {
  fold: number; train_from: number; train_to: number; test_from: number; test_to: number; train_bars: number; test_bars: number; params: P; tested: number;
  in_sample: { trades: number; net_pct: number; win_rate: number | null }; out_sample: { trades: number; net_pct: number; win_rate: number | null; buy_hold_pct: number };
};
export type WfCheck = { key: string; ok: boolean; text: string };
export type WfResult = {
  id: string; name: string; bars: number; from: number; to: number; direction: Dir; commission_pct: number; folds_asked: number; folds: WfFold[]; train_bars: number; test_bars: number; train_share: number;
  grid: { size: number; calls: number; max_calls: number; varied: string[]; held: string[]; note: string };
  oos: { from: number; to: number; bars: number; trades: number; net_pct: number; win_rate: number | null; profit_factor: number | null; max_dd_pct: number; avg_trade_pct: number | null; t_stat: number | null; trade_t_stat: number | null; annual_pct: number | null; buy_hold_pct: number; positive_folds: number; positive_share: number };
  in_sample: { net_pct_avg: number; annual_pct: number | null; trades: number };
  efficiency: number | null; equity: { t: number; e: number; bh: number; dd: number; f: number }[];
  checks: WfCheck[]; holds_up: boolean; verdict: string; notes: string[];
};

const r2 = (v: number) => Math.round(v * 100) / 100, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const YEAR = 365.25 * 86400;
const snap = (d: ParamDef, v: number) => { const s = d.step > 0 ? d.step : 1, x = Math.min(d.max, Math.max(d.min, Math.round((v - d.min) / s) * s + d.min)); return Math.round(x * 1e6) / 1e6; };
/** Up to three values for one setting: the default first, then about half of it and about one and a half times it, kept inside the allowed range. */
export function paramValues(d: ParamDef): number[] { return [...new Set([snap(d, d.def), snap(d, d.def * 0.5), snap(d, d.def * 1.5)])]; }

/** The parameter sets tried in every fold. The default settings are always the first one. Never more than `budget` sets. */
export function buildGrid(params: ParamDef[], budget: number, custom?: Record<string, number[]>): { sets: P[]; varied: string[]; held: string[]; note: string } {
  if (!(budget >= 1)) throw new Error("Too many folds for the limit on strategy runs per request. Use fewer folds.");
  const defaults: P = Object.fromEntries(params.map((d) => [d.key, snap(d, d.def)]));
  const valuesOf = (d: ParamDef): number[] => {
    const c = custom?.[d.key]; if (!Array.isArray(c)) return paramValues(d);
    return [...new Set([snap(d, d.def), ...c.map(Number).filter((v) => Number.isFinite(v)).map((v) => snap(d, v))])];
  };
  if (custom && Object.keys(custom).length) {
    // An explicit grid is run as asked or refused: it is never silently cut down.
    const lists = params.map((d) => (d.key in custom ? valuesOf(d) : [defaults[d.key]])), size = lists.reduce((s, l) => s * l.length, 1);
    if (size > budget) throw new Error(`This grid has ${size} combinations per fold, more than the ${budget} this request can afford (the limit is ${WF_MAX_CALLS} strategy runs per request). Use fewer values or fewer folds.`);
    let sets: P[] = [{}]; params.forEach((d, k) => { sets = sets.flatMap((s) => lists[k].map((v) => ({ ...s, [d.key]: v }))); });
    const varied = params.filter((d, k) => lists[k].length > 1).map((d) => d.label), held = params.filter((d, k) => lists[k].length === 1).map((d) => d.label);
    return { sets, varied, held, note: `Your grid: ${size} combination${size === 1 ? "" : "s"} per fold, the standard settings included.` };
  }
  // Automatic grid: every combination of the first settings while it fits the budget ...
  let sets: P[] = [{ ...defaults }]; const varied: string[] = [], partly: string[] = [], held: string[] = [];
  let k = 0;
  for (; k < params.length; k++) { const vals = paramValues(params[k]); if (sets.length * vals.length > budget) break; if (vals.length > 1) varied.push(params[k].label); const d = params[k]; sets = sets.flatMap((s) => vals.map((v) => ({ ...s, [d.key]: v }))); }
  // ... then the remaining settings one at a time (the others at their defaults) while there is room.
  for (; k < params.length; k++) {
    const d = params[k], extra = paramValues(d).slice(1); let added = 0;
    for (const v of extra) { if (sets.length >= budget) break; sets.push({ ...defaults, [d.key]: v }); added++; }
    if (added) partly.push(d.label); else if (extra.length) held.push(d.label);
  }
  const note = !params.length ? "This strategy has no settings: each fold simply tests it on bars it has not seen."
    : `${sets.length} combination${sets.length === 1 ? "" : "s"} per fold (the standard settings, about half and about one and a half times each value)${partly.length ? `; ${partly.join(", ")} varied one at a time` : ""}${held.length ? `; ${held.join(", ")} kept at the standard value to stay within the limit of ${WF_MAX_CALLS} strategy runs per request` : ""}.`;
  return { sets, varied: [...varied, ...partly], held, note };
}

/** Where the folds start and end (bar indices). Test windows follow one another without gaps and end at the last bar. */
export function foldLayout(n: number, folds: number, trainShare: number): { folds: number; train: number; test: number } | null {
  for (let f = Math.max(2, Math.min(10, Math.round(folds))); f >= 2; f--) {
    const test = Math.floor((n * (1 - trainShare)) / (1 + (f - 1) * (1 - trainShare))), train = n - f * test;
    if (test >= 20 && train >= 60) return { folds: f, train, test };
  }
  return null;
}

const winRate = (t: Trade[]) => (t.length ? r4(t.filter((x) => x.pct > 0).length / t.length) : null);
const annual = (factor: number, years: number, compound: boolean) => (!(years > 0) ? null : factor <= 0 ? -100 : compound ? (Math.pow(factor, 1 / years) - 1) * 100 : ((factor - 1) / years) * 100);

export function walkForward(idOrDef: string | Def, bars: Bar[], o: WfOptions = {}): WfResult {
  const def = typeof idOrDef === "string" ? STRATEGIES.find((s) => s.id === idOrDef) : idOrDef; if (!def) throw new Error("Unknown strategy.");
  const dir: Dir = o.direction ?? "both", fee = o.commission_pct ?? 0.02, asked = Math.max(2, Math.min(10, Math.round(o.folds ?? 5))), share = Math.min(0.9, Math.max(0.5, o.train_share ?? 0.7));
  const maxCalls = Math.max(4, Math.min(WF_MAX_CALLS, Math.round(o.max_calls ?? WF_MAX_CALLS)));
  const lay = foldLayout(bars.length, asked, share);
  if (!lay) throw new Error(`Not enough price history for a walk-forward test: ${bars.length} bars, and even two folds need about 130.`);
  const g = buildGrid(def.params, Math.floor(maxCalls / lay.folds) - 1, o.grid);
  const folds: WfFold[] = [], eqAll: number[] = [], bhAll: number[] = [], tAll: number[] = [], fAll: number[] = [], oosTrades: Trade[] = [];
  let calls = 0, e = 1, isFactor = 1, isYears = 0, isTrades = 0, isNetSum = 0;
  const bh0 = bars[lay.train - 1].close;
  for (let f = 0; f < lay.folds; f++) {
    const start = f * lay.test, trainEnd = start + lay.train, testEnd = trainEnd + lay.test, train = bars.slice(start, trainEnd);
    // 1. choose the settings on the training bars only
    let best: P = g.sets[0], bestNet = -Infinity, bestRes: { trades: number; net_pct: number; win_rate: number | null } = { trades: 0, net_pct: 0, win_rate: null }, tested = 0;
    for (const set of g.sets) {
      if (calls >= maxCalls - (lay.folds - f)) break; // always keep one run per remaining fold for its test
      let r; try { r = runStrategy(def, train, { params: set, direction: dir, commission_pct: fee }); } catch { calls++; continue; }
      calls++; tested++;
      if (r.net_pct > bestNet) { bestNet = r.net_pct; best = r.params; bestRes = { trades: r.trades, net_pct: r.net_pct, win_rate: r.win_rate }; }
    }
    // 2. run them on the training bars plus the unseen bars, and keep only what happens in the unseen part
    const slice = bars.slice(start, testEnd), run = runStrategy(def, slice, { params: best, direction: dir, commission_pct: fee, full: true }); calls++;
    const eq = run.full!.eq, cut = lay.train, base = eq[cut - 1] || 1, t0 = slice[cut].time, tr = run.full!.trades.filter((t) => t.entry_time >= t0);
    for (let k = cut; k < slice.length; k++) { eqAll.push(e * (eq[k] / base)); bhAll.push(slice[k].close / bh0); tAll.push(slice[k].time); fAll.push(f + 1); }
    const foldNet = (eq[slice.length - 1] / base - 1) * 100; e *= eq[slice.length - 1] / base; oosTrades.push(...tr);
    isFactor *= Math.max(0, 1 + bestRes.net_pct / 100); isYears += (train[train.length - 1].time - train[0].time) / YEAR; isTrades += bestRes.trades; isNetSum += bestRes.net_pct;
    folds.push({ fold: f + 1, train_from: train[0].time, train_to: train[train.length - 1].time, test_from: t0, test_to: slice[slice.length - 1].time, train_bars: train.length, test_bars: slice.length - cut, params: best, tested,
      in_sample: bestRes, out_sample: { trades: tr.length, net_pct: r2(foldNet), win_rate: winRate(tr), buy_hold_pct: r2((slice[slice.length - 1].close / slice[cut - 1].close - 1) * 100) } });
  }
  // ---- the stitched out-of-sample record
  let pk = 1, mdd = 0; const dd = eqAll.map((v) => { if (v > pk) pk = v; const d = (v / pk - 1) * 100; if (d < mdd) mdd = d; return d; });
  const pcts = oosTrades.map((t) => t.pct), n = pcts.length, mean = n ? pcts.reduce((s, v) => s + v, 0) / n : 0, sd = n > 1 ? Math.sqrt(pcts.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;
  const tradeT = n > 1 && sd > 0 ? r2(mean / (sd / Math.sqrt(n))) : null;
  // Sampling error is measured on the bar-by-bar changes of the stitched account (many more observations than trades,
  // and it does not punish a trend follower for having a few big winners among many small losses).
  const rets = eqAll.map((v, i) => (i ? v / eqAll[i - 1] - 1 : v - 1)).filter((v) => Number.isFinite(v)), rn = rets.length, rm = rn ? rets.reduce((s, v) => s + v, 0) / rn : 0, rsd = rn > 1 ? Math.sqrt(rets.reduce((s, v) => s + (v - rm) ** 2, 0) / (rn - 1)) : 0;
  const tStat = rn > 20 && rsd > 0 ? r2(rm / (rsd / Math.sqrt(rn))) : null;
  const gp = pcts.filter((v) => v > 0).reduce((s, v) => s + v, 0), gl = -pcts.filter((v) => v <= 0).reduce((s, v) => s + v, 0);
  const oosFrom = bars[lay.train].time, oosTo = bars[bars.length - 1].time, oosYears = (oosTo - bars[lay.train - 1].time) / YEAR, compound = Math.min(oosYears, isYears) >= 1;
  const oosAnn = annual(e, oosYears, compound), isAnn = annual(isFactor, isYears, compound), netPct = (e - 1) * 100;
  const positive = folds.filter((x) => x.out_sample.net_pct > 0).length, posShare = positive / folds.length;
  const eff = oosAnn != null && isAnn != null && isAnn > 0 ? r2(oosAnn / isAnn) : null;
  // ---- the verdict
  const checks: WfCheck[] = [
    { key: "trades", ok: n >= WF_MIN_OOS_TRADES, text: n >= WF_MIN_OOS_TRADES ? `${n} out-of-sample trades` : `only ${n} out-of-sample trade${n === 1 ? "" : "s"} (needs ${WF_MIN_OOS_TRADES} or more)` },
    { key: "net", ok: netPct > 0, text: netPct > 0 ? `the stitched out-of-sample result is positive (+${r2(netPct)}%)` : `the stitched out-of-sample result is not positive (${r2(netPct)}%)` },
    { key: "folds", ok: posShare >= WF_MIN_POSITIVE_FOLDS, text: `${positive} of ${folds.length} folds made money out of sample${posShare >= WF_MIN_POSITIVE_FOLDS ? "" : ` (needs at least ${Math.round(WF_MIN_POSITIVE_FOLDS * 100)}%)`}` },
    { key: "efficiency", ok: isAnn == null || oosAnn == null ? false : isAnn <= 0 ? oosAnn > 0 : oosAnn >= WF_MIN_EFFICIENCY * isAnn,
      text: eff == null ? (isAnn != null && isAnn <= 0 ? "even the chosen settings did not make money in sample, so there is no in-sample rate to compare with" : "the in-sample and out-of-sample rates could not be compared")
        : eff >= WF_MIN_EFFICIENCY ? `out of sample it earned ${Math.round(eff * 100)}% of the in-sample yearly rate` : `out of sample it earned ${eff < 0 ? "none" : `only ${Math.round(eff * 100)}%`} of the in-sample yearly rate (needs at least ${Math.round(WF_MIN_EFFICIENCY * 100)}%)` },
    { key: "sampling", ok: tStat != null && tStat >= WF_MIN_T, text: tStat == null ? "sampling error could not be measured (the account did not move out of sample)" : tStat >= WF_MIN_T ? `the out-of-sample growth per bar is ${tStat} standard errors above zero` : tStat <= 0 ? `the out-of-sample growth per bar is not above zero (${tStat} standard errors)` : `the out-of-sample growth per bar is only ${tStat} standard errors above zero, which is inside sampling error (needs ${WF_MIN_T} or more)` },
  ];
  const failed = checks.filter((c) => !c.ok), holds = !failed.length;
  const verdict = holds ? `Holds up out of sample: ${checks.map((c) => c.text).join("; ")}. This is evidence, not a guarantee: it is one symbol and one stretch of history.`
    : `Does not hold up: ${failed.map((c) => c.text).join("; ")}. Do not treat this as an edge.`;
  const notes = [
    "Each fold picks its settings on the training bars only and is judged on the bars after them. Out-of-sample trades are the ones entered in a test window; a position opened at the end of training is carried into the test window, and one still open at the end of a window is valued at the last close.",
    ...(compound ? [] : ["The history is shorter than a year, so yearly rates are simple multiples of a short period: read them as a comparison between the two parts, not as a forecast."]),
    ...(lay.folds < asked ? [`Only ${lay.folds} folds fit in ${bars.length} bars (asked for ${asked}).`] : []),
  ];
  const every = Math.max(1, Math.ceil(eqAll.length / 300));
  const equity = eqAll.map((v, i) => ({ t: tAll[i], e: r4(v), bh: r4(bhAll[i]), dd: r2(dd[i]), f: fAll[i] })).filter((_, i) => i % every === 0 || i === eqAll.length - 1);
  return { id: def.id, name: def.name, bars: bars.length, from: bars[0].time, to: oosTo, direction: dir, commission_pct: fee, folds_asked: asked, folds, train_bars: lay.train, test_bars: lay.test, train_share: share,
    grid: { size: g.sets.length, calls, max_calls: maxCalls, varied: g.varied, held: g.held, note: g.note },
    oos: { from: oosFrom, to: oosTo, bars: eqAll.length, trades: n, net_pct: r2(netPct), win_rate: winRate(oosTrades), profit_factor: gl > 0 ? r2(gp / gl) : gp > 0 ? 99 : null, max_dd_pct: r2(-mdd), avg_trade_pct: n ? r2(mean) : null, t_stat: tStat, trade_t_stat: tradeT, annual_pct: oosAnn == null ? null : r2(oosAnn),
      buy_hold_pct: r2((bars[bars.length - 1].close / bh0 - 1) * 100), positive_folds: positive, positive_share: r4(posShare) },
    in_sample: { net_pct_avg: r2(isNetSum / folds.length), annual_pct: isAnn == null ? null : r2(isAnn), trades: isTrades },
    efficiency: eff, equity, checks, holds_up: holds, verdict, notes };
}
