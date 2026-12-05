"use strict";
/* TV Strategies: the 23 classic rule-based strategies, laid out like a strategy tester: a price chart with the
   trades marked on it, then Overview, Performance, Trades analysis, List of trades, All strategies and Auto trade. */

state.strat = { catalog: null, rank: null, sel: "supertrend", res: null, symbol: null, interval: "1d", dir: "both", fee: 0.02, params: {}, busy: false, tab: "overview", chart: null, series: null, bars: null, barsKey: "", autos: [] };
const stPct = (v, plus = true) => (v == null ? "—" : `${plus && v > 0 ? "+" : ""}${Number(v).toFixed(2)}%`);
const stCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "dim");
const stDate = (t, iv) => { const d = new Date(t * 1000); return iv === "1d" ? d.toISOString().slice(0, 10) : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); };
const stQuery = () => `symbol=${encodeURIComponent(state.strat.symbol)}&interval=${state.strat.interval}&dir=${state.strat.dir}&fee=${state.strat.fee}`;
const ST_DAYS = { "5m": 59, "15m": 59, "60m": 700, "1d": 1500 };

async function loadStrat(what = "all") {
  const S = state.strat;
  if (!S.symbol) S.symbol = state.symbol || "SPY";
  $("#stratSym").value = S.symbol;
  try {
    if (!S.catalog || what === "all") await stratCatalog();
    S.busy = true; if (!S.res) renderStrat();
    const jobs = [api(`/api/strategies/run?${stQuery()}&id=${S.sel}&p=${encodeURIComponent(JSON.stringify(S.params[S.sel] || {}))}`)];
    if (what === "all") { jobs.push(api(`/api/strategies/rank?${stQuery()}`), api("/api/tvauto").catch(() => [])); stratLoadPromoted(); }
    const key = `${S.symbol}|${S.interval}`; if (S.barsKey !== key) jobs.push(api(`/api/candles/${encodeURIComponent(S.symbol)}?interval=${S.interval}&days=${ST_DAYS[S.interval]}`).then((b) => { S.bars = b.candles || b; S.barsKey = key; }));
    const [res, rank, autos] = await Promise.all(jobs);
    S.res = res; if (rank && rank.rows) S.rank = rank; if (Array.isArray(autos)) S.autos = autos;
  } catch (e) { S.busy = false; stratDispose(); $("#strat").innerHTML = ""; $("#strat").append(el("div", "msg err", e.message)); return; }
  S.busy = false; renderStrat();
}
/** The 23 built-ins plus this user's converted Pine strategies that are ready to run. */
async function stratCatalog() {
  const S = state.strat, d = await api("/api/strategies");
  S.custom = d.custom || [];
  S.catalog = [...d.strategies, ...S.custom.filter((c) => c.status === "ready" || c.status === "verified").map((c) => ({ id: c.strategy_id, name: c.name, kind: "Converted", how: c.how || "Converted from a Pine strategy.", adapted: null, params: c.params || [], converted: true, verified: c.status === "verified", verify: c.verify, differences: c.differences || [], script: c.script }))];
  if (!S.catalog.some((c) => c.id === S.sel)) S.sel = "supertrend";
}
function stratDispose() { const S = state.strat; if (S.chart) { try { S.chart.remove(); } catch { /* gone */ } S.chart = null; S.series = null; } }

/* ---- price chart with the trades on it */
function stratChart(box, r) {
  const S = state.strat; stratDispose();
  if (!window.LightweightCharts || !Array.isArray(S.bars) || !S.bars.length) { box.append(el("div", "dim small", "No price bars to draw.")); return; }
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  S.chart = LightweightCharts.createChart(box, { autoSize: true, layout: { background: { color: "transparent" }, textColor: css("--dim"), fontSize: 11 }, grid: { vertLines: { color: css("--grid") || css("--line") }, horzLines: { color: css("--grid") || css("--line") } },
    rightPriceScale: { borderColor: css("--line") }, timeScale: { borderColor: css("--line"), timeVisible: S.interval !== "1d", secondsVisible: false }, crosshair: { mode: 0 } });
  S.series = S.chart.addCandlestickSeries({ upColor: css("--up"), downColor: css("--down"), borderVisible: false, wickUpColor: css("--up"), wickDownColor: css("--down") });
  const seen = new Set(), data = S.bars.filter((b) => b.open != null && !seen.has(b.time) && seen.add(b.time)).map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  S.series.setData(data);
  // Snap each trade to the bar it happened on (the chart's bars and the tester's may differ by a bar at the edges).
  const times = data.map((d) => d.time), snap = (t) => { let lo = 0, hi = times.length - 1; if (!times.length || t < times[0] || t > times[hi] + (times[hi] - times[Math.max(0, hi - 1)] || 0)) return null; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (times[m] <= t) lo = m; else hi = m - 1; } return times[lo]; };
  const marks = [];
  for (const t of r.list) {
    const long = t.side === "long", te = snap(t.entry_time), tx = snap(t.exit_time);
    if (te != null) marks.push({ time: te, position: long ? "belowBar" : "aboveBar", color: css(long ? "--up" : "--down"), shape: long ? "arrowUp" : "arrowDown", text: long ? "Long" : "Short" });
    if (tx != null && t.reason !== "reverse") marks.push({ time: tx, position: long ? "aboveBar" : "belowBar", color: css("--dim"), shape: "circle", text: `${t.pct > 0 ? "+" : ""}${t.pct}%` });
  }
  // The position that is still open has no exit yet: mark where it started.
  if (r.open) { const to = snap(r.open.since), long = r.open.side === "long"; if (to != null && !marks.some((m) => m.time === to && m.shape !== "circle")) marks.push({ time: to, position: long ? "belowBar" : "aboveBar", color: css(long ? "--up" : "--down"), shape: long ? "arrowUp" : "arrowDown", text: long ? "Long" : "Short" }); }
  S.series.setMarkers(marks.sort((a, b) => a.time - b.time));
  if (data.length > 320) S.chart.timeScale().setVisibleLogicalRange({ from: data.length - 320, to: data.length + 4 });
}

/* ---- small SVG graphs */
function stGraph(W, H, label) { const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "bd-bars st-g", role: "img" }); g.setAttribute("aria-label", label); return g; }
/* `o` (optional, used by the Walk-forward and Portfolio tabs): what = name in the description, hold = name of the dashed line,
   cut = false hides the "last 30%" marker, marks = [{ i, label }] extra vertical markers (fold starts). */
