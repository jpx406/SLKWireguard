"use strict";
/* Journal, automatic half: every closed paper trade from GET /api/tradelog (date, symbol, side, source, plan, entry,
   exit, P&L, R, exit reason), newest first, with a free-text note per trade (PUT /api/tradelog/note) and summary
   stats on top. The manual journal below it (form + table in app.js) is untouched.
   Tags: every trade takes "setup" and "mistake" tags (PUT /api/tradelog/tags). The Review block on top shows results
   per tag, source, hour and weekday (computed on the server, d.review), what the worst mistakes cost, and a filter for
   the list. The "chart" link of a row opens that day in the Replay screen (openReplay in replay.js) in review mode. */

state.tradeLog = { data: null, err: null, filter: "all", open: true };
const TL_TAG_MAX = 6, TL_TAG_LEN = 30;
const TL_GROUPS = [["setup", "Setup", "tlSetupList"], ["mistake", "Mistake", "tlMistakeList"]];
const tlNorm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

/** Which trades the filter keeps. Values: all | win | loss | untagged | setup:<tag> | mistake:<tag> | source:<id>. */
function tlMatch(t, f) {
  if (!f || f === "all") return true;
  if (f === "win") return (t.pnl ?? 0) > 0;
  if (f === "loss") return (t.pnl ?? 0) <= 0;
  if (f === "untagged") return !(t.setup || []).length && !(t.mistake || []).length;
  const i = f.indexOf(":"), kind = f.slice(0, i), v = f.slice(i + 1);
  if (kind === "source") return t.source === v;
  return (t[kind] || []).includes(v);
}
function tlSetFilter(f) { state.tradeLog.filter = f; renderTradeLog(true); }

