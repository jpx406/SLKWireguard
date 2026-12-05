"use strict";
/* Replay: step through one past trading day bar by bar and practise trading it.
   Data: GET /api/replay/days, GET /api/replay/day, POST /api/replay/auto (what the desk's own candle-signal rule would
   have done), POST /api/replay/session + GET /api/replay/sessions (history of finished practice sessions).
   The practice account ($10,000 per session) lives only in this page: nothing here places an order anywhere, and the
   paper account is never read or changed.
   Exam mode: bars after the cursor are kept in memory only. They are never put in the chart, the page or any
   attribute, the scrubber only moves forward, and the desk's trades are not fetched until the day is finished.
   Review mode: the whole day is open, the scrubber moves freely, practice trading is off.
   openReplay({ symbol, day, interval, marks }) opens a day in review mode with marks (the journal's "chart" link). */

/* ------------------------------------------------------------------ practice engine (pure; unit-tested in node)
   Same fill rules as the desk: an order placed at a bar's close fills at the NEXT bar's open; when one bar touches the
   stop and the target the stop wins; a stop fills 0.05% worse than its price (and at the open when the bar gaps
   through it); whatever is open is closed at the last bar's close. */
const RpEngine = (() => {
  const SLIP = 0.0005, START = 10000;
  const create = (start = START) => ({ start, realised: 0, pos: null, pending: null, closeNext: false, trades: [], equity: start, peak: start, maxDd: 0 });
  /** Why an order cannot be placed against the bar that just closed at `ref`, or null. */
  function check(a, o, ref) {
    if (a.pos) return "You already have a position: close it first.";
    if (a.pending) return "An order is already waiting for the next bar.";
    if (o.side !== "long" && o.side !== "short") return "Choose buy or sell short.";
    if (!(o.stop > 0) || !(o.target > 0)) return "Enter a stop and a target price.";
    if (!(o.risk > 0)) return "Enter how many dollars to risk.";
    if (o.side === "long" ? !(o.stop < ref && o.target > ref) : !(o.stop > ref && o.target < ref))
      return o.side === "long" ? "For a buy the stop must be below the last price and the target above it." : "For a short the stop must be above the last price and the target below it.";
    return null;
  }
  function order(a, o, ref) { const e = check(a, o, ref); if (e) return { error: e }; a.pending = { side: o.side, stop: +o.stop, target: +o.target, risk: +o.risk }; return { ok: true }; }
  function closeOut(a, price, bar, i, reason) {
    const p = a.pos, dir = p.side === "long" ? 1 : -1, pnl = (price - p.entry) * dir * p.qty;
    const t = { side: p.side, qty: p.qty, entry: p.entry, entry_time: p.entry_time, entry_i: p.entry_i, stop: p.stop, target: p.target, exit: price, exit_time: bar.time, exit_i: i, reason, pnl, r: pnl / (p.risk * p.qty) };
    a.realised += pnl; a.trades.push(t); a.pos = null; a.closeNext = false; return t;
  }
  /** Reveal bar `i`. Returns what happened: [{ type: "entry" | "exit" | "cancel", ... }]. */
  function step(a, bar, i, isLast) {
    const ev = [];
    // 1. What was decided at the previous close happens at this open.
    if (a.pos && a.closeNext) ev.push({ type: "exit", trade: closeOut(a, bar.open, bar, i, "closed by you") });
    a.closeNext = false;
    if (a.pending) {
      const o = a.pending, long = o.side === "long", entry = bar.open; a.pending = null;
      if (long ? !(o.stop < entry) : !(o.stop > entry)) ev.push({ type: "cancel", text: "Order cancelled: the next bar opened beyond your stop." });
      else if (long ? entry >= o.target : entry <= o.target) ev.push({ type: "cancel", text: "Order cancelled: the next bar opened beyond your target." });
      else {
        const risk = Math.abs(entry - o.stop), qty = Math.min(Math.floor(o.risk / risk), Math.floor((a.start + a.realised) / entry));
        if (!(qty >= 1)) ev.push({ type: "cancel", text: "Order cancelled: that risk buys less than one share." });
        else { a.pos = { side: o.side, qty, entry, stop: o.stop, target: o.target, risk, entry_time: bar.time, entry_i: i }; ev.push({ type: "entry", pos: a.pos }); }
      }
    }
    // 2. The bar trades: stop first, then target, then the end of the day.
    if (a.pos) {
      const p = a.pos, long = p.side === "long";
      if (long ? bar.low <= p.stop : bar.high >= p.stop) { const raw = long ? Math.min(p.stop, bar.open) : Math.max(p.stop, bar.open); ev.push({ type: "exit", trade: closeOut(a, raw * (long ? 1 - SLIP : 1 + SLIP), bar, i, "stop") }); }
      else if (long ? bar.high >= p.target : bar.low <= p.target) ev.push({ type: "exit", trade: closeOut(a, long ? Math.max(p.target, bar.open) : Math.min(p.target, bar.open), bar, i, "target") });
      else if (isLast) ev.push({ type: "exit", trade: closeOut(a, bar.close, bar, i, "end of day") });
    }
    // 3. Mark the account at this bar's close.
    a.equity = a.start + a.realised + openPnl(a, bar.close);
    a.peak = Math.max(a.peak, a.equity); a.maxDd = Math.max(a.maxDd, a.peak > 0 ? ((a.peak - a.equity) / a.peak) * 100 : 0);
    return ev;
  }
  const openPnl = (a, price) => (a.pos ? (price - a.pos.entry) * (a.pos.side === "long" ? 1 : -1) * a.pos.qty : 0);
  /** The end-of-day numbers next to "buy at the open, sell at the close" with the same $ account. */
  function summary(a, dayBars) {
    const n = a.trades.length, wins = a.trades.filter((t) => t.pnl > 0).length, totalR = a.trades.reduce((s, t) => s + t.r, 0);
    const first = dayBars[0], last = dayBars[dayBars.length - 1], bench = first && last && first.open > 0 ? ((last.close - first.open) / first.open) * 100 : null;
    const pct = (a.realised / a.start) * 100;
    return { trades: n, wins, win_pct: n ? (wins / n) * 100 : null, total_r: totalR, pnl: a.realised, pnl_pct: pct, max_dd_pct: a.maxDd, benchmark_pct: bench, benchmark_usd: bench === null ? null : (a.start * bench) / 100, beat: bench === null ? null : pct > bench };
  }
  return { SLIP, START, create, check, order, step, openPnl, summary };
})();
if (typeof module !== "undefined" && module.exports) module.exports = { RpEngine };