function stratEquity(r, o = {}) {
  const pts = r.equity, W = 720, H = 250, pad = 60, top = 10, eqH = 150, ddTop = 178, ddH = 46; if (pts.length < 2) return el("div", "dim small", "Not enough bars.");
  const all = pts.flatMap((p) => [p.e, p.bh]), lo = Math.min(...all), hi = Math.max(...all), x = (i) => pad + (i / (pts.length - 1)) * (W - pad - 8), y = (v) => top + eqH - ((v - lo) / (hi - lo || 1)) * eqH;
  const g = stGraph(W, H, `${o.what || "Account growth"}: strategy ${stPct(r.net_pct)}, ${o.hold || "buy and hold"} ${stPct(r.buy_hold_pct)}; largest drawdown ${stPct(-r.max_dd_pct, false)}`);
  svg("line", { x1: pad, x2: W - 8, y1: y(1), y2: y(1), stroke: cssv("--line"), "stroke-dasharray": "4 3" }, g);
  svg("polygon", { points: `${x(0)},${y(Math.max(lo, Math.min(1, hi)))} ${pts.map((p, i) => `${x(i)},${y(p.e)}`).join(" ")} ${x(pts.length - 1)},${y(Math.max(lo, Math.min(1, hi)))}`, fill: cssv("--accent"), opacity: 0.12 }, g);
  svg("polyline", { points: pts.map((p, i) => `${x(i)},${y(p.bh)}`).join(" "), fill: "none", stroke: cssv("--dim"), "stroke-width": 1.5, "stroke-dasharray": "5 3" }, g);
  svg("polyline", { points: pts.map((p, i) => `${x(i)},${y(p.e)}`).join(" "), fill: "none", stroke: cssv("--accent"), "stroke-width": 2 }, g);
  if (o.cut !== false) { const cut = Math.floor(pts.length * 0.7); svg("line", { x1: x(cut), x2: x(cut), y1: top, y2: ddTop + ddH, stroke: cssv("--warn") || "#b45309", "stroke-dasharray": "2 3" }, g);
    svg("text", { x: x(cut) + 4, y: top + 10, class: "bd-val" }, g).textContent = "last 30% →"; }
  for (const mk of o.marks || []) { svg("line", { x1: x(mk.i), x2: x(mk.i), y1: top, y2: ddTop + ddH, stroke: cssv("--warn") || "#b45309", "stroke-dasharray": "2 3" }, g); svg("text", { x: x(mk.i) + 3, y: top + 10, class: "bd-val" }, g).textContent = mk.label; }
  for (const [v, lab] of [[hi, stPct((hi - 1) * 100)], [lo, stPct((lo - 1) * 100)]]) svg("text", { x: pad - 4, y: y(v) + 4, class: "bd-val", "text-anchor": "end" }, g).textContent = lab;
  // Drawdown (underwater) strip
  const mdd = Math.min(...pts.map((p) => p.dd), -0.01), yd = (v) => ddTop + (v / mdd) * ddH;
  svg("polygon", { points: `${x(0)},${ddTop} ${pts.map((p, i) => `${x(i)},${yd(p.dd)}`).join(" ")} ${x(pts.length - 1)},${ddTop}`, fill: cssv("--down"), opacity: 0.35 }, g);
  svg("text", { x: pad - 4, y: ddTop + 4, class: "bd-val", "text-anchor": "end" }, g).textContent = "0%"; svg("text", { x: pad - 4, y: ddTop + ddH, class: "bd-val", "text-anchor": "end" }, g).textContent = `${mdd.toFixed(0)}%`;
  svg("text", { x: pad + 4, y: ddTop + ddH - 4, class: "bd-val" }, g).textContent = "drawdown";
  svg("text", { x: pad, y: H - 4, class: "bd-val" }, g).textContent = `${stDate(r.from, r.interval)} → ${stDate(r.to, r.interval)}`;
  svg("text", { x: W - 8, y: H - 4, class: "bd-val", "text-anchor": "end" }, g).textContent = `— strategy   - - ${o.hold || "buy & hold"}`;
  return g;
}
function stratBars(values, labels, title, fmtV = (v) => stPct(v)) {
  const W = 720, H = 170, pad = 60, n = values.length; if (!n) return el("div", "dim small", "Nothing to show yet.");
  const hi = Math.max(0, ...values), lo = Math.min(0, ...values), y = (v) => 12 + (H - 44) * (1 - (v - lo) / (hi - lo || 1)), bw = (W - pad - 8) / n, g = stGraph(W, H, title);
  svg("line", { x1: pad, x2: W - 8, y1: y(0), y2: y(0), stroke: cssv("--line") }, g);
  values.forEach((v, i) => { const bwid = Math.min(Math.max(bw * 0.76, 1), 46), r = svg("rect", { x: pad + i * bw + (bw - bwid) / 2, y: Math.min(y(v), y(0)), width: bwid, height: Math.max(Math.abs(y(v) - y(0)), 1), rx: 1.5, fill: cssv(v >= 0 ? "--up" : "--down") }, g); svg("title", {}, r).textContent = `${labels[i]}: ${fmtV(v)}`; });
  svg("text", { x: pad - 4, y: y(hi) + 4, class: "bd-val", "text-anchor": "end" }, g).textContent = fmtV(hi); svg("text", { x: pad - 4, y: y(lo) + 4, class: "bd-val", "text-anchor": "end" }, g).textContent = fmtV(lo);
  svg("text", { x: pad, y: H - 6, class: "bd-val" }, g).textContent = labels[0]; svg("text", { x: W - 8, y: H - 6, class: "bd-val", "text-anchor": "end" }, g).textContent = labels[n - 1];
  return g;
}
function stratVerdict(r) {
  return r.trades < 20 ? `Only ${r.trades} trades: too few to say anything.` : r.in_sample.net_pct > 0 && r.out_sample.net_pct > 0 && r.net_pct > r.buy_hold_pct ? "Profitable in both parts of the history and ahead of buy & hold. Worth watching, not a guarantee."
    : r.in_sample.net_pct > 0 && r.out_sample.net_pct > 0 ? "Profitable in both parts of the history, but simply holding the symbol did better." : r.out_sample.net_pct > 0 ? "Made money in the recent part only: it may be a phase rather than an edge."
    : r.net_pct > 0 ? "Made money overall but lost in the most recent 30%: what worked earlier has not been working lately." : "Lost money on this symbol and bar size with these settings.";
}

