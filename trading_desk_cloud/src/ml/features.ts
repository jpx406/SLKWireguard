// ML engine, part 1: features and labels. Everything here is causal: a feature at bar i uses bars 0..i only,
// and a label at bar i looks only at bars i+1..i+H. The same function builds training rows and the live row,
// so training and inference cannot drift apart.
export type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };

export const FEATURES = [
  "ret1", "ret3", "ret5", "ret10", "ret20", "rsi14", "atr_pct", "ema9_dist", "ema20_dist", "ema50_dist", "ema20_slope", "bb_pos", "vol_ratio",
  "range_pos20", "range_pos60", "body", "upper_wick", "lower_wick", "rv_ratio", "macd_hist", "gap", "streak", "mkt_ret5", "mkt_ret20", "rel_strength20", "mkt_trend",
] as const;
export const FEATURE_HELP: Record<string, string> = {
  ret1: "return over 1 bar", ret3: "return over 3 bars", ret5: "return over 5 bars", ret10: "return over 10 bars", ret20: "return over 20 bars", rsi14: "RSI(14)", atr_pct: "average true range as % of price (volatility)",
  ema9_dist: "distance from EMA 9, in ATRs", ema20_dist: "distance from EMA 20, in ATRs", ema50_dist: "distance from EMA 50, in ATRs", ema20_slope: "slope of EMA 20", bb_pos: "position inside the Bollinger bands",
  vol_ratio: "volume against its 20-bar average", range_pos20: "position inside the 20-bar range", range_pos60: "position inside the 60-bar range", body: "candle body against its range", upper_wick: "upper wick against the range",
  lower_wick: "lower wick against the range", rv_ratio: "5-bar against 20-bar volatility", macd_hist: "MACD histogram, in ATRs", gap: "opening gap, in ATRs", streak: "run of up or down closes",
  mkt_ret5: "market (SPY or BTC) return over 5 bars", mkt_ret20: "market return over 20 bars", rel_strength20: "20-bar return against the market", mkt_trend: "market distance from its EMA 20",
};
export const WARMUP = 61;
export const CLASSES = ["DOWN", "FLAT", "UP"] as const;

const ema = (v: number[], n: number) => { const k = 2 / (n + 1), out = new Array<number>(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = i ? v[i] * k + e * (1 - k) : v[0]; out[i] = e; } return out; };
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : Number.isFinite(x) ? x : 0);

export type Row = { i: number; time: number; x: number[]; atr_pct: number; close: number };