/** The Review block and the filter row are built here (index.html only has the stats line and the list). */
function tlHosts() {
  const stats = $("#tradeLogStats"), list = $("#tradeLog"); if (!stats || !list) return {};
  let rev = $("#tradeLogReview"), fil = $("#tradeLogFilter");
  if (!rev) { rev = el("section", "jr-review"); rev.id = "tradeLogReview"; rev.setAttribute("aria-label", "Review of your closed paper trades"); const j = stats.closest(".journal") || stats.parentNode; j.insertBefore(rev, j.firstChild); }
  if (!fil) { fil = el("div", "jr-filter"); fil.id = "tradeLogFilter"; list.parentNode.insertBefore(fil, list); }
  for (const [, , id] of TL_GROUPS) if (!document.getElementById(id)) { const dl = document.createElement("datalist"); dl.id = id; document.body.append(dl); }
  return { rev, fil };
}
function tlLineTable(title, rows, first, empty) {
  const box = el("div", "jr-rev-box"); box.append(el("h4", null, title));
  if (!rows.length) { box.append(el("div", "dim small", empty)); return box; }
  const t = el("table"), th = el("thead"), hr = el("tr"), tb = el("tbody"); t.setAttribute("aria-label", title);
  for (const h of [first, "Trades", "Won", "P&L", "Avg R"]) { const c = el("th", null, h); c.scope = "col"; hr.append(c); }
  for (const r of rows) { const tr = el("tr"); tr.append(el("td", null, r.label), el("td", "num", String(r.trades)), el("td", "num", r.win_pct == null ? "—" : `${fmt(r.win_pct, 0)}%`), el("td", `num ${tlCls(r.pnl)}`, tlMoney(r.pnl)), el("td", `num ${tlCls(r.avg_r)}`, tlR(r.avg_r))); tb.append(tr); }
  th.append(hr); t.append(th, tb); const w = el("div", "bd-table-wrap"); w.append(t); box.append(w); return box;
}
function renderTradeReview() {
  const { rev, fil } = tlHosts(), T = state.tradeLog, d = T.data; if (!rev) return;
  const r = d && d.review, trades = (d && d.trades) || [];
  rev.hidden = !r || !trades.length; fil.hidden = !trades.length; if (!r || !trades.length) { rev.textContent = ""; fil.textContent = ""; return; }
  // Suggestions for the tag inputs: tags already used first, then the usual ones.
  for (const [g, , id] of TL_GROUPS) { const dl = document.getElementById(id); dl.textContent = ""; for (const s of (r.suggestions && r.suggestions[g]) || []) { const o = document.createElement("option"); o.value = s; dl.append(o); } }
  if (!rev.contains(document.activeElement)) {
    rev.textContent = ""; rev.append(el("h3", null, "Review"));
    const nudge = el("p", `jr-nudge ${r.untagged ? "warn" : ""}`, `Untagged trades: ${r.untagged}`); nudge.append(el("span", "dim small", r.untagged ? ` of ${r.trades}. Tag the setup and the mistake (or "none") so the tables below can tell you what works. ` : ` of ${r.trades}. Every trade is tagged. `));
    if (r.untagged) { const b = el("button", "ghost small", "Show the untagged trades"); b.type = "button"; b.style.minHeight = "32px"; b.onclick = () => tlSetFilter("untagged"); nudge.append(b); }
    rev.append(nudge);
    const hasMistakes = r.by_mistake.some((m) => m.key !== "none");
    if (r.worst_mistakes.length) { rev.append(el("p", "small", r.worst_mistakes.length === 1 ? "The mistake that cost the most:" : `The ${r.worst_mistakes.length} mistakes that cost the most:`)); const ul = el("ul", "small"); for (const w of r.worst_mistakes) ul.append(el("li", null, w.text)); rev.append(ul); }
    else rev.append(el("p", "small dim", hasMistakes ? "No mistake tag has lost money in total so far." : "No mistake tags yet: tag the trades where something went wrong and this block says what each mistake cost."));
    const det = el("details"); det.open = T.open; det.ontoggle = () => { T.open = det.open; };
    det.append(el("summary", "small", "Results by setup, mistake, source, hour and weekday"));
    const grid = el("div", "jr-rev-grid");
    grid.append(tlLineTable("By setup", r.by_setup, "Setup", "No setup tags yet."), tlLineTable("By mistake", r.by_mistake, "Mistake", "No mistake tags yet."), tlLineTable("By source", r.by_source, "Source", "No trades."),
      tlLineTable("By hour entered (New York)", r.by_hour, "Hour", "No trades."), tlLineTable("By weekday entered", r.by_weekday, "Day", "No trades."));
    det.append(grid, el("p", "dim tiny", r.note)); rev.append(det);
  }
  // The filter for the list.
  if (!fil.contains(document.activeElement) || !fil.firstChild) {
    fil.textContent = ""; const lab = el("label", "small", "Show "), sel = el("select"); sel.id = "tradeLogFilterSel";
    const opt = (parent, v, text) => { const o = el("option", null, text); o.value = v; parent.append(o); };
    const grp = (label, items) => { if (!items.length) return; const g = document.createElement("optgroup"); g.label = label; for (const [v, text] of items) opt(g, v, text); sel.append(g); };
    opt(sel, "all", "all trades"); opt(sel, "win", "winners"); opt(sel, "loss", "losers"); opt(sel, "untagged", `untagged (${r.untagged})`);
    grp("Setup", r.by_setup.map((x) => [`setup:${x.key}`, `${x.label} (${x.trades})`])); grp("Mistake", r.by_mistake.map((x) => [`mistake:${x.key}`, `${x.label} (${x.trades})`])); grp("Source", r.by_source.map((x) => [`source:${x.key}`, `${x.label} (${x.trades})`]));
    if (![...sel.options].some((o) => o.value === T.filter)) T.filter = "all";
    sel.value = T.filter; sel.onchange = () => tlSetFilter(sel.value);
    lab.append(sel); fil.append(lab);
    const cnt = el("span", "dim small"); cnt.id = "tradeLogFilterCount"; cnt.setAttribute("role", "status"); fil.append(cnt);
  }
  const cnt = $("#tradeLogFilterCount"); if (cnt) cnt.textContent = T.filter === "all" ? "" : `${trades.filter((t) => tlMatch(t, T.filter)).length} of ${trades.length} trades`;
}