/* ------------------------------------------------------------------ screen */
if (typeof document !== "undefined") (() => {
  const R = (state.replay = { symbol: "", interval: "5m", days: [], day: "", data: null, bars: [], ctx: [], cur: 0, mode: "exam", playing: false, speed: 1, timer: null,
    acct: RpEngine.create(), auto: null, marks: [], finished: false, saved: false, sessions: null, want: null, seq: 0, chart: null, series: null, vol: null, lines: [], built: false, ui: {} });
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const sh = (t) => t - new Date(t * 1000).getTimezoneOffset() * 60; // the charts show the device's local time
  const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dayLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const usd = (v) => (v == null || Number.isNaN(v) ? "—" : `${v < 0 ? "-" : v > 0 ? "+" : ""}$${fmt(Math.abs(v))}`);
  const rr = (v) => (v == null || Number.isNaN(v) ? "—" : `${v >= 0 ? "+" : ""}${fmt(v, 2)}R`);
  const pc = (v) => (v == null || Number.isNaN(v) ? "—" : `${v >= 0 ? "+" : ""}${fmt(v, 2)}%`);
  const tone = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
  const exam = () => R.mode === "exam";
  const lastIdx = () => R.bars.length - 1;
  const btn = (text, cls, onclick, label) => { const b = el("button", cls, text); b.type = "button"; b.onclick = onclick; if (label) b.setAttribute("aria-label", label); return b; };
  // A real <label> for inputs and selects; a plain box for a group of buttons (a label would click its first button).
  const field = (label, node) => { const l = el(/^(INPUT|SELECT)$/.test(node.tagName) ? "label" : "div", "rp-field"); l.append(el("span", "dim small", label), node); return l; };
  const seg = (label, items, onPick) => {
    const g = el("div", "seg rp-seg"); g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
    for (const [value, text, name] of items) { const b = btn(text, "", () => onPick(value), name); b.dataset.v = String(value); g.append(b); }
    g.set = (v) => { for (const b of g.children) { const on = b.dataset.v === String(v); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); } };
    return g;
  };
  const say = (text, cls) => { const s = R.ui.status; if (!s) return; s.textContent = text || ""; s.className = `rp-status small ${cls || ""}`; };

  function build() {
    if (R.built) return; const host = $("#replay"); if (!host) return;
    R.built = true; host.textContent = ""; const U = R.ui;
    if (!R.symbol) R.symbol = state.symbol || "SPY";
    // --- what to replay
    const form = el("form", "rp-pick"); form.setAttribute("aria-label", "Choose what to replay");
    U.sym = el("input", "sym-input mono"); U.sym.maxLength = 15; U.sym.placeholder = "SYMBOL"; U.sym.value = R.symbol; U.sym.autocapitalize = "characters"; U.sym.spellcheck = false;
    U.iv = seg("Bar size", [["5m", "5 min", "5-minute bars"], ["1m", "1 min", "1-minute bars"]], (v) => { if (R.interval !== v) { R.interval = v; U.iv.set(v); loadDays(); } });
    U.day = el("select", "rp-day"); U.day.onchange = () => { if (U.day.value) loadDay(U.day.value); };
    U.mode = seg("Mode", [["exam", "Exam", "Exam mode: the rest of the day stays hidden"], ["review", "Review", "Review mode: the whole day is open"]], (v) => setMode(v));
    const go = el("button", "ghost", "Load"); go.type = "submit";
    form.append(field("Symbol", U.sym), go, field("Bar size", U.iv), field("Day", U.day), field("Mode", U.mode));
    form.onsubmit = (e) => { e.preventDefault(); const s = U.sym.value.trim().toUpperCase(); if (!s) return; R.symbol = s; loadDays(); };
    U.hint = el("p", "dim small rp-hint");
    // --- chart and transport
    U.status = el("div", "rp-status small"); U.status.setAttribute("role", "status"); U.status.setAttribute("aria-live", "polite");
    U.bar = el("div", "rp-bar mono small"); // the current bar in words (not announced on every step)
    U.chart = el("div", "rp-chart"); U.chart.setAttribute("role", "img"); U.chart.setAttribute("aria-label", "Price chart of the replayed day");
    const tr = el("div", "rp-transport"); tr.setAttribute("role", "group"); tr.setAttribute("aria-label", "Replay controls");
    U.play = btn("Play", "primary", () => (R.playing ? pause() : play()));
    U.step = btn("Step", "", () => { pause(); advance(R.cur + 1); }, "Step one bar forward");
    U.restart = btn("Restart", "ghost", restartAsk, "Restart this day from the first bar");
    U.speed = seg("Speed", [[1, "1x", "Speed 1x"], [2, "2x", "Speed 2x"], [5, "5x", "Speed 5x"], [10, "10x", "Speed 10x"]], (v) => { R.speed = v; U.speed.set(v); if (R.playing) { pause(); play(); } });
    U.scrub = el("input", "rp-scrub"); U.scrub.type = "range"; U.scrub.min = "0"; U.scrub.step = "1"; U.scrub.setAttribute("aria-label", "Progress through the day");
    U.scrub.oninput = () => { const v = +U.scrub.value; if (exam()) { if (v > R.cur) { pause(); advance(v); } else U.scrub.value = String(R.cur); } else { pause(); R.cur = Math.max(0, Math.min(lastIdx(), v)); drawChart(true); drawAll(); } };
    U.pos = el("span", "dim small rp-progress");
    tr.append(U.play, U.step, U.restart, U.speed, U.scrub, U.pos);
    // --- practice account
    const tk = el("section", "rp-card"); tk.setAttribute("aria-label", "Practice trading");
    tk.append(el("h3", "rp-h", "Practice trade"));
    const num = (ph, label) => { const i = el("input", "rp-num mono"); i.type = "number"; i.inputMode = "decimal"; i.step = "any"; i.min = "0"; i.placeholder = ph; i.setAttribute("aria-label", label); return i; };
    U.stop = num("stop", "Stop price"); U.target = num("target", "Target price"); U.risk = num("100", "Dollars to risk on the trade"); U.risk.value = "100";
    const lv = el("div", "rp-row"); lv.append(field("Stop", U.stop), field("Target", U.target), field("Risk $", U.risk));
    const fill = el("div", "rp-row");
    U.fillL = btn("Fill levels for a buy", "ghost small", () => fillLevels("long")); U.fillS = btn("Fill levels for a short", "ghost small", () => fillLevels("short"));
    fill.append(U.fillL, U.fillS);
    const act = el("div", "rp-row");
    U.buy = btn("Buy", "rp-buy", () => place("long"), "Buy at the next bar's open"); U.sell = btn("Sell short", "rp-sell", () => place("short"), "Sell short at the next bar's open");
    U.close = btn("Close at next open", "ghost", () => { if (R.acct.pos) { R.acct.closeNext = true; say("Your position will be closed at the next bar's open."); drawAcct(); } });
    U.cancel = btn("Cancel order", "ghost", () => { R.acct.pending = null; say("Order cancelled."); drawAcct(); });
    act.append(U.buy, U.sell, U.close, U.cancel);
    U.ticketNote = el("p", "dim small rp-note");
    U.acct = el("div", "rp-kpis");
    tk.append(lv, fill, act, U.ticketNote, U.acct);
    U.summary = el("section", "rp-card rp-summary"); U.summary.hidden = true; U.summary.setAttribute("aria-label", "Summary of this practice session");
    // --- trades: mine and the desk's
    const mine = el("section", "rp-card"); mine.setAttribute("aria-label", "Your practice trades"); mine.append(el("h3", "rp-h", "Your trades")); U.mine = el("div"); mine.append(U.mine);
    const desk = el("section", "rp-card"); desk.setAttribute("aria-label", "What the desk's rule would have done");
    const dh = el("div", "rp-row"); dh.append(el("h3", "rp-h", "The desk's trades"));
    U.auto = btn("What would the desk have done?", "", loadAuto); U.autoHint = el("span", "dim small", "Available when the replay has finished, or in review mode.");
    dh.append(U.auto, U.autoHint); U.desk = el("div"); desk.append(dh, U.desk);
    const two = el("div", "rp-two"); two.append(mine, desk);
    const side = el("div", "rp-two"); side.append(tk, U.summary);
    // --- history
    const hist = el("section", "rp-card"); hist.setAttribute("aria-label", "Your finished practice sessions"); hist.append(el("h3", "rp-h", "Practice history")); U.hist = el("div"); hist.append(U.hist);
    host.append(form, U.hint, U.status, U.chart, U.bar, tr, side, two, hist);
    U.iv.set(R.interval); U.mode.set(R.mode); U.speed.set(R.speed);
    makeChart(); drawAll();
  }

  function makeChart() {
    const LW = window.LightweightCharts; if (!LW || R.chart) return;
    R.chart = LW.createChart(R.ui.chart, { autoSize: true,
      layout: { background: { color: css("--panel") }, textColor: css("--dim"), fontFamily: css("--font"), fontSize: 11 },
      grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } }, crosshair: { mode: LW.CrosshairMode.Normal },
      rightPriceScale: { borderColor: css("--line") }, timeScale: { borderColor: css("--line"), timeVisible: true, secondsVisible: false, rightOffset: 2 } });
    R.series = R.chart.addCandlestickSeries({ upColor: css("--up"), downColor: css("--down"), borderVisible: false, wickUpColor: css("--up"), wickDownColor: css("--down") });
    R.vol = R.chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false });
    R.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  }
  const cBar = (b) => ({ time: sh(b.time), open: b.open, high: b.high, low: b.low, close: b.close });
  const vBar = (b) => ({ time: sh(b.time), value: b.volume, color: b.close >= b.open ? "rgba(34,197,94,.35)" : "rgba(239,68,68,.35)" });
  /** Only the context days and the day's bars up to the cursor ever reach the chart. */
  const shown = () => [...R.ctx, ...R.bars.slice(0, R.cur + 1)];
  function drawChart(reset) {
    if (!R.series) return;
    if (reset) {
      const d = shown(); R.series.setData(d.map(cBar)); R.vol.setData(d.map(vBar));
    } else { const b = R.bars[R.cur]; if (b) { R.series.update(cBar(b)); R.vol.update(vBar(b)); } }
    drawLines(); drawMarkers();
  }
  /** Room for the whole day is reserved from the start, so the chart does not jump as bars appear. */
  function frame() { if (R.chart && R.bars.length) R.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-0.5, R.ctx.length - Math.min(R.ctx.length, Math.round(R.bars.length * 0.4)) - 0.5), to: R.ctx.length + R.bars.length + 1 }); }
  function drawLines() {
    if (!R.series) return;
    for (const l of R.lines) R.series.removePriceLine(l); R.lines = [];
    const add = (price, color, title, style = 2) => { if (price > 0) R.lines.push(R.series.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title })); };
    if (R.data?.prev_close) add(R.data.prev_close, css("--dim"), "prev close", 1);
    const p = R.acct.pos, o = R.acct.pending;
    if (exam() || R.finished) {
      if (p) { add(p.entry, css("--accent"), "entry", 0); add(p.stop, css("--down"), "stop"); add(p.target, css("--up"), "target"); }
      else if (o) { add(o.stop, css("--down"), "stop (waiting)"); add(o.target, css("--up"), "target (waiting)"); }
    }
  }
  /** The bar of the day that holds a moment in time, or -1. */
  const barAt = (t) => { const step = R.data?.step || 300; for (let i = 0; i < R.bars.length; i++) if (t >= R.bars[i].time && t < R.bars[i].time + step) return i; return -1; };
  function drawMarkers() {
    if (!R.series) return; const m = [], cur = R.cur;
    const push = (i, long, entry, text, color) => { if (i >= 0 && i <= cur) m.push({ time: sh(R.bars[i].time), position: (entry ? long : !long) ? "belowBar" : "aboveBar", shape: (entry ? long : !long) ? "arrowUp" : "arrowDown", color, text }); };
    for (const t of R.acct.trades) { const long = t.side === "long"; push(t.entry_i, long, true, long ? "Buy" : "Short", css("--accent")); push(t.exit_i, long, false, `Out ${rr(t.r)}`, t.pnl > 0 ? css("--up") : css("--down")); }
    if (R.acct.pos) push(R.acct.pos.entry_i, R.acct.pos.side === "long", true, R.acct.pos.side === "long" ? "Buy" : "Short", css("--accent"));
    // The desk's trades exist only after the day is finished or in review mode (loadAuto refuses otherwise).
    if (R.auto && (R.finished || !exam())) for (const t of R.auto.trades) {
      const long = t.side === "long", col = t.verdict === "allowed" ? css("--ema20") : css("--dim");
      push(barAt(t.time), long, true, `Desk ${long ? "buy" : "short"}`, col); push(barAt(t.exit_time), long, false, `Desk out ${rr(t.r)}`, col);
    }
    if (!exam()) for (const k of R.marks) push(barAt(k.time), k.side !== "short", k.kind !== "exit", k.label || (k.kind === "exit" ? "Exit" : "Entry"), css("--amber") || css("--warn"));
    R.series.setMarkers(m.sort((a, b) => a.time - b.time));
  }

  /* ---------------------------------------------------------------- loading */
  async function loadDays() {
    build(); const U = R.ui, seq = ++R.seq; pause();
    U.sym.value = R.symbol; U.iv.set(R.interval); U.day.textContent = ""; U.day.disabled = true; say(`Looking up the days with ${R.interval} bars for ${R.symbol}…`);
    let d; try { d = await api(`/api/replay/days?symbol=${encodeURIComponent(R.symbol)}&interval=${R.interval}`); } catch (e) { if (seq === R.seq) { R.days = []; clearDay(); say(`The days could not be read: ${e.message}`, "down"); } return; }
    if (seq !== R.seq) return;
    R.days = d.days || [];
    for (const x of R.days) { const o = el("option", null, `${dayLabel(x.day)} · ${x.bars} bars${x.complete ? "" : " (still trading)"}`); o.value = x.day; U.day.append(o); }
    U.day.disabled = !R.days.length;
    U.hint.textContent = `${R.interval === "1m" ? "1-minute bars go back about 7 days" : "5-minute bars go back about 59 days"}. Regular session only. The practice account starts at $${fmt(RpEngine.START, 0)} for every replay and is separate from your paper account: nothing here places an order.`;
    if (!R.days.length) { clearDay(); say(`No ${R.interval} bars were found for ${R.symbol}.`, "down"); return; }
    const want = R.want; R.want = null;
    if (want?.day && !R.days.some((x) => x.day === want.day)) { clearDay(); U.day.selectedIndex = -1; say(`There are no ${R.interval} bars for ${R.symbol} on ${dayLabel(want.day)} any more (${R.interval === "1m" ? "1-minute bars go back about 7 days" : "5-minute bars go back about 59 days"}). Pick another day.`, "down"); return; }
    // Default: the latest finished day.
    const pick = want?.day || (R.days.find((x) => x.complete) || R.days[0]).day;
    U.day.value = pick; loadDay(pick);
  }
  function clearDay() { R.day = ""; R.data = null; R.bars = []; R.ctx = []; R.cur = 0; R.auto = null; R.finished = false; R.acct = RpEngine.create(); if (R.series) { R.series.setData([]); R.vol.setData([]); R.series.setMarkers([]); } drawAll(); }
  async function loadDay(day) {
    const seq = ++R.seq; pause(); say(`Loading ${dayLabel(day)}…`);
    let d; try { d = await api(`/api/replay/day?symbol=${encodeURIComponent(R.symbol)}&interval=${R.interval}&day=${day}`); } catch (e) { if (seq === R.seq) { clearDay(); say(e.message, "down"); } return; }
    if (seq !== R.seq) return;
    R.day = day; R.data = { symbol: d.symbol, interval: d.interval, day: d.day, step: d.step, atr: d.atr, prev_close: d.prev_close };
    R.ctx = d.bars.filter((b) => b.ctx); R.bars = d.bars.filter((b) => !b.ctx);
    start(); loadSessions();
  }
  /** Begin (or begin again) the loaded day in the current mode. */
  function start() {
    pause(); R.acct = RpEngine.create(); R.auto = null; R.finished = false; R.saved = false;
    R.cur = exam() ? 0 : lastIdx();
    if (exam() && R.bars.length) RpEngine.step(R.acct, R.bars[0], 0, R.bars.length === 1);
    R.ui.stop.value = ""; R.ui.target.value = ""; R.ui.summary.hidden = true;
    drawChart(true); frame(); drawAll();
    say(exam() ? "Exam mode: the rest of the day is hidden. Press Play or Step." : `Review mode: the whole day is open.${R.marks.length ? " Your trade is marked on the chart." : ""}`);
    if (!exam()) noteMarks();
  }
  function noteMarks() {
    const out = R.marks.filter((k) => barAt(k.time) < 0);
    if (out.length) say(`Review mode: the whole day is open. ${out.map((k) => (k.kind === "exit" ? "The exit" : "The entry")).join(" and ")} of your trade ${out.length > 1 ? "are" : "is"} outside this day's regular session, so ${out.length > 1 ? "they are" : "it is"} not marked.`);
  }
  async function setMode(v) {
    if (v === R.mode) return;
    if (v === "review" && exam() && R.bars.length && !R.finished && (R.cur > 0 || R.acct.trades.length || R.acct.pos || R.acct.pending)) {
      pause(); if (!(await askConfirm({ title: "Show the whole day?", message: "Review mode shows the rest of the day and ends this practice session without saving it.", confirm: "Show the day", destructive: false }))) return;
    }
    const keep = v === "review" && R.finished; // a finished exam stays on screen (summary, trades) while you look back
    R.mode = v; R.ui.mode.set(v);
    if (!R.bars.length) return drawAll();
    if (keep) { R.cur = lastIdx(); drawChart(true); drawAll(); say("Review mode: scrub back through the day you just traded."); } else { if (v === "exam") R.marks = []; start(); }
  }
  async function restartAsk() {
    if (!R.bars.length) return;
    if (exam() && !R.finished && (R.acct.trades.length || R.acct.pos) && !(await askConfirm({ title: "Restart this day?", message: "Your practice trades on this day are thrown away.", confirm: "Restart", destructive: true }))) return;
    if (exam()) start(); else { pause(); R.cur = 0; drawChart(true); drawAll(); }
  }

  /* ---------------------------------------------------------------- moving through the day */
  function advance(to) {
    if (!R.bars.length) return; to = Math.min(lastIdx(), to); if (to <= R.cur) return;
    const one = to === R.cur + 1; let msg = null;
    while (R.cur < to) {
      R.cur++;
      if (exam() && !R.finished) for (const e of RpEngine.step(R.acct, R.bars[R.cur], R.cur, R.cur === lastIdx())) msg = eventText(e);
    }
    drawChart(!one); drawAll(); if (msg) say(msg.text, msg.cls);
    if (R.cur >= lastIdx()) { pause(); if (exam() && !R.finished) finish(); }
  }
  function eventText(e) {
    if (e.type === "cancel") return { text: e.text, cls: "down" };
    if (e.type === "entry") return { text: `Filled: ${e.pos.side === "long" ? "bought" : "sold short"} ${e.pos.qty} at ${fmt(e.pos.entry)} (the bar's open). Stop ${fmt(e.pos.stop)}, target ${fmt(e.pos.target)}.`, cls: "" };
    const t = e.trade; return { text: `Out at ${fmt(t.exit)} (${t.reason}): ${usd(t.pnl)}, ${rr(t.r)}.`, cls: tone(t.pnl) };
  }
  function play() {
    if (!R.bars.length) return; if (R.cur >= lastIdx()) { if (exam()) return; R.cur = 0; drawChart(true); }
    R.playing = true; clearInterval(R.timer);
    R.timer = setInterval(() => { if (!sectionVisible("replay") || document.hidden) return pause(); advance(R.cur + 1); }, Math.round(1000 / R.speed));
    drawTransport();
  }
  function pause() { R.playing = false; clearInterval(R.timer); R.timer = null; if (R.built) drawTransport(); }
  function finish() {
    R.finished = true; const s = RpEngine.summary(R.acct, R.bars); drawAll();
    say("The day is finished. Your summary is below; you can now ask what the desk would have done.");
    if (s.trades > 0 && !R.saved) { R.saved = true; saveSession(s); }
  }
  async function saveSession(s) {
    try { R.sessions = await api("/api/replay/session", { method: "POST", body: JSON.stringify({ symbol: R.symbol, interval: R.interval, day: R.day, trades: s.trades, total_r: s.total_r, pnl: s.pnl, benchmark_pct: s.benchmark_pct }) }); drawHistory(); }
    catch (e) { R.saved = false; say(`The session could not be saved to your history: ${e.message}`, "down"); }
  }
  async function loadSessions() { try { R.sessions = await api("/api/replay/sessions"); } catch { /* the table says so */ } drawHistory(); }

  /* ---------------------------------------------------------------- practice trading */
  const canTrade = () => exam() && !R.finished && R.bars.length > 0 && R.cur < lastIdx();
  function fillLevels(side) {
    const b = R.bars[R.cur]; if (!b) return;
    // The desk's own day-trade floor: a stop 0.35 of the daily ATR away and a target 1.5 times the risk.
    const risk = Math.max(R.data?.atr ? 0.35 * R.data.atr : 0, b.close * 0.003), d = side === "long" ? 1 : -1;
    R.ui.stop.value = (b.close - d * risk).toFixed(2); R.ui.target.value = (b.close + d * 1.5 * risk).toFixed(2);
    say(`Levels for a ${side === "long" ? "buy" : "short"} filled in: stop ${R.data?.atr ? "0.35 of the daily ATR" : "0.3%"} away, target 1.5 times the risk. Change them as you like.`);
  }
  function place(side) {
    if (!canTrade()) return;
    const b = R.bars[R.cur], r = RpEngine.order(R.acct, { side, stop: parseFloat(R.ui.stop.value), target: parseFloat(R.ui.target.value), risk: parseFloat(R.ui.risk.value) }, b.close);
    if (r.error) { say(r.error, "down"); return; }
    say(`Order placed: ${side === "long" ? "buy" : "sell short"} at the next bar's open.`); drawAcct(); drawLines();
  }

  /* ---------------------------------------------------------------- the desk's rule */
  async function loadAuto() {
    if (!R.bars.length || !(R.finished || !exam())) return;
    const U = R.ui, seq = R.seq; U.auto.disabled = true; U.desk.textContent = ""; U.desk.append(el("div", "dim small", "Running the desk's rule on this day…"));
    try { const d = await api("/api/replay/auto", { method: "POST", body: JSON.stringify({ symbol: R.symbol, interval: R.interval, day: R.day }) }); if (seq !== R.seq || !(R.finished || !exam())) return; R.auto = d; }
    catch (e) { if (seq === R.seq) { U.desk.textContent = ""; U.desk.append(el("div", "msg err small", `The desk's rule could not be run: ${e.message}`)); } drawTransport(); return; }
    drawDesk(); drawMarkers(); drawTransport();
  }

  /* ---------------------------------------------------------------- drawing */
  function drawAll() { if (!R.built) return; drawTransport(); drawBar(); drawAcct(); drawMine(); drawDesk(); drawSummary(); drawHistory(); }
  function drawTransport() {
    const U = R.ui, n = R.bars.length, end = n === 0 || R.cur >= lastIdx();
    U.play.textContent = R.playing ? "Pause" : "Play"; U.play.setAttribute("aria-pressed", String(R.playing));
    U.play.disabled = !n || (end && exam()); U.step.disabled = end; U.restart.disabled = !n;
    U.scrub.max = String(Math.max(0, n - 1)); U.scrub.value = String(R.cur); U.scrub.disabled = !n;
    U.scrub.setAttribute("aria-valuetext", n ? `Bar ${R.cur + 1} of ${n}` : "No day loaded");
    U.scrub.title = exam() ? "Exam mode: forward only" : "Review mode: move freely";
    U.pos.textContent = n ? `Bar ${R.cur + 1} of ${n}${exam() ? " · forward only" : ""}` : "";
    const ok = n > 0 && (R.finished || !exam()); U.auto.disabled = !ok; U.autoHint.hidden = ok;
    const note = $("#replayNote"); if (note) note.textContent = R.day ? `${R.symbol} · ${dayLabel(R.day)} · ${R.interval} · ${exam() ? "exam" : "review"}` : "";
  }
  function drawBar() {
    const b = R.bars[R.cur], U = R.ui;
    U.bar.textContent = b ? `${clock(b.time)}  open ${fmt(b.open)}  high ${fmt(b.high)}  low ${fmt(b.low)}  close ${fmt(b.close)}${R.data?.prev_close ? `  (${pc(((b.close - R.data.prev_close) / R.data.prev_close) * 100)} vs previous close)` : ""}${R.data?.atr ? `  ·  daily ATR ${fmt(R.data.atr)}` : ""}` : "";
  }
  function drawAcct() {
    const U = R.ui, a = R.acct, b = R.bars[R.cur], can = canTrade(), p = a.pos, o = a.pending;
    U.buy.disabled = U.sell.disabled = !can || !!p || !!o; U.fillL.disabled = U.fillS.disabled = !can;
    U.close.hidden = !p; U.close.disabled = !can || a.closeNext; U.cancel.hidden = !o;
    for (const i of [U.stop, U.target, U.risk]) i.disabled = !can || !!p || !!o;
    U.ticketNote.textContent = !R.bars.length ? "Load a day first." : !exam() ? "Practice trading is off in review mode: the whole day is visible. Switch to Exam to practise."
      : R.finished ? "The day is finished." : R.cur >= lastIdx() ? "This is the last bar: there is no next bar to fill an order."
      : o ? `Waiting: ${o.side === "long" ? "buy" : "sell short"} at the next bar's open, stop ${fmt(o.stop)}, target ${fmt(o.target)}, risking $${fmt(o.risk)}.`
      : p ? `${a.closeNext ? "Closing at the next bar's open. " : ""}Exits by themselves at the stop, the target or the last bar.`
      : "Orders fill at the next bar's open. If one bar touches both the stop and the target, the stop counts. A stop fills 0.05% worse than its price.";
    U.acct.textContent = "";
    const kpi = (k, v, c) => { const d = el("div", "rp-kpi"); d.append(el("span", "dim small", k), el("b", `mono ${c || ""}`, v)); U.acct.append(d); };
    if (!exam() && !R.finished) return;
    const open = b ? RpEngine.openPnl(a, b.close) : 0;
    kpi("Account", `$${fmt(a.start + a.realised + open)}`); kpi("Closed P&L", usd(a.realised), tone(a.realised));
    kpi("Position", p ? `${p.side === "long" ? "Long" : "Short"} ${p.qty} from ${fmt(p.entry)}` : "None");
    if (p) kpi("Open P&L", `${usd(open)} (${rr(open / (p.risk * p.qty))})`, tone(open));
    kpi("Trades", String(a.trades.length)); kpi("Total R", rr(a.trades.reduce((s, t) => s + t.r, 0)), tone(a.trades.reduce((s, t) => s + t.r, 0)));
  }
  function table(heads, rows, label) {
    const t = el("table", "bd-table rp-table"), th = el("thead"), hr = el("tr"), tb = el("tbody"); t.setAttribute("aria-label", label);
    for (const h of heads) { const c = el("th", null, h); c.scope = "col"; hr.append(c); }
    for (const r of rows) { const tr = el("tr"); for (const c of r) tr.append(c instanceof Node ? c : el("td", null, c)); tb.append(tr); }
    th.append(hr); t.append(th, tb); const w = el("div", "bd-table-wrap"); w.append(t); return w;
  }
  const td = (text, cls) => el("td", cls, text);
  function drawMine() {
    const U = R.ui, ts = R.acct.trades; U.mine.textContent = "";
    if (!ts.length) { U.mine.append(el("div", "dim small", exam() || R.finished ? "No trades yet." : "Your practice trades appear here in exam mode.")); return; }
    U.mine.append(table(["In", "Side", "Shares", "Entry", "Stop", "Target", "Out", "Exit", "Why", "P&L", "R"], ts.map((t) => [td(clock(t.entry_time), "small"), td(t.side === "long" ? "Long" : "Short", t.side === "long" ? "up" : "down"), td(String(t.qty), "num"),
      td(fmt(t.entry), "num"), td(fmt(t.stop), "num"), td(fmt(t.target), "num"), td(clock(t.exit_time), "small"), td(fmt(t.exit), "num"), td(t.reason, "small"), td(usd(t.pnl), `num ${tone(t.pnl)}`), td(rr(t.r), `num ${tone(t.r)}`)]), "Your practice trades"));
  }
  function drawDesk() {
    const U = R.ui, d = R.auto; U.desk.textContent = "";
    if (!d || !(R.finished || !exam())) return;
    if (!d.trades.length) { U.desk.append(el("div", "dim small", "The desk's candle-signal rule found no trade on this day.")); U.desk.append(el("p", "dim tiny", d.note)); return; }
    const sure = d.allowed, all = d.all;
    U.desk.append(el("p", "small", `The rule would have taken ${all.trades} trade${all.trades === 1 ? "" : "s"} (${rr(all.total_r)} in total). With today's desk filters ${sure.trades} would have traded for certain${sure.trades ? ` (${rr(sure.total_r)})` : ""}; the others are blocked or would need an ML grade.`));
    U.desk.append(table(["In", "Pattern", "Side", "Entry", "Stop", "Target", "Out", "Exit", "Why", "R", "Today's filters"], d.trades.map((t) => [td(clock(t.time + (R.data?.step || 300)), "small"), td(t.label, "small"), td(t.side === "long" ? "Long" : "Short", t.side === "long" ? "up" : "down"),
      td(fmt(t.entry), "num"), td(fmt(t.stop), "num"), td(fmt(t.target), "num"), td(clock(t.exit_time), "small"), td(fmt(t.exit), "num"), td(t.reason === "time" ? "time limit" : t.reason, "small"), td(rr(t.r), `num ${tone(t.r)}`),
      td(t.why, `small wrap rp-why ${t.verdict === "allowed" ? "up" : t.verdict === "blocked" ? "down" : ""}`)]), "The desk's trades on this day"));
    U.desk.append(el("p", "dim tiny", d.note));
  }
  function drawSummary() {
    const U = R.ui; U.summary.hidden = !R.finished; if (!R.finished) return;
    const s = RpEngine.summary(R.acct, R.bars); U.summary.textContent = ""; U.summary.append(el("h3", "rp-h", "How the day went"));
    const g = el("div", "rp-kpis"), kpi = (k, v, c) => { const d = el("div", "rp-kpi"); d.append(el("span", "dim small", k), el("b", `mono ${c || ""}`, v)); g.append(d); };
    kpi("Trades", String(s.trades)); kpi("Won", s.win_pct == null ? "—" : `${fmt(s.win_pct, 0)}%`); kpi("Total R", rr(s.total_r), tone(s.total_r));
    kpi("P&L", `${usd(s.pnl)} (${pc(s.pnl_pct)})`, tone(s.pnl)); kpi("Largest drop", `${fmt(s.max_dd_pct, 2)}%`); kpi("Buy at the open, sell at the close", s.benchmark_pct == null ? "—" : `${pc(s.benchmark_pct)} (${usd(s.benchmark_usd)})`, tone(s.benchmark_pct));
    U.summary.append(g);
    const diff = s.benchmark_pct == null ? null : s.pnl_pct - s.benchmark_pct;
    U.summary.append(el("p", "small", s.trades === 0 ? `You took no trade. Holding ${R.symbol} from the open to the close made ${pc(s.benchmark_pct)}. A day without trades is not added to your history.`
      : diff == null ? "" : diff > 0 ? `You did ${fmt(diff, 2)} percentage points better than simply buying at the open and selling at the close.` : `Simply buying at the open and selling at the close did ${fmt(-diff, 2)} percentage points better than you.`));
  }
  function drawHistory() {
    const U = R.ui; if (!U.hist) return; U.hist.textContent = ""; const h = R.sessions;
    if (!h) { U.hist.append(el("div", "dim small", "Your finished practice sessions appear here.")); return; }
    if (!h.sessions.length) { U.hist.append(el("div", "dim small", "No finished practice session yet. Finish a day in exam mode with at least one trade and it is added here.")); return; }
    const m = h.summary;
    U.hist.append(el("p", "small", `Last ${m.sessions} session${m.sessions === 1 ? "" : "s"}: ${rr(m.total_r)} in total, ${m.positive} of ${m.with_trades} ended positive, ${m.beat_benchmark} beat buying at the open and selling at the close.`));
    U.hist.append(table(["Practised", "Symbol", "Day", "Bars", "Trades", "Total R", "P&L", "Buy and hold", "Better than buy and hold?"], h.sessions.map((s) => { const mine = s.pnl / 100, b = s.benchmark_pct;
      return [td(new Date(s.created_at * 1000).toLocaleDateString([], { day: "numeric", month: "short" }), "small"), td(s.symbol, "sym"), td(s.day, "small"), td(s.interval, "small"), td(String(s.trades), "num"), td(rr(s.total_r), `num ${tone(s.total_r)}`),
        td(`${usd(s.pnl)} (${pc(mine)})`, `num ${tone(s.pnl)}`), td(pc(b), `num ${tone(b)}`), td(b == null ? "—" : mine > b ? "Yes" : "No", b == null ? "" : mine > b ? "up" : "down")]; }), "Practice history"));
    U.hist.append(el("p", "dim tiny", "Newest first. P&L is on the $10,000 practice account; buy and hold is the same day from the open to the close."));
  }

  /* ---------------------------------------------------------------- entry points */
  /** Open a symbol and day in review mode with marks: [{ time (seconds), price, kind: "entry" | "exit", side, label }]. */
  window.openReplay = function openReplay({ symbol, day, interval = "5m", marks = [] } = {}) {
    if (!symbol || !day) return false;
    pause(); R.symbol = String(symbol).toUpperCase(); R.interval = interval === "1m" ? "1m" : "5m"; R.mode = "review";
    R.marks = (Array.isArray(marks) ? marks : []).filter((k) => k && Number.isFinite(k.time)); R.want = { day };
    if (R.built) R.ui.mode.set("review");
    navigate("replay");
    if (!sectionVisible("replay")) { R.want = null; showBanner("The Replay screen is not in the menu yet."); return false; }
    return true;
  };
  document.addEventListener("section", (e) => {
    if (e.detail !== "replay") { if (R.playing && !sectionVisible("replay")) pause(); return; }
    build();
    if (R.want || !R.days.length) loadDays(); else { drawAll(); loadSessions(); }
  });
})();