/** One feature row per bar from WARMUP on. `market` is the benchmark's bars (SPY, or BTC-USD for crypto), matched by time. */
export function featureRows(bars: Bar[], market?: Bar[] | null): Row[] {
  const n = bars.length; if (n <= WARMUP) return [];
  const c = bars.map((b) => b.close), e9 = ema(c, 9), e20 = ema(c, 20), e50 = ema(c, 50), e12 = ema(c, 12), e26 = ema(c, 26);
  const macd = c.map((_, i) => e12[i] - e26[i]), sig = ema(macd, 9);
  const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - c[i - 1]), Math.abs(b.low - c[i - 1])) : b.high - b.low));
  const atr = new Array<number>(n); { let a = tr[0]; for (let i = 0; i < n; i++) { a = i < 14 ? (a * i + tr[i]) / (i + 1) : (a * 13 + tr[i]) / 14; atr[i] = a; } }
  const rsi = new Array<number>(n).fill(50); { let g = 0, l = 0; for (let i = 1; i < n; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0); if (i <= 14) { g += up / 14; l += dn / 14; } else { g = (g * 13 + up) / 14; l = (l * 13 + dn) / 14; } rsi[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
  const r1 = c.map((v, i) => (i ? Math.log(v / c[i - 1]) : 0));
  // Market context, aligned on time (the latest market bar at or before this bar).
  let mk: { t: number[]; c: number[]; e20: number[]; atr: number[] } | null = null;
  if (market && market.length > WARMUP) { const mc = market.map((b) => b.close); const mtr = market.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - mc[i - 1]), Math.abs(b.low - mc[i - 1])) : b.high - b.low)); const ma = ema(mtr, 14); mk = { t: market.map((b) => b.time), c: mc, e20: ema(mc, 20), atr: ma }; }
  const out: Row[] = []; let j = 0;
  for (let i = WARMUP - 1; i < n; i++) {
    const b = bars[i], A = atr[i] || b.close * 0.01, ret = (k: number) => clamp(c[i] / c[i - k] - 1, -0.5, 0.5);
    let s = 0, s2 = 0, vs = 0, hi20 = -Infinity, lo20 = Infinity, hi60 = -Infinity, lo60 = Infinity, q5 = 0, q20 = 0;
    for (let k = i - 19; k <= i; k++) { s += c[k]; s2 += c[k] * c[k]; vs += bars[k].volume; if (bars[k].high > hi20) hi20 = bars[k].high; if (bars[k].low < lo20) lo20 = bars[k].low; q20 += r1[k] * r1[k]; if (k > i - 5) q5 += r1[k] * r1[k]; }
    for (let k = i - 59; k <= i; k++) { if (bars[k].high > hi60) hi60 = bars[k].high; if (bars[k].low < lo60) lo60 = bars[k].low; }
    const sma = s / 20, sd = Math.sqrt(Math.max(s2 / 20 - sma * sma, 0)) || A, range = b.high - b.low || A * 0.1;
    let streak = 0; for (let k = i; k > i - 6 && k > 0; k--) { const up = c[k] > c[k - 1]; if (k === i) streak = up ? 1 : -1; else if ((streak > 0) === up) streak += up ? 1 : -1; else break; }
    let m5 = 0, m20 = 0, mt = 0;
    if (mk) { while (j + 1 < mk.t.length && mk.t[j + 1] <= b.time) j++; if (j >= 20 && mk.t[j] <= b.time) { m5 = clamp(mk.c[j] / mk.c[j - 5] - 1, -0.5, 0.5); m20 = clamp(mk.c[j] / mk.c[j - 20] - 1, -0.5, 0.5); mt = clamp((mk.c[j] - mk.e20[j]) / (mk.atr[j] || mk.c[j] * 0.01), -8, 8); } }
    const r20 = ret(20);
    out.push({ i, time: b.time, close: b.close, atr_pct: A / b.close, x: [
      ret(1), ret(3), ret(5), ret(10), r20, rsi[i] / 100 - 0.5, clamp(A / b.close, 0, 0.3),
      clamp((c[i] - e9[i]) / A, -8, 8), clamp((c[i] - e20[i]) / A, -8, 8), clamp((c[i] - e50[i]) / A, -12, 12), clamp((e20[i] - e20[i - 5]) / A, -6, 6), clamp((c[i] - sma) / (2 * sd), -3, 3),
      clamp(Math.log((b.volume + 1) / (vs / 20 + 1)), -3, 3), clamp((c[i] - lo20) / (hi20 - lo20 || A), 0, 1) - 0.5, clamp((c[i] - lo60) / (hi60 - lo60 || A), 0, 1) - 0.5,
      clamp((b.close - b.open) / range, -1, 1), clamp((b.high - Math.max(b.open, b.close)) / range, 0, 1), clamp((Math.min(b.open, b.close) - b.low) / range, 0, 1),
      clamp(Math.sqrt(q5 / 5) / (Math.sqrt(q20 / 20) || 1e-6), 0, 4), clamp((macd[i] - sig[i]) / A, -4, 4), clamp((b.open - c[i - 1]) / A, -6, 6), streak / 5,
      m5, m20, mk ? clamp(r20 - m20, -0.5, 0.5) : 0, mt,
    ] });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ swing features
// The swing model holds for up to 20 sessions, so it also reads what a swing trader reads: the long trend (200-day
// average, the 50/200 regime, the 52-week range), momentum over 3 and 6 months, the volatility regime, trend strength
// (ADX), who is in control of the volume, and the market's own longer state. Same rule as above: bar i uses bars 0..i.
export const SWING_EXTRA = [
  "ret60", "ret120", "sma200_dist", "sma50_200", "hi252_dist", "lo252_dist", "atr_rank120", "adx14", "up_vol20", "dd60", "ema50_slope20", "bb_width_rank",
  "mkt_ret60", "rel_strength60", "mkt_rv20", "mkt_dd60",
] as const;
export const SWING_FEATURES: string[] = [...FEATURES, ...SWING_EXTRA];
export const SWING_WARMUP = 252;
Object.assign(FEATURE_HELP, {
  ret60: "return over 60 sessions (about 3 months)", ret120: "return over 120 sessions (about 6 months)", sma200_dist: "distance from the 200-day average", sma50_200: "50-day average against the 200-day (trend regime)",
  hi252_dist: "distance below the 52-week high", lo252_dist: "distance above the 52-week low", atr_rank120: "today's volatility ranked against the last 120 sessions", adx14: "trend strength, ADX(14)",
  up_vol20: "share of 20-day volume traded on up days", dd60: "drawdown from the 60-day closing high, in ATRs", ema50_slope20: "slope of EMA 50 over 20 sessions", bb_width_rank: "Bollinger band width ranked against the last 120 sessions (squeeze)",
  mkt_ret60: "market return over 60 sessions", rel_strength60: "60-session return against the market", mkt_rv20: "market 20-day realized volatility", mkt_dd60: "market drawdown from its 60-day high",
});
/** Feature rows for the swing model: the common features plus SWING_EXTRA, from bar SWING_WARMUP - 1 on. */
export function swingRows(bars: Bar[], market?: Bar[] | null): Row[] {
  const n = bars.length; if (n <= SWING_WARMUP) return [];
  const base = featureRows(bars, market), c = bars.map((b) => b.close), e50 = ema(c, 50);
  const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - c[i - 1]), Math.abs(b.low - c[i - 1])) : b.high - b.low));
  const atr = new Array<number>(n); { let a = tr[0]; for (let i = 0; i < n; i++) { a = i < 14 ? (a * i + tr[i]) / (i + 1) : (a * 13 + tr[i]) / 14; atr[i] = a; } }
  // ADX(14), Wilder's smoothing.
  const adx = new Array<number>(n).fill(0); { let sp = 0, sm = 0, st = 0, ax = 0;
    for (let i = 1; i < n; i++) { const up = bars[i].high - bars[i - 1].high, dn = bars[i - 1].low - bars[i].low, pdm = up > dn && up > 0 ? up : 0, mdm = dn > up && dn > 0 ? dn : 0;
      if (i <= 14) { sp += pdm; sm += mdm; st += tr[i]; } else { sp = sp - sp / 14 + pdm; sm = sm - sm / 14 + mdm; st = st - st / 14 + tr[i]; }
      const pdi = st ? sp / st : 0, mdi = st ? sm / st : 0, dx = pdi + mdi ? Math.abs(pdi - mdi) / (pdi + mdi) : 0; ax = i <= 28 ? (ax * (i - 1) + dx) / i : (ax * 13 + dx) / 14; adx[i] = ax; } }
  const pre = new Array<number>(n + 1).fill(0); for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + c[i];
  const sma = (i: number, k: number) => (pre[i + 1] - pre[i + 1 - k]) / k;
  const width = new Array<number>(n).fill(0); for (let i = 19; i < n; i++) { const m = sma(i, 20); let q = 0; for (let k = i - 19; k <= i; k++) q += (c[k] - m) ** 2; width[i] = m ? (4 * Math.sqrt(q / 20)) / m : 0; }
  const rank = (v: number[], i: number, k: number) => { let below = 0; for (let j = i - k + 1; j <= i; j++) if (v[j] < v[i]) below++; return below / (k - 1) - 0.5; };
  const atrPct = atr.map((a, i) => a / c[i]);
  let mk: { t: number[]; c: number[] } | null = null; if (market && market.length > SWING_WARMUP) mk = { t: market.map((b) => b.time), c: market.map((b) => b.close) };
  const out: Row[] = []; let j = 0;
  for (const r of base) {
    const i = r.i; if (i < SWING_WARMUP - 1) continue;
    const A = atr[i] || c[i] * 0.01, s200 = sma(i, 200), s50 = sma(i, 50);
    let hi = -Infinity, lo = Infinity; for (let k = i - 251; k <= i; k++) { if (bars[k].high > hi) hi = bars[k].high; if (bars[k].low < lo) lo = bars[k].low; }
    let hc60 = -Infinity; for (let k = i - 59; k <= i; k++) if (c[k] > hc60) hc60 = c[k];
    let uv = 0, tv = 0; for (let k = i - 19; k <= i; k++) { tv += bars[k].volume; if (c[k] > c[k - 1]) uv += bars[k].volume; }
    let m60 = 0, mrv = 0, mdd = 0;
    if (mk) { while (j + 1 < mk.t.length && mk.t[j + 1] <= bars[i].time) j++;
      if (j >= 60 && mk.t[j] <= bars[i].time) { m60 = clamp(mk.c[j] / mk.c[j - 60] - 1, -1, 1); let q = 0, mh = -Infinity; for (let k = j - 19; k <= j; k++) { const d = Math.log(mk.c[k] / mk.c[k - 1]); q += d * d; } for (let k = j - 59; k <= j; k++) if (mk.c[k] > mh) mh = mk.c[k]; mrv = clamp(Math.sqrt(q / 20) * Math.sqrt(252), 0, 2); mdd = clamp(mk.c[j] / mh - 1, -1, 0); } }
    const r60 = clamp(c[i] / c[i - 60] - 1, -1, 1);
    out.push({ ...r, x: [...r.x,
      r60, clamp(c[i] / c[i - 120] - 1, -1, 2), clamp(c[i] / s200 - 1, -1, 1), clamp(s50 / s200 - 1, -1, 1), clamp(c[i] / hi - 1, -1, 0), clamp(c[i] / lo - 1, 0, 3),
      rank(atrPct, i, 120), clamp(adx[i], 0, 1), tv ? uv / tv - 0.5 : 0, clamp((c[i] - hc60) / A, -20, 0), clamp((e50[i] - e50[i - 20]) / A, -12, 12), rank(width, i, 120),
      m60, mk ? clamp(r60 - m60, -1, 1) : 0, mrv, mdd,
    ] });
  }
  return out;
}