/* ---- tabs */
function stratOverview(box, r) {
  const k = el("div", "st-kpis"), tile = (label, value, cls = "", sub = "", title = "") => { const b = el("div", "st-kpi"); b.title = title; b.append(el("span", "small dim", label), el("b", `mono ${cls}`, String(value))); if (sub) b.append(el("span", "tiny dim", sub)); return b; };
  k.append(tile("Total P&L", stPct(r.net_pct), stCls(r.net_pct), `buy & hold ${stPct(r.buy_hold_pct)}`, "Growth of the account over the whole period, after commission"), tile("Max drawdown", stPct(-r.max_dd_pct, false), "down", "", "Largest fall from a peak of the account"),
    tile("Total trades", r.trades, "", `${r.long.trades} long · ${r.short.trades} short`), tile("Profitable trades", r.win_rate == null ? "—" : `${(r.win_rate * 100).toFixed(1)}%`, "", `${r.perf.all.winners} of ${r.trades}`),
    tile("Profit factor", r.profit_factor ?? "—", r.profit_factor > 1 ? "up" : r.profit_factor != null ? "down" : "", "", "Money won divided by money lost. Above 1 is profitable"));
  box.append(k, stratEquity(r));
  const split = el("p", "small"); split.append(el("b", null, "First 70%: "), el("span", stCls(r.in_sample.net_pct), stPct(r.in_sample.net_pct)), ` in ${r.in_sample.trades} trades · `, el("b", null, "last 30%: "), el("span", stCls(r.out_sample.net_pct), stPct(r.out_sample.net_pct)), ` in ${r.out_sample.trades} trades. ${stratVerdict(r)}`);
  box.append(split, el("p", "small dim", `${r.bars.toLocaleString()} bars · commission ${r.commission_pct}% per side · in the market ${Math.round(r.exposure_pct)}% of the time · ${r.open ? `currently ${r.open.side} from ${fmt(r.open.entry)} since ${stDate(r.open.since, r.interval)}` : "currently flat"}.`));
}
function stratPerformance(box, r) {
  const P = r.perf, f = (v, pct = true) => (v == null ? "—" : pct ? stPct(v) : String(v)), row = (label, key, pct = true, color = false, title = "") => { const tr = el("tr"); const h = td(label, "sym"); h.title = title; tr.append(h, ...["all", "long", "short"].map((s) => td(key === "win_rate" ? (P[s].win_rate == null ? "—" : `${(P[s].win_rate * 100).toFixed(1)}%`) : f(P[s][key], pct), `num ${color ? stCls(P[s][key]) : ""}`))); return tr; };
  const rows = [row("Net profit (sum of trades)", "net_pct", true, true), row("Gross profit", "gross_profit", true, true), row("Gross loss", "gross_loss", true, true), row("Profit factor", "profit_factor", false, false, "Gross profit divided by gross loss"), row("Total closed trades", "trades", false),
    row("Winning trades", "winners", false), row("Losing trades", "losers", false), row("Percent profitable", "win_rate"), row("Average trade", "avg_trade", true, true), row("Average winning trade", "avg_win", true, true), row("Average losing trade", "avg_loss", true, true),
    row("Ratio average win / average loss", "payoff", false), row("Largest winning trade", "largest_win", true, true), row("Largest losing trade", "largest_loss", true, true), row("Average bars in a trade", "avg_bars", false), row("Longest losing streak", "max_losing_streak", false)];
  const w = el("div", "bd-table-wrap"); w.append(table(["", "All", "Long", "Short"], rows)); box.append(w);
  box.append(el("p", "small dim", `Compounded account result: ${stPct(r.net_pct)} (max drawdown ${stPct(-r.max_dd_pct, false)}); buy & hold ${stPct(r.buy_hold_pct)}. Trade figures are per trade, in percent of the money in that trade.`));
}
function stratAnalysis(box, r) {
  box.append(el("h4", null, r.interval === "1d" ? "Result by month" : "Result by day"), stratBars(r.periods.map((p) => p.pct), r.periods.map((p) => p.label), "Result per period"));
  box.append(el("h4", null, "Each trade in order (latest 120)"), stratBars(r.sequence, r.sequence.map((_, i) => `trade ${r.trades - r.sequence.length + i + 1}`), "Result of each trade"));
  box.append(el("h4", null, "How trade results are spread"), stratBars(r.hist.map((h) => h.n), r.hist.map((h) => `${h.from}% to ${h.to}%`), "Number of trades per result range", (v) => String(Math.round(v))));
  const hb = box.lastChild; [...hb.querySelectorAll("rect")].forEach((rc, i) => rc.setAttribute("fill", cssv(r.hist[i].to <= 0 ? "--down" : r.hist[i].from >= 0 ? "--up" : "--dim")));
  const a = r.perf.all; if (a.trades) box.append(el("p", "small dim", `Winners average ${stPct(a.avg_win)}, losers ${stPct(a.avg_loss)}. With ${(a.win_rate * 100).toFixed(0)}% winners the strategy needs winners at least ${(((1 - a.win_rate) / (a.win_rate || 1e-9))).toFixed(2)} times the size of losers to break even; they are ${a.payoff ?? "—"} times.`));
}
function stratTrades(box, r) {
  const tl = r.list.slice().reverse().slice(0, 200).map((t, i) => { const tr = el("tr"); tr.append(td(r.trades - i, "num dim"), td(t.side, t.side === "long" ? "up" : "down"), td(stDate(t.entry_time, r.interval), "small"), td(fmt(t.entry), "num"), td(stDate(t.exit_time, r.interval), "small"), td(fmt(t.exit), "num"), td(stPct(t.pct), `num ${stCls(t.pct)}`), td(t.bars, "num dim"), td(t.reason === "reverse" ? "opposite signal" : t.reason, "small dim")); return tr; });
  if (!tl.length) { box.append(el("div", "dim small", "No closed trades.")); return; }
  const tw = el("div", "bd-table-wrap st-scroll"); tw.append(table(["#", "Side", "Entry", "Price", "Exit", "Price", "Result", "Bars", "Closed by"], tl)); box.append(tw);
}
function stratAll(box) {
  const S = state.strat, rows = S.rank?.rows || [];
  box.append(el("p", "small dim", S.rank ? `All ${rows.length} built-in strategies on ${S.rank.symbol} with their standard settings, best first by the last 30% of the history (the part most like "now"). Buy & hold: ${stPct(S.rank.buy_hold_pct)}. Click one to test it.` : "Testing all of them…"));
  const trs = rows.map((x) => { const tr = el("tr"); if (x.id === S.sel) tr.classList.add("st-on"); tr.tabIndex = 0; tr.setAttribute("role", "button"); const nm = td(x.name, "sym"); nm.append(el("div", "dim tiny", x.kind));
    tr.append(nm, td(stPct(x.out_net_pct), `num ${stCls(x.out_net_pct)}`), td(stPct(x.net_pct), `num ${stCls(x.net_pct)}`), td(x.profit_factor ?? "—", "num dim"), td(stPct(-x.max_dd_pct, false), "num dim"), td(x.trades, "num dim"), td(x.position, `small ${x.position === "long" ? "up" : x.position === "short" ? "down" : "dim"}`));
    const pick = () => { S.sel = x.id; S.tab = "overview"; loadStrat("one"); }; tr.onclick = pick; tr.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } }; return tr; });
  const w = el("div", "bd-table-wrap"); w.append(table(["Strategy", "Last 30%", "Whole period", "Profit factor", "Max drawdown", "Trades", "Now"], trs)); box.append(w);
}
/* ---- Walk-forward: settings chosen on one stretch of history, judged on the next; only the unseen stretches count. */
const stTile = (label, value, cls = "", sub = "", title = "") => { const b = el("div", "st-kpi"); b.title = title; b.append(el("span", "small dim", label), el("b", `mono ${cls}`, String(value))); if (sub) b.append(el("span", "tiny dim", sub)); return b; };
const stWfKey = () => { const S = state.strat; return `${S.symbol}|${S.interval}|${S.sel}|${S.dir}|${S.fee}`; };
async function stratWfLoad() {
  const S = state.strat, key = stWfKey(); S.wf = { key, busy: true }; renderStrat();
  try { const d = await api(`/api/strategies/walkforward?${stQuery()}&id=${encodeURIComponent(S.sel)}`); if (stWfKey() !== key) return; S.wf = { key, data: d }; }
  catch (e) { if (stWfKey() !== key) return; S.wf = { key, err: e.message }; }
  if (S.tab === "wf" && sectionVisible("strat") && (S.view || "tester") === "tester") renderStrat();
}
function stratWalk(box, def) {
  const S = state.strat, w = S.wf && S.wf.key === stWfKey() ? S.wf : null;
  box.append(el("p", "small", `A stricter test than the single 70/30 split. The history of ${S.symbol} is cut into rolling folds. In each fold the settings of ${def.name} are chosen on the first part only (the best of a small grid around the standard values), then run on the part that follows, which they never saw. Only those unseen parts are joined together and judged.`));
  if (!w) { const go = el("button", "primary small", `Run the walk-forward test on ${S.symbol}`); go.type = "button"; go.onclick = stratWfLoad; const row = el("div", "st-promote"); row.append(go, el("span", "small dim", `${stIv(S.interval)} bars · ${stDirWords(S.dir)} · commission ${S.fee}% per side. Up to 150 test runs; it takes a few seconds.`)); box.append(row); return; }
  if (w.busy) { box.append(el("div", "dim", "Testing fold by fold…")); return; }
  if (w.err) { box.append(el("div", "msg err", w.err)); const again = el("button", "ghost small", "Try again"); again.type = "button"; again.onclick = stratWfLoad; box.append(again); return; }
  const d = w.data, o = d.oos, v = el("div", `msg ${d.holds_up ? "up" : "err"} st-verdict`); v.setAttribute("role", "status"); v.append(el("b", null, d.holds_up ? "Holds up. " : "Does not hold up. "), d.verdict.replace(/^(Holds up out of sample|Does not hold up): /, "").replace(/^./, (c) => c.toUpperCase()));
  box.append(v);
  const k = el("div", "st-kpis"), eff = d.efficiency;
  k.append(stTile("Out-of-sample result", stPct(o.net_pct), stCls(o.net_pct), `buy & hold ${stPct(o.buy_hold_pct)} over the same bars`, "All unseen parts joined together, after commission"),
    stTile("Out-of-sample trades", o.trades, o.trades >= 30 ? "" : "down", `${o.win_rate == null ? "—" : `${(o.win_rate * 100).toFixed(0)}% won`} · needs 30 or more`),
    stTile("Profitable folds", `${o.positive_folds} of ${d.folds.length}`, o.positive_share >= 0.6 ? "" : "down", "needs at least 60%"),
    stTile("Walk-forward efficiency", eff == null ? "—" : `${Math.round(eff * 100)}%`, eff == null ? "" : eff >= 0.5 ? "" : "down", `yearly rate out of sample ${o.annual_pct == null ? "—" : stPct(o.annual_pct)} ÷ in sample ${d.in_sample.annual_pct == null ? "—" : stPct(d.in_sample.annual_pct)}`, "How much of the in-sample yearly rate was kept on unseen bars. 100% = as good as on the bars the settings were chosen on; needs at least 50%"),
    stTile("Max drawdown", stPct(-o.max_dd_pct, false), "down", "out of sample"), stTile("Profit factor", o.profit_factor == null ? "—" : o.profit_factor >= 99 ? "∞" : o.profit_factor, o.profit_factor > 1 ? "up" : o.profit_factor != null ? "down" : "", `sampling error: ${o.t_stat == null ? "—" : `${o.t_stat} std errors`}`, "Money won divided by money lost on out-of-sample trades. Second line: how many standard errors the out-of-sample growth per bar is above zero (2 or more is needed)"));
  box.append(k);
  const marks = []; d.equity.forEach((p, i) => { if (i && p.f !== d.equity[i - 1].f) marks.push({ i, label: `fold ${p.f}` }); });
  box.append(el("h4", null, "Unseen parts joined together, against buy & hold"), stratEquity({ equity: d.equity, net_pct: o.net_pct, buy_hold_pct: o.buy_hold_pct, max_dd_pct: o.max_dd_pct, from: o.from, to: o.to, interval: d.interval }, { cut: false, marks, what: "Out-of-sample account growth, all folds joined" }));
  const span = (a, b) => `${stDate(a, d.interval)} → ${stDate(b, d.interval)}`, cell = (p, extra = "") => { const c = td("", "num"); c.append(el("span", stCls(p.net_pct), stPct(p.net_pct)), el("div", "dim tiny", `${p.trades} trade${p.trades === 1 ? "" : "s"}${p.win_rate == null ? "" : ` · ${(p.win_rate * 100).toFixed(0)}% won`}${extra}`)); return c; };
  const rows = d.folds.map((f) => { const tr = el("tr"), ps = Object.entries(f.params || {}).map(([key, val]) => `${key} ${val}`).join(", "), a = td(`Fold ${f.fold}`, "sym"), b = td(ps || "no settings", "small wrap");
    a.append(el("div", "dim tiny", `chosen on ${span(f.train_from, f.train_to)}`), el("div", "dim tiny", `tested on ${span(f.test_from, f.test_to)}`)); b.append(el("div", "dim tiny", `best of ${f.tested} tried`));
    tr.append(a, b, cell(f.in_sample), cell(f.out_sample), td(stPct(f.out_sample.buy_hold_pct), `num ${stCls(f.out_sample.buy_hold_pct)}`)); return tr; });
  const tw = el("div", "bd-table-wrap"); tw.append(table(["Fold", "Settings chosen", "In-sample (chosen on)", "Out-of-sample (unseen)", "Buy & hold, unseen part"], rows)); box.append(el("h4", null, "Fold by fold"), tw);
  const cl = el("ul", "small st-checks"); for (const c of d.checks) { const li = el("li", c.ok ? "" : "warn-text"); li.append(el("b", null, c.ok ? "Passed: " : "Failed: "), c.text); cl.append(li); } box.append(el("h4", null, "What the verdict checks"), cl);
  box.append(el("p", "small dim", `${d.bars.toLocaleString()} bars · ${d.folds.length} folds of ${d.train_bars} bars to choose on and ${d.test_bars} unseen bars each · ${d.grid.note} ${d.grid.calls} of at most ${d.grid.max_calls} test runs used.`));
  for (const n of d.notes || []) box.append(el("p", "small dim", n));
  const again = el("button", "ghost small", "Run again"); again.type = "button"; again.onclick = stratWfLoad; box.append(again);
}

