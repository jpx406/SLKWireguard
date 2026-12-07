"use strict";
/* One settings source of truth, shown the same way everywhere. deskSummaryEl() returns the sentence with the limits and
   thresholds in force (from GET /api/config); pages append it instead of quoting their own numbers. The admin opens
   the editor from it. */
state.desk = { data: null, at: 0, loading: null };
async function loadDeskConfig(force) {
  if (!force && state.desk.data && Date.now() - state.desk.at < 30000) return state.desk.data;
  state.desk.loading ??= api("/api/config").then((d) => { state.desk.data = d; state.desk.at = Date.now(); return d; }).finally(() => { state.desk.loading = null; });
  return state.desk.loading;
}
/** The shared line. Fills itself in; every copy on screen updates when the config changes. */
function deskSummaryEl() {
  const box = el("div", "desk-line small"); box.setAttribute("role", "note");
  const paint = (d) => {
    box.textContent = ""; const off = d.sources.filter((s) => s.off);
    box.append(el("b", null, d.mode === "full" ? "Desk limits · " : "Swing desk · "), el("span", null, d.summary));
    if (d.mode !== "full") box.append(el("span", "dim", " Day-trading screens (Monitor, Options Flow, ML Signals, Replay, Crypto) are hidden."));
    if (off.length) box.append(el("span", "desk-off", ` Switched off: ${off.map((s) => s.label).join(", ")}.`));
    if (state.me?.role === "admin") { const b = el("button", "linklike", "Change"); b.type = "button"; b.onclick = openDeskConfig; box.append(" ", b); }
  };
  box.dataset.desk = "1"; box._paint = paint;
  if (state.desk.data) paint(state.desk.data); else box.textContent = "Desk limits: loading…";
  loadDeskConfig().then(paint).catch(() => { box.textContent = ""; });
  return box;
}
function repaintDeskLines() { for (const n of document.querySelectorAll("[data-desk]")) if (n._paint && state.desk.data) n._paint(state.desk.data); }

const DESK_FIELDS = [
  ["Risk gate (automatic entries only; manual trades are never blocked)", [
    ["max_trades_per_day", "Automatic entries per day", "1"], ["max_concurrent", "Open positions and orders at once", "1"], ["max_entries_per_symbol_per_day", "Entries per symbol per day", "1"],
    ["cooldown_after_stop_min", "Minutes to wait after a stop on a symbol", "5"], ["daily_loss_halt_pct", "Stop new entries when the day is down this % of equity", "0.25"], ["weekly_loss_halt_pct", "…or the week is down this %", "0.5"]]],
  ["Order engine", [
    ["confirm_minutes", "Breakouts: bar size that must close beyond the trigger (minutes)", "1"], ["max_chase_atr", "Do not chase past the trigger by more than (× daily ATR)", "0.05"], ["risk_min_pct", "Skip a trade that risks less than this % of equity", "0.05"],
    ["max_notional_pct", "Largest position, % of equity", "1"], ["signal_min_stop_atr", "Candle signals: pattern stop at least (× chart ATR)", "0.25"], ["signal_min_stop_pct", "…and at least this % of price", "0.1"],
    ["stop_slippage_pct", "A stop fills this % worse than its price", "0.01"], ["commission_per_share", "Commission per share ($)", "0.001"], ["max_bar_age_min", "No instant fill when the last trade is older than (minutes)", "1"]]],
  ["Forecast range (swing plans)", [["range_min_reach_pct", "Skip a plan whose target has less than this % chance of being reached (0 = never skip)", "0.5"], ["range_kronos_per_scan", "Kronos range runs per scan (paid; 0 = built-in only)", "1"]]],
  ["Copy desk (insider / fund plans are swing trades)", [["copy_stop_atr", "Stop (× daily ATR)", "0.25"], ["copy_min_rr", "Target (× the risk)", "0.5"], ["copy_hold_days", "Close after (sessions)", "1"]]],
];
// The alert kinds of src/deskcfg.ts (ALERT_EVENTS), in the words the dialog uses.
const DESK_ALERT_EVENTS = [["halt", "Loss halt or kill switch"], ["fill", "An automatic order filled"], ["exit", "An automatic position closed (with P&L and R)"],
  ["routine", "A scan routine failed, was skipped, or hit the spend cap"], ["guard", "The edge guard paused a horizon, or a source was switched off"], ["summary", "End-of-day summary"]];