export type LabelSpec = { horizon: number; atr_mult: number; min_pct: number };
/** Triple-barrier label: UP (2) if price reaches +t before -t within `horizon` bars, DOWN (0) for the reverse, FLAT (1) otherwise.
 *  t = max(min_pct, atr_mult × ATR%), so a "move" means the same thing for a quiet stock and a wild one.
 *  A bar that touches both barriers is FLAT: its order cannot be known from one bar. Returns null when the future is not there yet. */
export function labelAt(bars: Bar[], i: number, atr_pct: number, s: LabelSpec): { y: 0 | 1 | 2; fwd: number; thr: number } | null {
  if (i + s.horizon >= bars.length) return null;
  const p = bars[i].close, thr = Math.max(s.min_pct, s.atr_mult * atr_pct), up = p * (1 + thr), dn = p * (1 - thr);
  let y: 0 | 1 | 2 = 1;
  for (let k = i + 1; k <= i + s.horizon; k++) { const hu = bars[k].high >= up, hd = bars[k].low <= dn; if (hu && hd) break; if (hu) { y = 2; break; } if (hd) { y = 0; break; } }
  return { y, fwd: bars[i + s.horizon].close / p - 1, thr };
}

/** Features of one candle signal, for the signal filter. Directional features are flipped for bearish signals, so
 *  "positive" always means "with the signal"; the wicks swap; then come the signal's own features:
 *    sig_strength   the detector's 1-3 strength            sig_pattern   which pattern (index into the model's list)
 *    sig_side       +1 bullish, -1 bearish                 sig_stop_atr  the pattern's own stop distance, in bar ATRs
 *    sig_hour       New York time of day (0-1)             sig_htf_trend price against the 20-EMA of the higher timeframe
 *    sig_day_trend  price against the 20-EMA of daily closes               (3 chart bars = 15 minutes on a 5-minute chart)
 *    sig_rvol       volume of the pattern's bars against the 20 bars before it
 *    sig_context    +1 a reversal after the opposite trend, 0 sideways, -1 against the trend it formed in
 *  The list below IS the model's contract: a stored model with a different list must be retrained, not used. */