/** The two tag groups of one trade: chips (press one to remove it) and a small input with suggestions. */
function tlTagCell(t, when) {
  const td = el("td", "tl-tags-td"), status = el("span", "tiny dim tl-saved"); status.setAttribute("role", "status"); let busy = false;
  const save = async (next, focusGroup) => {
    if (busy) return; busy = true; status.textContent = "saving…"; status.className = "tiny dim tl-saved";
    try {
      const r = await api("/api/tradelog/tags", { method: "PUT", body: JSON.stringify({ id: t.id, setup: next.setup, mistake: next.mistake }) });
      t.setup = r.setup || []; t.mistake = r.mistake || []; if (r.review && state.tradeLog.data) state.tradeLog.data.review = r.review;
      const had = td.contains(document.activeElement); // keep the keyboard in this cell, but never pull it back after the user moved on
      draw(); status.textContent = "saved"; setTimeout(() => { if (status.textContent === "saved") status.textContent = ""; }, 2500);
      renderTradeReview(); if (had) td.querySelector(`input[data-g="${focusGroup}"]`)?.focus();
    } catch (e) { status.textContent = `not saved: ${e.message}`; status.className = "tiny down tl-saved"; }
    busy = false;
  };
  const draw = () => {
    td.textContent = "";
    for (const [g, label, listId] of TL_GROUPS) {
      const row = el("div", "tl-tags"), cur = t[g] || []; row.append(el("span", "dim tiny", label));
      for (const tag of cur) {
        const chip = el("button", `tl-chip ${g}`, tag); chip.type = "button"; chip.title = "Remove this tag"; chip.setAttribute("aria-label", `Remove the ${g} tag "${tag}" from the ${t.symbol} trade closed ${when}`);
        chip.onclick = () => save({ setup: t.setup || [], mistake: t.mistake || [], [g]: cur.filter((x) => x !== tag) }, g); row.append(chip);
      }
      const inp = el("input", "tl-tag-in"); inp.type = "text"; inp.maxLength = TL_TAG_LEN; inp.placeholder = "add"; inp.dataset.g = g; inp.setAttribute("list", listId); inp.autocapitalize = "none";
      inp.setAttribute("aria-label", `Add a ${g} tag to the ${t.symbol} trade closed ${when}`);
      const add = () => {
        const fresh = inp.value.split(",").map(tlNorm).filter(Boolean); if (!fresh.length) return; inp.value = "";
        let next = [...new Set([...cur, ...fresh])]; if (g === "mistake" && next.length > 1) next = next.filter((x) => x !== "none");
        if (next.length > TL_TAG_MAX) { status.textContent = `At most ${TL_TAG_MAX} ${g} tags on one trade.`; status.className = "tiny down tl-saved"; return; }
        if (next.length === cur.length && next.every((x) => cur.includes(x))) return;
        save({ setup: t.setup || [], mistake: t.mistake || [], [g]: next }, g);
      };
      inp.onchange = add; inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } };
      if (cur.length < TL_TAG_MAX) row.append(inp);
      td.append(row);
    }
    td.append(status);
  };
  draw(); return td;
}
/** The "chart" link: the trade's entry day in the Replay screen, review mode, with the entry and exit marked. */
function tlChartBtn(t, when) {
  if (typeof openReplay !== "function" || !t.opened_at) return null;
  const b = el("button", "linklike tl-chart", "chart"); b.type = "button"; b.title = "Open this day in Replay with the entry and exit marked";
  b.setAttribute("aria-label", `Open the chart of the ${t.symbol} trade closed ${when} in Replay`);
  b.onclick = () => { const short = t.side === "short", marks = [{ time: t.opened_at, price: t.entry, kind: "entry", side: t.side, label: short ? "Sold short" : "Bought" }];
    if (t.closed_at) marks.push({ time: t.closed_at, price: t.exit, kind: "exit", side: t.side, label: `Out ${tlR(t.r)}` });
    openReplay({ symbol: t.symbol, day: t.day_opened || t.day, interval: "5m", marks }); };
  return b;
}

async function loadTradeLog() {
  const T = state.tradeLog;
  try { T.data = await api("/api/tradelog"); T.err = null; } catch (e) { T.err = e.message; }
  renderTradeLog();
}