/* ---- Portfolio: the same strategy on several symbols sharing one pot of paper money */
const stPfKey = () => { const S = state.strat; return `${S.interval}|${S.sel}|${S.dir}|${S.fee}|${JSON.stringify(S.params[S.sel] || {})}|${S.pfSymbols || ""}|${S.pfMax || 5}`; };
async function stratPfLoad(r) {
  const S = state.strat, key = stPfKey(); S.pf = { key, busy: true }; renderStrat();
  try {
    const d = await api(`/api/strategies/portfolio?interval=${S.interval}&dir=${S.dir}&fee=${S.fee}&id=${encodeURIComponent(S.sel)}&max=${S.pfMax || 5}&p=${encodeURIComponent(JSON.stringify(S.params[S.sel] || r?.params || {}))}${S.pfSymbols ? `&symbols=${encodeURIComponent(S.pfSymbols)}` : ""}`);
    if (stPfKey() !== key) return; S.pf = { key, data: d };
  } catch (e) { if (stPfKey() !== key) return; S.pf = { key, err: e.message }; }
  if (S.tab === "pf" && sectionVisible("strat") && (S.view || "tester") === "tester") renderStrat();
}
function stratPortfolio(box, def, r) {
  const S = state.strat, w = S.pf && S.pf.key === stPfKey() ? S.pf : null;
  box.append(el("p", "small", `${def.name} on several symbols at once, sharing one account. Each symbol is tested by itself, then the trades are replayed in time order: a new trade is skipped when the portfolio is full or there is not enough cash. The result is compared with simply holding the same symbols in equal parts. Paper arithmetic only; no orders are placed.`));
  const f = el("form", "st-auto-form"), sy = el("input", "mono"), mx = el("input", "mono"), go = el("button", "primary small", w?.data ? "Test again" : "Run the portfolio test");
  sy.type = "text"; sy.value = S.pfSymbols || ""; sy.placeholder = "your watchlist (first 8)"; sy.style.width = "min(100%, 320px)"; sy.setAttribute("aria-label", "Symbols, separated by commas (empty = your watchlist, at most 8)");
  mx.type = "number"; mx.min = "1"; mx.max = "20"; mx.step = "1"; mx.value = S.pfMax || 5; mx.setAttribute("aria-label", "Most positions open at the same time");
  const l1 = el("label", "small"), l2 = el("label", "small"); l1.append("Symbols ", sy); l2.append("Most positions at once ", mx); go.disabled = !!w?.busy;
  f.append(l1, l2, go, el("span", "small dim", `${stIv(S.interval)} bars · ${stDirWords(S.dir)} · settings as in the tester · equal slices of the account`));
  f.onsubmit = (e) => { e.preventDefault(); S.pfSymbols = sy.value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean).join(","); S.pfMax = Math.min(20, Math.max(1, Math.round(+mx.value) || 5)); stratPfLoad(r); };
  box.append(f);
  if (!w) return;
  if (w.busy) { box.append(el("div", "dim", "Testing each symbol, then the portfolio…")); return; }
  if (w.err) { box.append(el("div", "msg err", w.err)); return; }
  const d = w.data, v = el("div", `msg ${d.edge_claim ? "up" : "err"} st-verdict`); v.setAttribute("role", "status"); v.textContent = d.verdict; box.append(v);
  const k = el("div", "st-kpis"), money = (x) => `$${Math.round(x).toLocaleString()}`;
  k.append(stTile("Total return", stPct(d.net_pct), stCls(d.net_pct), `equal-weight hold ${stPct(d.buy_hold_pct)}`, `From ${money(d.capital)} to ${money(d.final_equity)}, after commission`), stTile("Max drawdown", stPct(-d.max_dd_pct, false), "down"),
    stTile("Sharpe-like ratio", d.sharpe ?? "—", d.sharpe > 0 ? "" : d.sharpe != null ? "down" : "", "from daily changes, 252-day year", "Average daily change of the account divided by its day-to-day swing, scaled to a year. No risk-free rate taken off"),
    stTile("Time invested", `${Math.round(d.exposure_pct)}%`, "", `on average ${Math.round(d.avg_invested_pct)}% of the account in positions`),
    stTile("Trades taken", d.taken, "", `${d.skipped} skipped: ${d.skipped_full} portfolio full · ${d.skipped_cash} cash short`, `${d.signals} trades were signalled across all symbols`),
    stTile("Symbols move together", d.correlation.average ?? "—", "", "average correlation of their strategy results", "1 = the strategy wins and loses on all symbols at the same time (little spreading of risk); 0 = unrelated"));
  box.append(k, el("h4", null, "Portfolio against holding the same symbols in equal parts"), stratEquity({ equity: d.equity, net_pct: d.net_pct, buy_hold_pct: d.buy_hold_pct, max_dd_pct: d.max_dd_pct, from: d.from, to: d.to, interval: d.interval }, { what: "Portfolio growth", hold: "equal-weight hold" }));
  const sp = el("p", "small"), a = d.in_sample, b = d.out_sample;
  sp.append(el("b", null, "First 70% of the period: "), el("span", stCls(a.net_pct), stPct(a.net_pct)), ` in ${a.trades} trades (hold ${stPct(a.hold_pct)}) · `, el("b", null, "last 30%: "), el("span", stCls(b.net_pct), stPct(b.net_pct)), ` in ${b.trades} trades (hold ${stPct(b.hold_pct)}).`); box.append(sp);
  const rows = d.per_symbol.map((s) => { const tr = el("tr"); tr.append(td(s.symbol, "sym"), td(`${s.pnl >= 0 ? "+" : "−"}$${Math.abs(Math.round(s.pnl)).toLocaleString()}`, `num ${stCls(s.pnl)}`), td(stPct(s.contribution_pct), `num ${stCls(s.contribution_pct)}`), td(s.taken, "num"), td(s.skipped, "num dim"), td(s.win_rate == null ? "—" : `${(s.win_rate * 100).toFixed(0)}%`, "num dim"), td(stPct(s.alone_net_pct), `num ${stCls(s.alone_net_pct)}`), td(stPct(s.buy_hold_pct), `num ${stCls(s.buy_hold_pct)}`), td(s.now, `small ${s.now === "long" ? "up" : s.now === "short" ? "down" : "dim"}`)); return tr; });
  const tw = el("div", "bd-table-wrap"); tw.append(table(["Symbol", "P&L in the portfolio", "Share of the account", "Trades taken", "Skipped", "Won", "Alone, whole account", "Buy & hold", "Now"], rows)); box.append(el("h4", null, "Symbol by symbol"), tw);
  box.append(el("p", "small dim", `${d.symbols.length} symbols (${d.symbols_from}) · ${money(d.capital)} to start · ${d.sizing} · at most ${d.max_concurrent} positions at once · commission ${d.commission_pct}% per side. "Alone" is the strategy on that symbol with the whole account, as in the tester.`));
  if (d.left_out?.length) box.append(el("p", "small warn-text", `Left out: ${d.left_out.map((x) => `${x.symbol} (${x.why})`).join("; ")}.`));
  for (const n of (d.notes || []).filter((x) => !/^Left out/.test(x))) box.append(el("p", "small dim", n));
}

