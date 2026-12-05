// Portfolio-level test: one strategy on several symbols sharing one pot of (paper) money.
// The strategy is run on each symbol by itself; its trades are then replayed in time order under shared capital and a
// limit on how many positions may be open together. A trade is SKIPPED when the portfolio is full or there is not
// enough cash for its stake (less than half of it; between half and a whole stake it is taken with the cash there is),
// and the skips are counted. The result is compared with holding the same symbols in equal
// parts, and the first 70% / last 30% of the period are reported separately for the whole portfolio, because a
// portfolio total can hide a strategy that only worked on one symbol or in one stretch of time.
// How ties are handled: when one position ends and another symbol's trade starts on the same bar, the order inside the
// bar is unknown, so the new trade is treated as arriving first (it needs a free slot of its own). Only a reversal on
// the same symbol frees its own slot. A position still open at the end is closed at the last price so it is counted.
import { STRATEGIES, runStrategy, type Bar, type Def } from "./strategies";

export const PF_MAX_SYMBOLS = 12;
type P = Record<string, number>;
type Dir = "both" | "long" | "short";
export type PfOptions = { params?: P; direction?: Dir; commission_pct?: number; capital?: number; risk_per_trade_pct?: number; max_concurrent?: number };
export type PfTrade = { symbol: string; side: "long" | "short"; entry_time: number; exit_time: number; entry: number; exit: number; pct: number; stake: number; pnl: number; open_at_end: boolean };
export type PfPart = { net_pct: number; hold_pct: number; trades: number; win_rate: number | null; max_dd_pct: number; from: number; to: number };
export type PfSymbol = { symbol: string; bars: number; signals: number; taken: number; skipped: number; pnl: number; contribution_pct: number; win_rate: number | null; alone_net_pct: number; buy_hold_pct: number; now: string };
export type PfResult = {
  id: string; name: string; symbols: string[]; left_out: { symbol: string; why: string }[]; from: number; to: number; capital: number; max_concurrent: number; sizing: string; direction: Dir; commission_pct: number; params: P;
  final_equity: number; pnl: number; net_pct: number; buy_hold_pct: number; max_dd_pct: number; sharpe: number | null; exposure_pct: number; avg_invested_pct: number; min_cash: number;
  signals: number; taken: number; skipped: number; skipped_full: number; skipped_cash: number; win_rate: number | null; profit_factor: number | null;
  in_sample: PfPart; out_sample: PfPart; out_t_stat: number | null; edge_claim: boolean; verdict: string;
  per_symbol: PfSymbol[]; correlation: { symbols: string[]; matrix: (number | null)[][]; average: number | null }; equity: { t: number; e: number; bh: number; dd: number }[]; trades: PfTrade[]; notes: string[];
};

const r2 = (v: number) => Math.round(v * 100) / 100, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const dayOf = (t: number) => Math.floor(t / 86400);
const maxDd = (eq: number[]) => { let pk = eq[0] ?? 1, dd = 0; for (const e of eq) { if (e > pk) pk = e; if (pk > 0) dd = Math.max(dd, (pk - e) / pk); } return r2(dd * 100); };
function pearson(a: number[], b: number[]): number | null {
  const n = a.length; if (n < 20) return null; const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n; let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return saa > 0 && sbb > 0 ? r2(sab / Math.sqrt(saa * sbb)) : null;
}