async function openDeskConfig() {
  let d; try { d = await loadDeskConfig(true); } catch (e) { showBanner(e.message); return; }
  let dlg = document.getElementById("deskDlg");
  if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "deskDlg"; dlg.className = "dlg desk-dlg"; dlg.setAttribute("aria-label", "Desk limits and switches"); document.body.append(dlg); }
  dlg.textContent = ""; const c = d.config, f = el("form", "desk-form"); f.method = "dialog";
  f.append(el("h3", null, "Desk limits and switches"), el("p", "dim small", "One set of numbers for every automatic path: scan routines, copy desk, chart autopilot, Deep Analysis and the strategy auto-trader. A halt stops new entries only; open positions keep their stops and targets."));
  // What kind of desk this is: the first and biggest choice.
  { const fs = el("fieldset"); fs.append(el("legend", null, "Mode")); const mk = (val, title, text) => { const l = el("label", "check small desk-mode"); const i = el("input"); i.type = "radio"; i.name = "desk_mode"; i.value = val; i.checked = (c.desk_mode || "swing") === val; l.append(i, el("span", null, " "), el("b", null, title), el("span", null, ` ${text}`)); return l; };
    fs.append(mk("swing", "Swing (recommended).", "Trades are held for days. Only swing plans are traded automatically; candle-signal day trades and the intraday routines are off; new trades are held, not closed at 15:55; the day-trading screens are hidden. The after-close swing scan is switched on."),
      mk("full", "Day trading and swing.", "Everything is available: intraday routines, candle signals, the monitor, options flow and the other day-trading screens. More moving parts, and on the desk's own measurements the day-trade entries have not shown an edge."));
    f.append(fs); }
  for (const [title, fields] of DESK_FIELDS) { const fs = el("fieldset"); fs.append(el("legend", null, title)); const grid = el("div", "desk-grid");
    for (const [k, label, step] of fields) { const l = el("label", "field small"); l.append(el("span", null, label)); const i = el("input"); i.type = "number"; i.name = k; i.step = step; i.min = d.bounds[k][0]; i.max = d.bounds[k][1]; i.value = c[k]; i.inputMode = "decimal"; l.append(i); grid.append(l); }
    fs.append(grid); f.append(fs); }
  const sw = el("fieldset"); sw.append(el("legend", null, "Switches (off until their own results earn them back)"));
  const chk = (name, label, val) => { const l = el("label", "check small"); const i = el("input"); i.type = "checkbox"; i.name = name; i.checked = val; l.append(i, el("span", null, ` ${label}`)); return l; };
  sw.append(chk("range_adjust", "Forecast range may widen a swing stop and skip a target that is out of reach (only from a model with a record; see Kronos)", c.range_adjust), chk("swing_redflag", "Red-flag check on every swing pick: no trade with earnings within a week, a new share offering, a guidance cut, a legal blow, a halt or a going-concern warning", c.swing_redflag), chk("swing_ml_check", "Swing model check on every swing pick: a model with a proven edge that is confident against the pick stops it (see ML Signals; a model without a proven edge stops nothing)", c.swing_ml_check), chk("swing_requires_deep", "A swing plan is traded only after a fresh Deep Analysis agrees (manager Buy / Overweight and trader Buy)", c.swing_requires_deep), chk("kronos_gate", "Kronos may veto chart signals", c.kronos_gate), chk("crypto_autotrade", "Automatic crypto trades", c.crypto_autotrade), chk("exit_scale", "Day trades: sell half at +1R, stop to break-even, trail the rest (off = fixed stop and target)", c.exit_model === "scale"));
  const txt = (name, label, val, hint) => { const l = el("label", "field small"); l.append(el("span", null, label)); const i = el("input"); i.type = "text"; i.name = name; i.value = val; i.spellcheck = false; l.append(i, el("span", "dim", hint)); return l; };
  sw.append(txt("candle_grades_allowed", "ML grades the chart autopilot may trade", c.candle_grades_allowed.join(", "), "A, B, C (empty = none)"), txt("candle_patterns_blocked", "Patterns never traded", c.candle_patterns_blocked.join(", "), "pattern ids, comma separated"),
    txt("candle_patterns_research", "Patterns traded without a grade (research bucket)", c.candle_patterns_research.join(", "), "pattern ids"), txt("signal_blackout_ny", "No candle-signal entries (New York time)", c.signal_blackout_ny.join(", "), "HH:MM-HH:MM"));
  f.append(sw);
  const src = el("fieldset"); src.append(el("legend", null, "Sources (kill switch per part of the desk)")); for (const s of d.sources) src.append(chk(`src_${s.id}`, s.label, !s.off)); f.append(src);
  // Alerts out of the app, the optional Alpaca PAPER mirror, and the nightly database clean-up. The status lines load after the dialog opens.
  const al = el("fieldset"); al.append(el("legend", null, "Alerts (Telegram or a webhook)"));
  for (const [id, label] of DESK_ALERT_EVENTS) al.append(chk(`alert_${id}`, label, (c.alert_events || []).includes(id)));
  const alLine = el("p", "dim small", "Checking which channels are set…"), alHow = el("p", "dim small", "Channels are Worker secrets, set once from a terminal: wrangler secret put TELEGRAM_BOT_TOKEN and wrangler secret put TELEGRAM_CHAT_ID for Telegram; wrangler secret put ALERT_WEBHOOK_URL for a webhook. The values are never shown here.");
  const alTest = el("button", "ghost small", "Send a test alert"), alOut = el("span", "dim small"); alTest.type = "button"; alOut.setAttribute("role", "status");
  const chText = (r) => Object.entries(r || {}).map(([k, v]) => `${k === "telegram" ? "Telegram" : "Webhook"}: ${v.ok ? "sent" : `failed (${v.error || "unknown"})`}`).join(" · ");
  alTest.onclick = async () => { alTest.disabled = true; alOut.textContent = " Sending…"; try { const r = await api("/api/alerts/test", { method: "POST" }); alOut.textContent = ` ${chText(r.channels) || r.detail || "Nothing was sent."}`; } catch (e) { alOut.textContent = ` ${e.message}`; } alTest.disabled = false; };
  const alRow = el("div", "row gap"); alRow.append(alTest, alOut); al.append(alLine, alHow, alRow); f.append(al);
  const bk = el("fieldset"); bk.append(el("legend", null, "Alpaca paper mirror (off by default)"));
  const bkLine = el("p", "dim small", "Simulator vs Alpaca paper: loading…");
  bk.append(chk("broker_mirror", "Also send automatic paper orders to your Alpaca PAPER account to compare fills. Paper account only; the app cannot reach a live account.", !!c.broker_mirror), bkLine); f.append(bk);
  const hk = el("fieldset"); hk.append(el("legend", null, "Database housekeeping"));
  const hkLine = el("p", "dim small", "Loading…"), hkRun = el("button", "ghost small", "Clean up now"); hkRun.type = "button";
  hkRun.onclick = async () => { hkRun.disabled = true; try { hkLine.textContent = (await api("/api/housekeeping/run", { method: "POST" })).summary; } catch (e) { hkLine.textContent = e.message; } hkRun.disabled = false; };
  hk.append(hkLine, el("p", "dim small", "Every night at 03:00 New York time old log lines and caches are deleted and the long text of old reports is emptied. Trades, orders, plan outcomes, the journal and theses are never deleted."), hkRun); f.append(hk);
  api("/api/alerts").then((a) => { const on = [a.channels.telegram && "Telegram", a.channels.webhook && "a webhook"].filter(Boolean), last = a.recent && a.recent[0];
    alLine.textContent = `${on.length ? `Alerts go to ${on.join(" and ")}.` : "No channel is set yet, so nothing is sent."}${last ? ` Last alert ${new Date(last.at * 1000).toLocaleString()}: ${last.title} (${chText(last.channels) || "not sent"}).` : ""}`; }).catch((e) => { alLine.textContent = e.message; });
  api("/api/broker").then((b) => { bkLine.textContent = b.summary; }).catch((e) => { bkLine.textContent = e.message; });
  api("/api/housekeeping").then((h) => { hkLine.textContent = h.summary; }).catch((e) => { hkLine.textContent = e.message; });
  const bar = el("div", "row gap"), save = el("button", "primary small", "Save"), reset = el("button", "ghost small", "Back to defaults"), close = el("button", "ghost small", "Cancel"); save.type = "submit"; reset.type = "button"; close.type = "button";
  bar.append(save, reset, close); f.append(bar); dlg.append(f);
  const done = (r) => { state.desk.data = r; state.desk.at = Date.now(); repaintDeskLines(); dlg.close(); document.dispatchEvent(new CustomEvent("deskconfig")); };
  close.onclick = () => dlg.close();
  reset.onclick = async () => { try { done(await api("/api/config", { method: "PUT", body: JSON.stringify({ reset: true }) })); } catch (e) { showBanner(e.message); } };
  f.onsubmit = async (ev) => { ev.preventDefault(); const q = (n) => f.querySelector(`[name="${n}"]`), list = (n) => q(n).value.split(",").map((x) => x.trim()).filter(Boolean), cfg = {};
    for (const [, fields] of DESK_FIELDS) for (const [k] of fields) cfg[k] = Number(q(k).value);
    cfg.desk_mode = f.querySelector('input[name="desk_mode"]:checked')?.value || "swing";
    cfg.swing_requires_deep = q("swing_requires_deep").checked; cfg.swing_redflag = q("swing_redflag").checked; cfg.swing_ml_check = q("swing_ml_check").checked; cfg.range_adjust = q("range_adjust").checked;
    cfg.kronos_gate = q("kronos_gate").checked; cfg.crypto_autotrade = q("crypto_autotrade").checked; cfg.exit_model = q("exit_scale").checked ? "scale" : "fixed";
    for (const k of ["candle_grades_allowed", "candle_patterns_blocked", "candle_patterns_research", "signal_blackout_ny"]) cfg[k] = k === "candle_grades_allowed" ? list(k).map((x) => x.toUpperCase()) : list(k);
    cfg.sources_off = d.sources.filter((s) => !q(`src_${s.id}`).checked).map((s) => s.id);
    cfg.alert_events = DESK_ALERT_EVENTS.filter(([id]) => q(`alert_${id}`).checked).map(([id]) => id); cfg.broker_mirror = q("broker_mirror").checked;
    try { done(await api("/api/config", { method: "PUT", body: JSON.stringify({ config: cfg }) })); } catch (e) { showBanner(e.message); } };
  dlg.showModal();
}
// The same line on the pages that used to quote their own thresholds.
document.addEventListener("section", (e) => {
  const where = { paper: "#paper", master: "#master", deep: "#deep" }[e.detail]; if (!where) return;
  const put = () => { const host = document.querySelector(where); if (!host || host.querySelector(":scope > [data-desk]")) return; host.prepend(deskSummaryEl()); };
  // These pages rebuild themselves after loading: keep the line present.
  put(); const host = document.querySelector(where); if (host && !host._deskObs) { host._deskObs = new MutationObserver(() => { if (!host.querySelector(":scope > [data-desk]") && host.children.length) host.prepend(deskSummaryEl()); }); host._deskObs.observe(host, { childList: true }); }
});