const tlDate = (t) => (t.closed_at ? new Date(t.closed_at * 1000).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : t.day || "—");
const tlR = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${fmt(v, 2)}R`);
const tlMoney = (v) => (v == null ? "—" : `${v < 0 ? "-" : v > 0 ? "+" : ""}$${fmt(Math.abs(v))}`);
const tlCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

function renderTradeLog(force = false) {
  const host = $("#tradeLog"), statsBox = $("#tradeLogStats"), T = state.tradeLog; if (!host || !statsBox) return;
  // Do not redraw under someone who is typing a note or a tag.
  if (!force && host.contains(document.activeElement) && document.activeElement.matches("input.tl-note, input.tl-tag-in")) return;
  host.innerHTML = ""; statsBox.innerHTML = ""; renderTradeReview();
  if (T.err) { host.append(el("div", "msg err small", `The trade log could not be read: ${T.err}`)); return; }
  const d = T.data; if (!d) { host.append(el("div", "dim small pad", "Loading…")); return; }
  const s = d.stats || {}, trades = [...(d.trades || [])].sort((a, b) => (b.closed_at || 0) - (a.closed_at || 0));
  const add = (k, v, c) => { const sp = el("span", null, `${k} `); sp.append(el("b", c || "", String(v))); statsBox.append(sp); };
  add("Closed trades", s.trades ?? trades.length);
  add("Win rate", s.win_pct == null ? "—" : `${fmt(s.win_pct, 0)}%`);
  add("Total P&L", tlMoney(s.pnl ?? 0), tlCls(s.pnl));
  add("Profit factor", s.profit_factor == null ? "—" : s.profit_factor >= 99 ? "∞" : fmt(s.profit_factor, 2));
  add("Avg R", s.avg_r == null ? "—" : `${tlR(s.avg_r)}${s.r_low != null && s.r_high != null ? ` (${tlR(s.r_low)} … ${tlR(s.r_high)})` : ""}`, tlCls(s.avg_r));
  if (!trades.length) { host.append(el("div", "dim small pad", `No closed paper trades in the last ${d.days ?? 120} days. They appear here by themselves as positions close.`)); return; }
  const tb = el("tbody"), shown = trades.filter((t) => tlMatch(t, T.filter));
  if (!shown.length) { host.append(el("div", "dim small pad", "No trade matches this filter. Choose “all trades” above to see the whole list.")); return; }
  for (const t of shown) {
    const tr = el("tr"), short = t.side === "short", when = tlDate(t);
    const note = el("input", "tl-note"); note.type = "text"; note.maxLength = 600; note.value = t.note || ""; note.placeholder = "Add a note"; note.setAttribute("aria-label", `Note for the ${t.symbol} trade closed ${tlDate(t)}`);
    const status = el("span", "tiny dim tl-saved"); status.setAttribute("role", "status");
    const save = async () => {
      const text = note.value.trim(); if (text === (t.note || "")) return;
      status.textContent = "saving…"; status.className = "tiny dim tl-saved";
      try { await api("/api/tradelog/note", { method: "PUT", body: JSON.stringify({ id: t.id, note: text }) }); t.note = text; status.textContent = "saved"; setTimeout(() => { if (status.textContent === "saved") status.textContent = ""; }, 2500); }
      catch (e) { status.textContent = `not saved: ${e.message}`; status.className = "tiny down tl-saved"; }
    };
    note.onchange = save; note.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); note.blur(); } };
    const noteTd = el("td", "tl-note-td"); noteTd.append(note, status);
    const cells = [el("td", "small", tlDate(t)), el("td", "sym", t.symbol), el("td", short ? "down" : "up", short ? "Short" : "Long"), el("td", "small", t.source_label || t.source || "—"), el("td", "small wrap tl-plan", t.plan || "—"),
      el("td", "num", fmt(t.entry)), el("td", "num", fmt(t.exit)), el("td", `num ${tlCls(t.pnl)}`, tlMoney(t.pnl)), el("td", `num ${tlCls(t.r)}`, tlR(t.r)), el("td", "small", t.exit_reason || "—"), tlTagCell(t, when), noteTd];
    const chart = tlChartBtn(t, when); if (chart) cells[1].append(" ", chart);
    cells[4].title = t.plan || ""; tr.append(...cells); tb.append(tr);
  }
  const table = el("table", "bd-table tl-table"), thead = el("thead"), hr = el("tr");
  for (const h of ["Closed", "Symbol", "Side", "Source", "Plan", short2("Entry", "sold short at for shorts"), short2("Exit", "covered at for shorts"), "P&L", "R", "Exit reason", short2("Tags", "press a tag to remove it; type to add one"), "Your note"]) hr.append(h instanceof Node ? h : el("th", null, h));
  thead.append(hr); table.append(thead, tb);
  const wrap = el("div", "bd-table-wrap"); wrap.append(table); host.append(wrap);
  host.append(el("div", "dim tiny pad", `Newest first, last ${d.days ?? 120} days${(d.trades || []).length >= 500 ? " (the latest 500 trades)" : ""}. R uses the stop the trade started with; a trade without a stop has no R. For a short, Entry is the price sold short at and Exit the price covered at. Notes save when you leave the field. Tags: type one and press Enter (or pick a suggestion); press a tag to remove it.`));
}
function short2(label, hint) { const th = el("th", null, label); th.title = hint; return th; }

document.addEventListener("section", (e) => { if (e.detail === "journal") loadTradeLog(); });
