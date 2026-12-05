// Technical-analysis primitives shared by the desk. One implementation each, so two screens cannot compute the
// "same" number differently.
export type OHLC = { high: number; low: number; close: number };
/** True range of bar i (needs the previous close). */
export const trueRange = (bars: OHLC[], i: number) => Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
/** Wilder ATR(n) at the last bar, or null with fewer than n + 2 bars. */
export function wilderAtr(bars: OHLC[], n = 14): number | null {
  if (bars.length < n + 2) return null; let a: number | null = null;
  for (let i = 1; i < bars.length; i++) { const tr = trueRange(bars, i); a = a === null ? tr : (a * (n - 1) + tr) / n; }
  return a;
}