/* ---- Nightly check of approved strategies (shown on the Promoted tab) */
function stratNightlyBox() {
  const S = state.strat, n = S.nightly, admin = state.me?.role === "admin", box = el("div", "st-nightly");
  if (!n) return box;
  const save = async (body, ctl) => { ctl.disabled = true; try { S.nightly = await api("/api/strategies/nightly/settings", { method: "PUT", body: JSON.stringify(body) }); api("/api/tvauto").then((a) => { if (Array.isArray(a)) S.autos = a; }).catch(() => {}); } catch (e) { showBanner(e.message); } renderStrat(); };
  const row = el("div", "st-auto"), txt = el("div", "st-auto-txt");
  txt.append(el("b", null, "Run approved strategies automatically (paper)"), el("div", "dim tiny", "After each night's check, an approved strategy that passed gets a paper auto-trader for the user who promoted it, and one that failed is paused. Off: the check is only shown. Paper money only, and every entry still goes through the risk gate."));
  if (admin) {
    const sw = el("input"); sw.type = "checkbox"; sw.checked = !!n.auto_run; sw.setAttribute("role", "switch"); sw.setAttribute("aria-label", "Run approved strategies automatically on paper");
    sw.onchange = async () => { if (sw.checked && !(await askConfirm({ title: "Run approved strategies automatically?", message: `From the next nightly check, every approved strategy that passes gets a PAPER auto-trader ($${Math.round(n.amount_usd)} per trade) for the user who promoted it. No real orders are ever placed.`, confirm: "Switch on", destructive: false }))) { sw.checked = false; return; } save({ auto_run: sw.checked }, sw); };
    const amt = el("input", "mono"); amt.type = "number"; amt.min = "50"; amt.step = "50"; amt.value = n.amount_usd; amt.style.width = "110px"; amt.setAttribute("aria-label", "Paper money per trade for automatically armed strategies, in dollars");
    amt.onchange = () => save({ amount_usd: +amt.value }, amt);
    const lab = el("label", "small"); lab.append("$ per trade ", amt);
    const run = el("button", "ghost small", "Run the nightly check now"); run.type = "button";
    run.onclick = async () => { run.disabled = true; run.textContent = "Checking…"; try { S.nightly = await api("/api/strategies/nightly/run", { method: "POST", body: "{}" }); api("/api/tvauto").then((a) => { if (Array.isArray(a)) S.autos = a; }).catch(() => {}); } catch (e) { showBanner(e.message); } renderStrat(); };
    row.append(sw, txt, lab, run);
  } else { row.append(el("span", `badge ${n.auto_run ? "th-up" : "muted"}`, n.auto_run ? "on" : "off"), txt); }
  box.append(row);
  const l = n.last; box.append(el("p", "small dim", l ? `Last check: ${l.day} at ${new Date(l.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${l.checked} approved strateg${l.checked === 1 ? "y" : "ies"} tested: ${l.passed} passed, ${l.failed} failed${l.unchecked ? `, ${l.unchecked} could not be tested` : ""}${l.left_for_next ? ` · ${l.left_for_next} left for the next run` : ""}. It runs by itself each trading day about 20 minutes after the New York close.` : "The nightly check has not run yet. It runs by itself each trading day about 20 minutes after the New York close."));
  return box;
}
/** The "tonight's check" cell of one promotion. */
function stratNightlyCell(p) {
  const c = td("", "small"), x = state.strat.nightly?.results?.[p.id];
  if (p.status !== "approved") { c.append(el("span", "dim tiny", "only approved strategies are checked")); return c; }
  if (!x) { c.append(el("span", "badge muted", "not checked yet")); return c; }
  c.append(el("span", `badge ${x.passed == null ? "muted" : x.passed ? "th-up" : "th-down"}`, x.passed == null ? "could not be tested" : x.passed ? "passed" : "failed"));
  const why = el("div", `tiny st-why ${x.passed === false ? "warn-text" : "dim"}`, (x.reasons || []).join("; ").replace(/^./, (ch) => ch.toUpperCase()) + "."); c.append(why);
  if (x.action) c.append(el("div", "dim tiny st-why", x.action));
  c.append(el("div", "dim tiny", `${x.day} · ${new Date(x.ran_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`));
  return c;
}

