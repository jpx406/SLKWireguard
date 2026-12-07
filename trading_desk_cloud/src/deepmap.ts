// Deep Analysis rating -> what the desk may do. A rating is the portfolio manager's view; an order needs more:
//   · "Sell" / "Underweight" means get out of (or stay out of) longs. It is NOT an instruction to short.
//   · A short needs the trader's action to say "Short" AND the manager's text not to say cash / avoid / stay out.
//   · A long needs the manager's rating (Buy / Overweight) and the trader's action (Buy) to agree.
//   · "35-40% of a normal position" becomes a size multiplier.
// Pure, so the stored notes can be replayed in tests.
export type DeepDecision = { action: "long" | "short" | "none"; flatten_longs: boolean; block_longs: boolean; size_mult: number; why: string };

const CASH = /\b(stay(ing)? in cash|remain in cash|hold cash|in cash|avoid(ing)? (new )?(entry|entries|the stock|exposure|initiating|a position)|avoid entry|do not (enter|initiate|buy|short)|don'?t (enter|initiate|short)|no (new )?position|stay(ing)? (out|flat|on the sidelines)|sidelines|stand aside|wait for|not (a )?short)\b/i;
const STAGED = /(\d{1,3})\s*(?:%\s*)?(?:(?:-|–|—|to)\s*(\d{1,3})\s*)?%\s*(?:of\s+)?(?:a\s+|the\s+)?(?:normal|full|usual|standard|typical|regular)/i;

export function stagedSize(text: string): number {
  const m = STAGED.exec(text || ""); if (!m) return 1;
  const a = Number(m[1]), b = m[2] ? Number(m[2]) : a, v = (a + b) / 2 / 100;
  return v > 0 && v <= 1 ? Math.round(v * 1000) / 1000 : 1;
}
export function deepDecision(x: { rating?: string | null; trader_action?: string | null; text?: string | null }): DeepDecision {
  const rating = String(x.rating || "").trim().toLowerCase(), trader = String(x.trader_action || "").trim().toLowerCase(), text = String(x.text || "");
  const size_mult = stagedSize(text), cash = CASH.test(text);
  if (rating === "sell" || rating === "underweight") {
    const short = /^short|sell short/.test(trader) && !cash;
    return { action: short ? "short" : "none", flatten_longs: true, block_longs: true, size_mult,
      why: short ? "Rated " + x.rating + " and the trader's action is Short: a short is allowed." : `Rated ${x.rating}${cash ? " with the manager saying cash / avoid" : `, trader action "${x.trader_action || "none"}"`}: no new longs and existing longs are closed. It is not a short.` };
  }
  if (rating === "buy" || rating === "overweight") {
    if (cash) return { action: "none", flatten_longs: false, block_longs: true, size_mult, why: `Rated ${x.rating} but the text says cash / avoid / wait: no order.` };
    if (trader !== "buy") return { action: "none", flatten_longs: false, block_longs: false, size_mult, why: `The manager rated it ${x.rating} but the trader's action is "${x.trader_action || "none"}": they must agree before any order.` };
    return { action: "long", flatten_longs: false, block_longs: false, size_mult, why: `Manager (${x.rating}) and trader (Buy) agree${size_mult < 1 ? `, at ${Math.round(size_mult * 100)}% of a normal position` : ""}.` };
  }
  return { action: "none", flatten_longs: false, block_longs: false, size_mult, why: rating ? "Rated Hold: no order." : "No readable rating: no order." };
}

// ---- The decision log TradingAgents keeps (memory/log.py): entries separated by an HTML comment, each starting with a
// tag line "[date | TICKER | rating | pending]" (or the returns once settled).
const ENTRY_SEP = "\n\n<!-- ENTRY_END -->\n\n";
type MemEntry = { key: string; date: string; pending: boolean; raw: string };
function memEntries(text: string): MemEntry[] {
  const out: MemEntry[] = [];
  for (const raw0 of String(text || "").split(/\s*<!-- ENTRY_END -->\s*/)) {
    const raw = raw0.trim(); if (!raw) continue;
    const tag = raw.split("\n")[0].trim(); if (!tag.startsWith("[") || !tag.endsWith("]")) continue;
    const f = tag.slice(1, -1).split("|").map((x) => x.trim()); if (f.length < 3) continue;
    out.push({ key: `${f[0]}|${f[1]}`, date: f[0], pending: f[f.length - 1] === "pending", raw });
  }
  return out;
}
/** Merge two copies of the decision log. Several runs start from the same copy and each returns its own; taking the
 *  last one would drop what the others learned. One entry per (date, ticker); a settled entry beats a pending one. */
export function mergeMemory(stored: string, incoming: string): string {
  const by = new Map<string, MemEntry>();
  for (const e of [...memEntries(stored), ...memEntries(incoming)]) { const cur = by.get(e.key); if (!cur || (cur.pending && !e.pending) || (cur.pending === e.pending && e.raw.length > cur.raw.length)) by.set(e.key, e); }
  const all = [...by.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return all.length ? all.map((e) => e.raw).join(ENTRY_SEP) + ENTRY_SEP : "";
}
/** The rating TradingAgents itself printed in the report header ("- Rating: Buy"). The desk trusts this line over the
 *  summary the sandbox agent writes afterwards. */
export function reportRating(text: string): string | null {
  const m = /^\s*-\s*Rating:\s*\**\s*(Buy|Overweight|Hold|Underweight|Sell)\b/im.exec(String(text || ""));
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : null;
}

// ---- The swing gate: what happens to one swing pick of a scan. Pure, so every branch is unit-tested.
export type GateVerdict = { state: "none" | "running" | "done"; action: "long" | "short" | "none"; mult: number; rating: string | null; why: string };
export type GateDecision = { decision: "approved" | "redflag" | "ml" | "debate" | "no-analysis"; why: string; mult: number };
/** The red-flag check can only stop a long; the swing model can only stop a pick (and only a proven model does: see
 *  ml/engine.ts swingCheck); the debate, when it is required, must be finished, agree with the side and carry weight. */
export function swingGate(x: { symbol: string; long: boolean; flag?: { veto: boolean; text: string } | null; ml?: { veto: boolean; text: string } | null; debate: boolean; verdict?: GateVerdict | null }): GateDecision {
  if (x.flag?.veto && x.long) return { decision: "redflag", why: x.flag.text, mult: 0 };
  if (x.ml?.veto) return { decision: "ml", why: x.ml.text, mult: 0 };
  if (!x.debate) return { decision: "approved", why: [x.flag?.text, x.ml?.text].filter(Boolean).join("; ") || "no debate required", mult: 1 };
  const v = x.verdict;
  if (!v || v.state === "none") return { decision: "no-analysis", why: v?.why || `no Deep Analysis for ${x.symbol} (the scan had more swing picks than the limit per scan, or the run failed)`, mult: 0 };
  if (v.state === "running") return { decision: "no-analysis", why: `the Deep Analysis for ${x.symbol} did not finish in time`, mult: 0 };
  if (v.action === (x.long ? "long" : "short") && v.mult > 0) return { decision: "approved", why: v.why, mult: Math.min(1, v.mult) };
  return { decision: "debate", why: `Deep Analysis does not agree on ${x.symbol}: ${v.why}`, mult: 0 };
}