export const SIGNAL_EXTRA = ["sig_strength", "sig_pattern", "sig_side", "sig_stop_atr", "sig_hour", "sig_htf_trend", "sig_day_trend", "sig_rvol", "sig_context"] as const;
export const SIGNAL_FEATURES: string[] = [...FEATURES, ...SIGNAL_EXTRA];
/** True when a stored model was trained on exactly the feature list the code builds today. */
export const sameFeatures = (stored: unknown, current: readonly string[]) => Array.isArray(stored) && stored.length === current.length && stored.every((f, i) => f === current[i]);
Object.assign(FEATURE_HELP, { sig_strength: "signal strength from the pattern detector (1 to 3)", sig_pattern: "which candle pattern", sig_side: "bullish or bearish signal", sig_stop_atr: "how far the pattern's own stop is, in ATRs",
  sig_hour: "time of day in New York", sig_htf_trend: "price against the 20-EMA of the higher timeframe (15-minute bars on a 5-minute chart), in the signal's direction", sig_day_trend: "price against the 20-EMA of daily closes, in the signal's direction",
  sig_rvol: "volume of the pattern's bars against the 20 bars before", sig_context: "whether the signal is a reversal after the opposite trend" });
export type SignalHit = { dir: string; strength: number; pattern: string; span?: number; bars?: number; trend?: string };
export type SignalCtx = { htf: number[]; day: number[] };
/** Higher-timeframe context for every bar of a chart, causal: `htf[i]` is the 20-EMA of the closes of the COMPLETED
 *  3-bar blocks before bar i (15-minute bars on a 5-minute chart); `day[i]` is the 20-EMA of the closes of the
 *  completed days before bar i, over the last 20 of them at most, so any history of 21 days or more gives the same
 *  value live as in training. NaN until 5 blocks / 5 days exist. */