/* ---- Promote to rule: a tested strategy stored with its in-sample / out-of-sample numbers; the admin decides. */
async function stratLoadPromoted() {
  const S = state.strat;
  try { S.promoted = await api("/api/strategies/promoted"); S.promotedErr = null; } catch (e) { S.promotedErr = e.message; }
  try { S.nightly = await api("/api/strategies/nightly"); } catch { /* the promoted list still shows without tonight's check */ }
  if (S.tab === "promoted" && sectionVisible("strat") && (S.view || "tester") === "tester") renderStrat();
}
const stIv = (iv) => (iv === "60m" ? "1h" : iv === "1d" ? "1D" : iv);
const stDirWords = (d) => (d === "both" ? "long + short" : `${d} only`);
/** The button and its explanation, shown under a tested strategy. */
function stratPromoteBox(r, def) {
  const S = state.strat, box = el("div", "st-promote"), go = el("button", "ghost small", "Promote to rule"), note = el("span", "small dim");
  go.type = "button"; go.setAttribute("aria-label", `Promote ${def.name} on ${S.symbol} to a proposed rule`);
  const enough = r.out_sample.trades >= 30, positive = r.out_sample.net_pct > 0;
  note.textContent = enough && positive ? `Saves this test (settings, ${S.symbol}, ${stIv(S.interval)}, ${stDirWords(S.dir)}) as a proposed rule for the admin to approve. Approving does not start trading.`
    : `Can be saved as a proposal, but it will be marked "not validated" and cannot be approved: ${[!enough ? `the last 30% has ${r.out_sample.trades} trade${r.out_sample.trades === 1 ? "" : "s"} (needs 30 or more)` : "", !positive ? `the last 30% result is not positive (${stPct(r.out_sample.net_pct)})` : ""].filter(Boolean).join(" and ")}.`;
  go.onclick = async () => {
    go.disabled = true;
    try { S.promoted = await api("/api/strategies/promoted", { method: "POST", body: JSON.stringify({ id: S.sel, symbol: S.symbol, interval: S.interval, direction: S.dir, params: r.params || {}, fee: S.fee }) }); S.promotedErr = null; S.tab = "promoted"; renderStrat(); }
    catch (e) { showBanner(e.message); go.disabled = false; }
  };
  box.append(go, note); return box;
}
function stratPromoted(box) {
  const S = state.strat, d = S.promoted, admin = state.me?.role === "admin";
  const autoOn = !!S.nightly?.auto_run;
  box.append(el("p", "small", `Strategies promoted from the tester, each with the numbers it had when it was promoted. First 70% of the history is the in-sample part, the last 30% is the out-of-sample part. ${autoOn ? "Approved strategies are tested again every night; the ones that pass run on PAPER by themselves (switch below), the ones that fail are paused." : "Approving a rule records the decision only: it does NOT start any trading by itself. Approved strategies are tested again every night and the result is shown here. To trade a strategy on paper, use the Auto trade tab."}`));
  if (S.promotedErr) { box.append(el("div", "msg err small", S.promotedErr)); return; }
  if (!d) { box.append(el("div", "dim small", "Loading…")); return; }
  box.append(stratNightlyBox());
  if (!d.rows.length) { box.append(el("div", "dim small", "Nothing promoted yet. Test a strategy and click Promote to rule on its Overview tab.")); return; }
  const act = async (fn, btn) => { btn.disabled = true; try { S.promoted = await fn(); } catch (e) { showBanner(e.message); } renderStrat(); };
  const part = (p) => { const c = td("", "num"); c.append(el("span", stCls(p.net_pct), stPct(p.net_pct)), el("div", "dim tiny", `${p.trades} trade${p.trades === 1 ? "" : "s"}${p.win_rate == null ? "" : ` · ${(p.win_rate * 100).toFixed(0)}% won`}${p.profit_factor == null ? "" : ` · PF ${p.profit_factor >= 99 ? "∞" : p.profit_factor}`}`)); return c; };
  const rows = d.rows.map((p) => {
    const tr = el("tr"), nm = td(p.name, "sym"), ps = Object.entries(p.params || {}).map(([k, v]) => `${k} ${v}`).join(", ");
    nm.append(el("div", "dim tiny", `${p.symbol} · ${stIv(p.interval)} · ${stDirWords(p.direction)}${ps ? ` · ${ps}` : ""}`), el("div", "dim tiny", `by ${p.user} · ${new Date(p.created_at * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })}`));
    const stc = td("", "small"), label = p.status === "approved" ? "approved" : p.status === "rejected" ? "rejected" : p.validated ? "proposed" : "not validated";
    stc.append(el("span", `badge ${p.status === "approved" ? "th-up" : p.status === "rejected" || !p.validated ? "th-down" : "muted"}`, label));
    if (p.status === "proposed" && !p.validated) stc.append(el("div", "tiny warn-text st-why", p.why || "Not validated."));
    else if (p.status !== "proposed") stc.append(el("div", "dim tiny", `by ${p.decided_by || "admin"}${p.decided_at ? ` · ${new Date(p.decided_at * 1000).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}${p.status === "approved" && !autoOn ? " · not trading by itself" : ""}`));
    const ac = td("", "st-pacts");
    if (admin) {
      if (p.status !== "approved") { const a = el("button", "ghost small", "Approve"); a.type = "button"; a.setAttribute("aria-label", `Approve ${p.name} on ${p.symbol}`); a.disabled = !p.validated; if (!p.validated) a.title = "Not validated: it cannot be approved."; a.onclick = () => act(() => api(`/api/strategies/promoted/${p.id}/approve`, { method: "POST", body: "{}" }), a); ac.append(a); }
      if (p.status !== "rejected") { const rj = el("button", "ghost small", "Reject"); rj.type = "button"; rj.setAttribute("aria-label", `Reject ${p.name} on ${p.symbol}`); rj.onclick = () => act(() => api(`/api/strategies/promoted/${p.id}/reject`, { method: "POST", body: "{}" }), rj); ac.append(rj); }
      const rm = el("button", "ghost small", "Remove"); rm.type = "button"; rm.setAttribute("aria-label", `Remove ${p.name} on ${p.symbol} from the promoted list`);
      rm.onclick = async () => { if (!(await askConfirm({ title: `Remove ${p.name} on ${p.symbol}?`, message: "It is deleted from the promoted list with its stored test numbers.", confirm: "Remove" }))) return; act(() => api(`/api/strategies/promoted/${p.id}`, { method: "DELETE", body: "{}" }), rm); };
      ac.append(rm);
    } else ac.append(el("span", "dim tiny", "admin decides"));
    const open = el("button", "ghost small", "Open"); open.type = "button"; open.setAttribute("aria-label", `Open ${p.name} on ${p.symbol} in the tester`);
    open.onclick = () => { if (!S.catalog.some((c) => c.id === p.strategy_id)) { showBanner("That strategy is not in your list (a converted strategy belongs to the user who converted it)."); return; } S.symbol = p.symbol; S.sel = p.strategy_id; S.interval = p.interval; S.dir = p.direction; S.params[p.strategy_id] = p.params; $$("#stratIv button").forEach((x) => x.classList.toggle("on", x.dataset.i === p.interval)); $("#stratDir").value = p.direction; S.rank = null; S.res = null; S.tab = "overview"; loadStrat(); };
    ac.append(open);
    tr.append(nm, part(p.in_sample), part(p.out_sample), td(stPct(p.total.net_pct), `num ${stCls(p.total.net_pct)}`), stc, stratNightlyCell(p), ac); return tr;
  });
  const w = el("div", "bd-table-wrap"); w.append(table(["Strategy", "In-sample (first 70%)", "Out-of-sample (last 30%)", "Whole period", "Status", "Nightly check", ""], rows)); box.append(w);
  box.append(el("p", "small dim", `A promotion needs ${d.min_oos_trades} or more out-of-sample trades and a positive out-of-sample result to be approvable. Numbers are frozen at the time of promotion; the nightly check re-tests approved strategies on fresh bars: it needs the same ${d.min_oos_trades}+ out-of-sample trades with a positive result, and the last ${S.nightly?.recent_trades ?? 20} trades together must not have lost money.`));
}
function stratAuto(box, r, def) {
  const S = state.strat, mine = S.autos.find((a) => a.symbol === S.symbol);
  if (def.converted && !def.verified) { box.append(el("div", "msg err", "This converted strategy has not passed its check against the original Pine script, so it cannot auto-trade. Open it in the Pine runner and run the check on a symbol where it trades at least five times.")); return; }
  box.append(el("p", "small", "Let this strategy trade your paper account by itself. Each time a bar finishes the desk checks which way the strategy is positioned; when that changes, it closes the old paper position and opens the new one. It never jumps into a trade already running: it waits for the next change. Paper money only."));
  if (r && (r.net_pct <= 0 || r.out_sample.net_pct <= 0)) box.append(el("div", "msg err", `Careful: in the test above this strategy ${r.net_pct <= 0 ? "lost money over the whole period" : "lost money in the most recent 30%"} on ${S.symbol}. ${stratVerdict(r)}`));
  const f = el("form", "st-auto-form"), amt = el("input", "mono"); amt.type = "number"; amt.min = "50"; amt.step = "50"; amt.value = mine?.amount_usd ?? 1000; amt.setAttribute("aria-label", "Money per trade in dollars");
  const lab = el("label", "small"); lab.append("Money per trade ($) ", amt);
  const go = el("button", "primary small", mine ? `Update: ${def.name} on ${S.symbol}` : `Start auto-trading ${def.name} on ${S.symbol}`);
  f.append(lab, go, el("span", "small dim", `${S.interval === "60m" ? "1h" : S.interval} bars · ${S.dir === "both" ? "long + short" : S.dir + " only"} · settings as tested above`));
  f.onsubmit = async (e) => { e.preventDefault(); go.disabled = true; try { S.autos = await api("/api/tvauto", { method: "PUT", body: JSON.stringify({ symbol: S.symbol, strategy: S.sel, interval: S.interval, params: r?.params || {}, direction: S.dir, amount_usd: +amt.value, enabled: true }) }); } catch (err) { showBanner(err.message); } renderStrat(); };
  box.append(f);
  box.append(el("h4", null, "Your strategy auto-traders"));
  if (!S.autos.length) box.append(el("div", "dim small", "None yet. One strategy per symbol."));
  for (const a of S.autos) {
    const row = el("div", "st-auto"), sw = el("input"); sw.type = "checkbox"; sw.checked = a.enabled; sw.setAttribute("role", "switch"); sw.setAttribute("aria-label", `Auto-trade ${a.symbol}`);
    sw.onchange = async () => { try { S.autos = await api("/api/tvauto", { method: "PUT", body: JSON.stringify({ ...a, enabled: sw.checked }) }); } catch (err) { showBanner(err.message); } renderStrat(); };
    const txt = el("div", "st-auto-txt"); txt.append(el("b", "sym", a.symbol), ` ${a.name} · ${a.interval === "60m" ? "1h" : a.interval} · ${a.direction === "both" ? "long + short" : a.direction + " only"} · $${Math.round(a.amount_usd)}`, el("div", "dim tiny", `${a.last_note || ""}${a.last_at ? ` (${new Date(a.last_at * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })})` : ""}`));
    const open = el("button", "ghost small", "Open"); open.onclick = () => { S.symbol = a.symbol; S.sel = a.strategy; S.interval = a.interval; S.dir = a.direction; S.params[a.strategy] = a.params; $$("#stratIv button").forEach((x) => x.classList.toggle("on", x.dataset.i === a.interval)); $("#stratDir").value = a.direction; S.rank = null; S.tab = "overview"; loadStrat(); };
    const del = el("button", "ghost small", "Remove"); del.onclick = async () => { if (!(await askConfirm({ title: `Remove the ${a.symbol} auto-trader?`, message: "An open paper position stays open: close it under Paper Trading if you want out.", confirm: "Remove" }))) return; try { S.autos = await api(`/api/tvauto/${encodeURIComponent(a.symbol)}`, { method: "DELETE" }); } catch (err) { showBanner(err.message); } renderStrat(); };
    row.append(sw, txt, open, del); box.append(row);
  }
}

function renderStrat() {
  const host = $("#strat"), S = state.strat; stratDispose(); host.innerHTML = "";
  if (!S.catalog) { host.append(el("div", "dim", "Loading…")); return; }
  const def = S.catalog.find((c) => c.id === S.sel) || S.catalog[0], r = S.res && S.res.id === S.sel ? S.res : null;
  // Chart on top
  const cb = el("div", "st-chart"); host.append(cb);
  // Tester header: strategy picker, what it does, its settings
  const head = el("div", "st-head"), pick = el("select", "st-pick"); pick.setAttribute("aria-label", "Strategy");
  for (const c of S.catalog) pick.append(new Option(c.converted ? `${c.name} (converted${c.verified ? ", verified" : ", not verified"})` : c.name, c.id)); pick.value = S.sel; pick.onchange = () => { S.sel = pick.value; loadStrat("one"); };
  head.append(pick, el("span", "badge muted", def.kind)); if (r?.open) head.append(el("span", `badge th-${r.open.side === "long" ? "up" : "down"}`, `now ${r.open.side}`)); else if (r) head.append(el("span", "badge th-muted", "now flat"));
  if (S.autos.some((a) => a.symbol === S.symbol && a.strategy === S.sel && a.enabled)) head.append(el("span", "badge th-up", "auto-trading"));
  host.append(head, el("p", "small st-how", def.how + (def.adapted ? ` (Adapted: ${def.adapted})` : "")));
  if (def.converted) { const v = def.verify; host.append(el("p", `small ${def.verified ? "up" : "warn-text"}`, def.verified ? `Converted from the Pine strategy "${def.script}" and verified: ${v.matched} of ${v.pine} of the original's trades reproduced on ${v.symbol} (${v.interval === "60m" ? "1h" : v.interval}).` : `Converted from the Pine strategy "${def.script}" but NOT verified${v ? `: ${v.why}` : ""}. Test only; it cannot auto-trade.`));
    if (def.differences.length) host.append(el("p", "small dim", `Known differences from the original: ${def.differences.join(" ")}`)); }
  if (def.params.length) {
    const f = el("form", "st-params"), cur = S.params[S.sel] || {};
    for (const p of def.params) { const l = el("label", "small"), i = el("input", "mono"); i.type = "number"; i.min = p.min; i.max = p.max; i.step = p.step; i.value = cur[p.key] ?? r?.params?.[p.key] ?? p.def; i.name = p.key; l.append(p.label, i); f.append(l); }
    const go = el("button", "primary small", "Test"), rs = el("button", "ghost small", "Standard settings"); rs.type = "button"; rs.onclick = () => { delete S.params[S.sel]; loadStrat("one"); };
    f.onsubmit = (e) => { e.preventDefault(); S.params[S.sel] = Object.fromEntries(def.params.map((p) => [p.key, +f.querySelector(`input[name="${p.key}"]`).value])); loadStrat("one"); };
    f.append(go, rs); host.append(f);
  }
  // Tabs
  const tabs = el("div", "st-tabs"); tabs.setAttribute("role", "tablist");
  for (const [k, label] of [["overview", "Overview"], ["performance", "Performance"], ["analysis", "Trades analysis"], ["trades", "List of trades"], ["all", "All strategies"], ["wf", "Walk-forward"], ["pf", "Portfolio"], ["promoted", `Promoted${S.promoted?.rows?.length ? ` (${S.promoted.rows.length})` : ""}`], ["auto", `Auto trade${S.autos.length ? ` (${S.autos.filter((a) => a.enabled).length})` : ""}`]]) {
    const b = el("button", S.tab === k ? "on" : "", label); b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", S.tab === k ? "true" : "false"); b.onclick = () => { S.tab = k; renderStrat(); }; tabs.append(b);
  }
  const pane = el("div", "st-pane"); host.append(tabs, pane);
  if (S.tab === "promoted") stratPromoted(pane);
  else if (S.tab === "wf") stratWalk(pane, def);
  else if (S.tab === "pf") stratPortfolio(pane, def, r);
  else if (!r && S.tab !== "all" && S.tab !== "auto") pane.append(el("div", "dim", S.busy ? "Testing…" : "No result."));
  else if (S.tab === "overview") { stratOverview(pane, r); pane.append(stratPromoteBox(r, def)); } else if (S.tab === "performance") stratPerformance(pane, r); else if (S.tab === "analysis") stratAnalysis(pane, r); else if (S.tab === "trades") stratTrades(pane, r); else if (S.tab === "all") stratAll(pane); else stratAuto(pane, r, def);
  host.append(el("p", "dim tiny", "How a test runs: the strategy sees only finished bars and its orders fill on the next bar (market orders at the open, stop orders when price trades through them). The whole account goes into each trade. A backtest is the past: the best of two dozen strategies on old data is partly luck, which is why the most recent 30% is shown on its own. These are the classic public strategy rules; this desk is not affiliated with TradingView. Research, not advice."));
  if (r) requestAnimationFrame(() => { if (cb.isConnected) stratChart(cb, r); }); else cb.append(el("div", "dim small", "Loading the chart…"));
}

$("#stratForm").onsubmit = (e) => { e.preventDefault(); state.strat.symbol = $("#stratSym").value.trim().toUpperCase() || "SPY"; state.strat.rank = null; state.strat.res = null; if (state.strat.view === "pine") pineRun(); else loadStrat(); };
$$("#stratIv button").forEach((b) => (b.onclick = () => { $$("#stratIv button").forEach((x) => x.classList.toggle("on", x === b)); state.strat.interval = b.dataset.i; state.strat.rank = null; state.strat.res = null; if (state.strat.view === "pine") pineRun(); else loadStrat(); }));
$("#stratDir").onchange = (e) => { state.strat.dir = e.target.value; state.strat.rank = null; loadStrat(); };
document.addEventListener("section", (e) => { if (e.detail === "strat") { if (!state.strat.symbol) state.strat.symbol = state.symbol; if ((state.strat.view || "tester") === "tester") loadStrat(state.strat.rank ? "one" : "all"); } else if (state.strat.chart && !sectionVisible("strat")) stratDispose(); });

/* ---- Screener, Yield curves and Scripts (TradingView modules), mounted on first visit */
state.strat.view = "tester"; state.strat.mods = {};
/** "NASDAQ:AAPL" -> "AAPL"; "BINANCE:BTCUSDT" or "CRYPTO:BTCUSD" -> "BTC-USD"; anything the desk cannot chart -> null. */
function tvDeskSymbol(row) {
  const raw = String(row?._symbol || ""), [ex, t0] = raw.includes(":") ? raw.split(":") : ["", raw], t = (row?._ticker || t0 || "").toUpperCase();
  const c = t.match(/^([A-Z0-9]{2,10}?)(USDT|USDC|USD)$/);
  if (c && /BINANCE|COINBASE|CRYPTO|BITSTAMP|KRAKEN|BYBIT|OKX|CRYPTOCAP/.test(ex)) return `${c[1]}-USD`;
  if (/^FX|OANDA|FOREX|TVC|ECONOMICS/.test(ex)) return null;
  return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) ? t : null;
}
function stratView(v) {
  const S = state.strat; S.view = v;
  $$("#stratView button").forEach((b) => { const on = b.dataset.v === v; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
  const tester = v === "tester";
  const pine = v === "pine";
  for (const id of ["#stratForm", "#stratIv"]) $(id).classList.toggle("hidden", !tester && !pine);
  $("#stratDir").classList.toggle("hidden", !tester);
  $("#strat").classList.toggle("hidden", !tester); $("#tvNote").classList.toggle("hidden", tester);
  for (const [k, id] of [["screener", "#tvScreener"], ["yields", "#tvYields"], ["scripts", "#tvScripts"], ["pine", "#tvPine"]]) $(id).classList.toggle("hidden", v !== k);
  if (!pine && typeof pineDispose === "function") pineDispose();
  if (pine) { stratDispose(); $("#stratSym").value = S.symbol || state.symbol || "SPY"; pineInit(); if (state.pine.res) pineRender(); return; }
  if (tester) { loadStrat(S.rank ? "one" : "all"); return; }
  stratDispose();
  if (S.mods[v] || !window.TD) return;
  try {
    if (v === "screener") S.mods[v] = TD.Screener.mount($("#tvScreener"), { product: "stocks", pageSize: 50,
      onSymbol: (row) => { const s = tvDeskSymbol(row); if (!s) { pkToastSafe(`${row._symbol} cannot be charted on this desk (stocks, ETFs and major crypto only).`); return; } S.symbol = s; S.rank = null; S.res = null; stratView("tester"); },
      onWatch: (row) => { const s = tvDeskSymbol(row); if (!s) { pkToastSafe(`${row._symbol} cannot be added to this desk's watchlist.`); return; } if (/-USD$/.test(s)) { pkToastSafe(`${s}: add crypto pairs on the Crypto screen.`); return; }
        if (state.settings.watchlist.includes(s)) pkToastSafe(`${s} is already on the watchlist.`); else { saveSettings({ watchlist: [...state.settings.watchlist, s] }); pkToastSafe(`${s} added to the watchlist.`); } } });
    if (v === "yields") S.mods[v] = TD.YieldCurve.mount($("#tvYields"), { countries: ["US", "DE", "SA"], compare: [7, 30, 365] });
    if (v === "scripts") S.mods[v] = TD.Scripts.mount($("#tvScripts"), { onApply: (s) => pineOpen(s) });
  } catch (e) { showBanner(`Could not open this view: ${e.message}`); }
}
function pkToastSafe(text) { if (typeof pkToast === "function") pkToast(text); else showBanner(text); }
$$("#stratView button").forEach((b) => (b.onclick = () => stratView(b.dataset.v)));