export function portfolioTest(idOrDef: string | Def, barsBySymbol: Record<string, Bar[]>, o: PfOptions = {}): PfResult {
  const def = typeof idOrDef === "string" ? STRATEGIES.find((s) => s.id === idOrDef) : idOrDef; if (!def) throw new Error("Unknown strategy.");
  const asked = Object.keys(barsBySymbol);
  if (asked.length > PF_MAX_SYMBOLS) throw new Error(`A portfolio test takes at most ${PF_MAX_SYMBOLS} symbols (got ${asked.length}).`);
  const dir: Dir = o.direction ?? "both", feePct = o.commission_pct ?? 0.02, fee = feePct / 100, capital = Math.min(1e9, Math.max(100, Number(o.capital) || 10000));
  const maxC = Math.max(1, Math.min(20, Math.round(Number(o.max_concurrent) || 5))), riskPct = Number(o.risk_per_trade_pct), byRisk = Number.isFinite(riskPct) && riskPct > 0, stakeShare = byRisk ? Math.min(100, riskPct) / 100 : 1 / maxC;
  // ---- 1. the strategy on each symbol by itself
  type Sig = { symbol: string; side: "long" | "short"; entry_time: number; exit_time: number; entry: number; exit: number; pct: number; open_at_end: boolean };
  const left: { symbol: string; why: string }[] = [], runs: { symbol: string; bars: Bar[]; sigs: Sig[]; eq: number[]; net: number; bh: number; now: string }[] = []; let params: P = {};
  for (const symbol of asked) {
    const bars = barsBySymbol[symbol] || [];
    try {
      const r = runStrategy(def, bars, { params: o.params, direction: dir, commission_pct: feePct, full: true }); params = r.params;
      const sigs: Sig[] = r.full!.trades.map((t) => ({ symbol, side: t.side, entry_time: t.entry_time, exit_time: t.exit_time, entry: t.entry, exit: t.exit, pct: t.pct, open_at_end: false }));
      if (r.open) { const last = bars[bars.length - 1], ratio = r.open.side === "long" ? last.close / r.open.entry : (2 * r.open.entry - last.close) / r.open.entry;
        sigs.push({ symbol, side: r.open.side, entry_time: r.open.since, exit_time: last.time, entry: r.open.entry, exit: last.close, pct: r2((ratio * (1 - fee) * (1 - fee) - 1) * 100), open_at_end: true }); }
      runs.push({ symbol, bars, sigs, eq: r.full!.eq, net: r.net_pct, bh: r.buy_hold_pct, now: r.open?.side ?? "flat" });
    } catch (e) { left.push({ symbol, why: String((e as Error).message || e).slice(0, 120) }); }
  }
  if (!runs.length) throw new Error(left.length ? `No symbol could be tested: ${left[0].symbol}: ${left[0].why}` : "No symbols to test.");
  // ---- 2. one clock for all symbols
  const times = [...new Set(runs.flatMap((r) => r.bars.map((b) => b.time)))].sort((a, b) => a - b), T = times.length;
  const entriesAt = new Map<number, Sig[]>(); for (const r of runs) for (const s of r.sigs) { const l = entriesAt.get(s.entry_time); if (l) l.push(s); else entriesAt.set(s.entry_time, [s]); }
  const ptr = runs.map(() => -1), lastClose = runs.map(() => NaN), firstClose = runs.map((r) => r.bars[0].close), idx = new Map(runs.map((r, i) => [r.symbol, i]));
  // ---- 3. replay under shared capital
  let cash = capital, minCash = capital, skippedFull = 0, skippedCash = 0, busy = 0, investedSum = 0;
  const open = new Map<string, { s: Sig; stake: number }>(), done: PfTrade[] = [], eq: number[] = [], bh: number[] = [], skippedBy = new Map<string, number>();
  const closeOut = (symbol: string) => { const p = open.get(symbol); if (!p) return; open.delete(symbol); const pnl = p.stake * Math.max(-1, p.s.pct / 100); cash += p.stake + pnl;
    done.push({ symbol, side: p.s.side, entry_time: p.s.entry_time, exit_time: p.s.exit_time, entry: p.s.entry, exit: p.s.exit, pct: p.s.pct, stake: r2(p.stake), pnl, open_at_end: p.s.open_at_end }); };
  const skip = (s: Sig, full: boolean) => { if (full) skippedFull++; else skippedCash++; skippedBy.set(s.symbol, (skippedBy.get(s.symbol) ?? 0) + 1); };
  for (let k = 0; k < T; k++) {
    const t = times[k];
    runs.forEach((r, i) => { while (ptr[i] + 1 < r.bars.length && r.bars[ptr[i] + 1].time <= t) ptr[i]++; if (ptr[i] >= 0) lastClose[i] = r.bars[ptr[i]].close; });
    for (const s of entriesAt.get(t) ?? []) {
      const prev = open.get(s.symbol); if (prev && prev.s.exit_time <= t) closeOut(s.symbol); // a reversal frees its own slot
      if (open.size >= maxC || open.has(s.symbol)) { skip(s, true); continue; }
      let committed = 0; for (const p of open.values()) committed += p.stake;
      const want = (cash + committed) * stakeShare; // a share of the money the account has made or kept so far
      // Earlier positions were sized when the account was a little bigger or smaller, so the cash left can be a bit
      // under one full stake: the trade is then taken with the cash there is. Under half a stake counts as "cash is short".
      if (!(want > 0) || cash < want * 0.5) { skip(s, false); continue; }
      const stake = Math.min(want, cash);
      cash -= stake; if (cash < minCash) minCash = cash; open.set(s.symbol, { s, stake });
    }
    for (const [symbol, p] of [...open]) if (p.s.exit_time <= t) closeOut(symbol);
    let value = cash, invested = 0;
    for (const [symbol, p] of open) { const c = lastClose[idx.get(symbol)!], ratio = p.s.side === "long" ? c / p.s.entry : Math.max(0, (2 * p.s.entry - c) / p.s.entry); const v = p.stake * (1 - fee) * ratio; value += v; invested += v; }
    if (open.size) busy++; investedSum += value > 0 ? invested / value : 0;
    eq.push(value); bh.push(runs.reduce((sum, _r, i) => sum + (capital / runs.length) * (Number.isNaN(lastClose[i]) ? 1 : lastClose[i] / firstClose[i]), 0));
  }
  for (const symbol of [...open.keys()]) closeOut(symbol); // cannot happen (every exit is on the clock), kept as a guard
  eq[T - 1] = cash;
  // ---- 4. the numbers
  const pnl = done.reduce((s, x) => s + x.pnl, 0), wins = done.filter((x) => x.pnl > 0), gp = wins.reduce((s, x) => s + x.pnl, 0), gl = -done.filter((x) => x.pnl <= 0).reduce((s, x) => s + x.pnl, 0);
  const days = new Map<number, number>(); times.forEach((t, k) => days.set(dayOf(t), eq[k])); const de = [...days.values()], dr = de.slice(1).map((v, i) => (de[i] > 0 ? v / de[i] - 1 : 0));
  const dm = dr.length ? dr.reduce((s, v) => s + v, 0) / dr.length : 0, dsd = dr.length > 1 ? Math.sqrt(dr.reduce((s, v) => s + (v - dm) ** 2, 0) / (dr.length - 1)) : 0;
  const sharpe = dr.length >= 30 && dsd > 0 ? r2((dm / dsd) * Math.sqrt(252)) : null;
  const cut = Math.floor(T * 0.7), cutT = times[cut];
  const partOf = (e: number[], h: number[], tr: PfTrade[], from: number, to: number): PfPart => ({ net_pct: e.length && e[0] > 0 ? r2((e[e.length - 1] / e[0] - 1) * 100) : 0, hold_pct: h.length ? r2((h[h.length - 1] / h[0] - 1) * 100) : 0, trades: tr.length, win_rate: tr.length ? r4(tr.filter((x) => x.pnl > 0).length / tr.length) : null, max_dd_pct: maxDd(e), from, to });
  const outTr = done.filter((x) => x.entry_time > cutT), inS = partOf(eq.slice(0, cut + 1), bh.slice(0, cut + 1), done.filter((x) => x.exit_time <= cutT), times[0], cutT), outS = partOf(eq.slice(cut), bh.slice(cut), outTr, cutT, times[T - 1]);
  const op = outTr.map((x) => x.pct), on = op.length, om = on ? op.reduce((s, v) => s + v, 0) / on : 0, osd = on > 1 ? Math.sqrt(op.reduce((s, v) => s + (v - om) ** 2, 0) / (on - 1)) : 0, outT = on > 1 && osd > 0 ? r2(om / (osd / Math.sqrt(on))) : null;
  const edge = on >= 30 && outS.net_pct > 0 && inS.net_pct > 0 && outT != null && outT >= 2;
  const vsHold = outS.net_pct > outS.hold_pct ? `ahead of simply holding the same symbols in equal parts (${outS.hold_pct}%)` : `behind simply holding the same symbols in equal parts (${outS.hold_pct}%)`;
  const verdict = on < 30 ? `Only ${on} trade${on === 1 ? "" : "s"} in the last 30% of the period: too few to say anything about the portfolio (needs 30 or more).`
    : outS.net_pct <= 0 ? `The portfolio did not make money in the most recent 30% (${outS.net_pct}%), whatever the whole-period total says. Do not treat this as an edge.`
    : inS.net_pct <= 0 ? `The portfolio made money in the most recent 30% only (${outS.net_pct}%) after losing in the first 70% (${inS.net_pct}%): more likely a phase than an edge.`
    : !edge ? `Positive in both parts, but the average trade in the last 30% is ${outT ?? "an unmeasurable number of"} standard errors from zero, which is inside sampling error. Not evidence of an edge.`
    : `Positive in both parts (${inS.net_pct}% then ${outS.net_pct}%), and the average trade in the last 30% is ${outT} standard errors above zero; in that part it was ${vsHold}. The settings were not re-chosen along the way, so run the Walk-forward test before trusting it.`;
  const per_symbol: PfSymbol[] = runs.map((r) => { const mine = done.filter((x) => x.symbol === r.symbol), p = mine.reduce((s, x) => s + x.pnl, 0);
    return { symbol: r.symbol, bars: r.bars.length, signals: r.sigs.length, taken: mine.length, skipped: skippedBy.get(r.symbol) ?? 0, pnl: r2(p), contribution_pct: r2((p / capital) * 100), win_rate: mine.length ? r4(mine.filter((x) => x.pnl > 0).length / mine.length) : null, alone_net_pct: r.net, buy_hold_pct: r.bh, now: r.now }; });
  // Correlation of the symbols' own strategy results, day by day (each symbol tested alone with the whole account).
  const daily = runs.map((r) => { const m = new Map<number, number>(); r.bars.forEach((b, i) => m.set(dayOf(b.time), r.eq[i])); const ks = [...m.keys()], out = new Map<number, number>(); for (let i = 1; i < ks.length; i++) { const a = m.get(ks[i - 1])!, b = m.get(ks[i])!; out.set(ks[i], a > 0 ? b / a - 1 : 0); } return out; });
  const matrix = runs.map((_a, i) => runs.map((_b, j) => { if (i === j) return 1; const xa: number[] = [], xb: number[] = []; for (const [d, v] of daily[i]) { const w = daily[j].get(d); if (w !== undefined) { xa.push(v); xb.push(w); } } return pearson(xa, xb); }));
  const offs = matrix.flatMap((row, i) => row.filter((v, j): v is number => j > i && v != null));
  const every = Math.max(1, Math.ceil(T / 300)); let pk = eq[0]; const ddv = eq.map((e) => { if (e > pk) pk = e; return pk > 0 ? (e / pk - 1) * 100 : 0; });
  const signals = runs.reduce((s, r) => s + r.sigs.length, 0);
  return { id: def.id, name: def.name, symbols: runs.map((r) => r.symbol), left_out: left, from: times[0], to: times[T - 1], capital, max_concurrent: maxC, direction: dir, commission_pct: feePct, params,
    sizing: byRisk ? `${r2(stakeShare * 100)}% of the account in each trade` : `equal slices: one ${maxC === 1 ? "whole" : `1/${maxC}`} of the account in each trade`,
    final_equity: r2(cash), pnl: r2(pnl), net_pct: r2((cash / capital - 1) * 100), buy_hold_pct: r2((bh[T - 1] / capital - 1) * 100), max_dd_pct: maxDd(eq), sharpe, exposure_pct: r2((busy / T) * 100), avg_invested_pct: r2((investedSum / T) * 100), min_cash: r2(minCash),
    signals, taken: done.length, skipped: skippedFull + skippedCash, skipped_full: skippedFull, skipped_cash: skippedCash, win_rate: done.length ? r4(wins.length / done.length) : null, profit_factor: gl > 0 ? r2(gp / gl) : gp > 0 ? 99 : null,
    in_sample: inS, out_sample: outS, out_t_stat: outT, edge_claim: edge, verdict, per_symbol, correlation: { symbols: runs.map((r) => r.symbol), matrix, average: offs.length ? r2(offs.reduce((s, v) => s + v, 0) / offs.length) : null },
    equity: times.map((t, k) => ({ t, e: r4(eq[k] / capital), bh: r4(bh[k] / capital), dd: r2(ddv[k]) })).filter((_, k) => k % every === 0 || k === T - 1), trades: done.slice(-300).map((x) => ({ ...x, pnl: r2(x.pnl) })),
    notes: [
      "These strategies have no fixed stop, so the whole stake of a trade is what is at risk; a loss on one trade is limited to its stake.",
      "The Sharpe-like ratio is the average daily change of the account divided by its day-to-day swing, scaled to a 252-day year, with no risk-free rate taken off.",
      ...(left.length ? [`Left out: ${left.map((l) => `${l.symbol} (${l.why})`).join("; ")}.`] : []),
    ] };
}