export function signalContext(bars: Bar[]): SignalCtx {
  const n = bars.length, htf = new Array<number>(n).fill(NaN), day = new Array<number>(n).fill(NaN); if (n < 3) return { htf, day };
  let step = Infinity; for (let i = 1; i < Math.min(n, 50); i++) step = Math.min(step, bars[i].time - bars[i - 1].time); step = Math.max(step, 60);
  const k = 2 / 21, days: number[] = []; let blk = -1, blkClose = 0, e = NaN, nb = 0, d = -1, dClose = 0, de = NaN;
  for (let i = 0; i < n; i++) {
    const b = bars[i], bi = Math.floor(b.time / (3 * step)), di = Math.floor(b.time / 86400);
    if (bi !== blk) { if (blk >= 0) { e = Number.isNaN(e) ? blkClose : blkClose * k + e * (1 - k); nb++; } blk = bi; }
    if (di !== d) { if (d >= 0) { days.push(dClose); if (days.length > 20) days.shift(); de = days[0]; for (let q = 1; q < days.length; q++) de = days[q] * k + de * (1 - k); } d = di; }
    blkClose = b.close; dClose = b.close;
    if (nb >= 5) htf[i] = e; if (days.length >= 5 && step < 86400) day[i] = de;
  }
  return { htf, day };
}
const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
/** New York time of day as a fraction of 24 hours. */
export function nyDayFraction(time: number): number { const p = nyHour.formatToParts(new Date(time * 1000)); let h = 0, m = 0; for (const x of p) { if (x.type === "hour") h = Number(x.value) % 24; if (x.type === "minute") m = Number(x.value); } return (h * 60 + m) / 1440; }
const UNSIGNED = new Set([6, 12, 16, 17, 18]); // atr_pct, vol_ratio, wicks, rv_ratio
/** The feature vector of one signal. `row` is the signal bar's row from featureRows(bars), `ctx` is signalContext(bars).
 *  Training (engine.filterSamples) and live grading (engine.gradeSignal) both call exactly this. */
export function signalVector(row: Row, hit: SignalHit, patterns: string[], bars: Bar[], ctx: SignalCtx): number[] {
  const d = hit.dir === "bullish" ? 1 : -1, v = row.x.map((val, f) => (UNSIGNED.has(f) ? val : val * d));
  if (d < 0) { const t = v[16]; v[16] = v[17]; v[17] = t; }
  const i = row.i, c = row.close, A = row.atr_pct * c || c * 0.01, span = Math.max(1, Math.min(10, Math.round(hit.span ?? hit.bars ?? 1)));
  let lo = Infinity, hi = -Infinity, pv = 0, np = 0, bv = 0, nv = 0;
  for (let q = Math.max(0, i - span + 1); q <= i; q++) { if (bars[q].low < lo) lo = bars[q].low; if (bars[q].high > hi) hi = bars[q].high; pv += bars[q].volume; np++; }
  for (let q = Math.max(0, i - span - 19); q <= i - span; q++) { bv += bars[q].volume; nv++; }
  const pad = (hi - lo) * 0.1, stopDist = d > 0 ? c - (lo - pad) : hi + pad - c; // the same stop the autopilot and the backtest draw
  const t = hit.trend === "uptrend" ? 1 : hit.trend === "downtrend" ? -1 : 0;
  v.push(hit.strength, patterns.indexOf(hit.pattern), d, clamp(stopDist / A, 0, 10), nyDayFraction(row.time),
    Number.isNaN(ctx.htf[i]) ? 0 : clamp((c - ctx.htf[i]) / A, -8, 8) * d, Number.isNaN(ctx.day[i]) ? 0 : clamp((c / ctx.day[i] - 1) * 10, -3, 3) * d,
    nv && np ? clamp(Math.log((pv / np + 1) / (bv / nv + 1)), -3, 3) : 0, -t * d || 0);
  return v;
}
