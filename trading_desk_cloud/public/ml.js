"use strict";
/* ML Signals: a neural network and boosted trees, trained on price history and judged on data they never saw.
   Two jobs: a BUY / SELL / HOLD swing model (daily bars, 2 ATR either way within 20 sessions) that also checks every
   swing pick of a scan, and a filter that grades the desk's own candle signals. */

state.ml = { data: null, market: "stocks", busy: false, result: null };
const mlPct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const mlR = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(2)}R`);
const mlDay = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const ML_TASK = { direction: "Swing model", filter: "Signal filter" };
const ML_NAME = { mlp: "Neural network", gbdt: "Boosted trees", ensemble: "Both averaged" };

async function loadMl() {
  let d;
  try { d = await api("/api/ml"); } catch (e) { $("#ml").innerHTML = ""; $("#ml").append(el("div", "msg err", e.message)); return; }
  state.ml.data = d; renderMl();
}

function mlStatus(kind, text) { const b = el("span", `badge th-${kind}`, text); return b; }

function mlImportance(rep) {
  const box = el("div", "ml-imp"), top = rep.importance.slice(0, 8), mx = Math.max(...top.map((x) => x.gbdt_gain), 1e-9), help = state.ml.data.feature_help || {};
  for (const x of top) { const r = el("div", "fl-strike"); const b = el("i"); b.style.width = `${(x.gbdt_gain / mx) * 100}%`; const n = el("span", "small", x.feature); n.title = help[x.feature] || ""; r.append(n, b, el("span", "mono small dim", `${Math.round(x.gbdt_gain * 100)}%`)); box.append(r); }
  return box;
}

function mlDirectionCard(m) {
  const r = m.report, card = el("section", "fl-card ml-card"), head = el("div", "th-head");
  head.append(el("h4", null, "Swing model: BUY / SELL / HOLD"), m.needs_retrain ? mlStatus("down", "retrain needed") : r.edge ? mlStatus("up", "proven edge") : mlStatus("muted", "display only"));
  card.append(head, el("p", "small", r.edge_reason));
  if (m.needs_retrain) card.append(el("div", "msg err small", "This model was trained before the swing inputs were added (200-day trend, 52-week range, 3 and 6 month momentum, volatility regime, ADX, market state). It gives no reads and checks no swing pick until it is retrained: press Train swing model. It also retrains by itself at 06:05 UTC."));
  else if (r.layers) card.append(el("p", "dim tiny", `${(r.features || []).length} inputs · neural network with ${r.layers.length - 2} hidden layers (${r.layers.slice(1, -1).join(", ")} units) · boosted trees.`));
  card.append(el("p", "dim tiny", `Question: ${/2 ATR/.test(r.title || "") ? "will the price reach +2 ATR (at least 2%) before −2 ATR within 20 days, the same distances as the desk's swing stop" : "will the price reach +1 ATR (at least 1%) before −1 ATR within 5 days (older model: retrain to match the new swing exits)"}? Trained on ${r.symbols} symbols, ${r.samples.train.toLocaleString()} days up to ${mlDay(r.period.train_to)}; judged on ${r.samples.valid.toLocaleString()} later days (${mlDay(r.period.valid_from)} → ${mlDay(r.period.valid_to)}) it never saw. Chance: up ${mlPct(r.base_rate.up)}, down ${mlPct(r.base_rate.down)}, neither ${mlPct(r.base_rate.flat)}.`));
  const rows = ["mlp", "gbdt", "ensemble"].map((k) => { const s = r.scores[k], tr = el("tr"); if (k === r.winner) tr.classList.add("ml-win");
    tr.append(td(ML_NAME[k] + (k === r.winner ? " ✓" : ""), "sym"), td(mlPct(s.accuracy), "num"), td(s.f1_dir.toFixed(2), "num"), td(String(s.gated.signals), "num"), td(mlPct(s.gated.precision), "num"), td(s.gated.avg_return_pct == null ? "—" : `${s.gated.avg_return_pct > 0 ? "+" : ""}${s.gated.avg_return_pct}%`, `num ${s.gated.avg_return_pct > 0 ? "up" : s.gated.avg_return_pct < 0 ? "down" : ""}`)); return tr; });
  const w = el("div", "bd-table-wrap"); w.append(table(["Model", "Acc.", "F1", `Calls ≥${mlPct(r.threshold)}`, "Right", "Avg"], rows)); card.append(w);
  // Confusion matrix of the winner.
  const C = r.scores[r.winner].confusion, cm = el("div", "ml-cm"); cm.setAttribute("role", "img"); cm.setAttribute("aria-label", "Confusion matrix: rows are what happened, columns what the model said");
  const mx = Math.max(...C.flat(), 1); cm.append(el("span", "dim tiny", "happened ↓ / said →"), ...["DOWN", "HOLD", "UP"].map((x) => el("b", "tiny", x)));
  ["DOWN", "FLAT", "UP"].forEach((lab, i) => { cm.append(el("b", "tiny", lab)); C[i].forEach((v, j) => { const c = el("span", "mono small", String(v)); c.style.background = `color-mix(in srgb, var(${i === j ? "--up" : "--accent"}) ${Math.round((v / mx) * 55)}%, transparent)`; cm.append(c); }); });
  const det = el("details"); det.append(el("summary", "small", "Confusion matrix, confidence levels and what drives it"), cm);
  const sw = r.scores[r.winner].sweep.filter((x) => x.signals > 0).map((x) => { const tr = el("tr"); tr.append(td(mlPct(x.threshold), "num"), td(String(x.signals), "num"), td(mlPct(x.precision), "num"), td(x.avg_return_pct == null ? "—" : `${x.avg_return_pct}%`, "num")); return tr; });
  if (sw.length) { const t = el("div", "bd-table-wrap"); t.append(table(["Confidence at least", "Calls", "Right", "Avg / trade after costs"], sw)); det.append(el("p", "dim tiny", "How the calls would have done at other confidence levels (validation period):"), t); }
  det.append(el("p", "dim tiny", "Inputs the boosted trees leaned on most:"), mlImportance(r)); card.append(det);
  if (m.live) card.append(el("p", "small", `Earlier model, on the days after it was trained: ${m.live.signals} confident calls, right ${mlPct(m.live.precision)}.`));
  card.append(el("p", "dim tiny", `Trained ${mlDay(m.created_at)}${r.train_ms >= 50 ? ` in ${(r.train_ms / 1000).toFixed(1)}s` : ""} · network: ${r.mlp_epochs} passes, trees: ${r.gbdt_rounds} rounds kept.`));
  return card;
}

function mlFilterCard(m) {
  const r = m.report, card = el("section", "fl-card ml-card"), head = el("div", "th-head");
  head.append(el("h4", null, "Candle-signal filter"), r.useful ? mlStatus("up", "useful") : mlStatus("muted", "display only"));
  card.append(head, el("p", "small", r.reason));
  card.append(el("p", "dim tiny", `${r.title}. Learned from ${r.samples.train.toLocaleString()} past candle signals on ${r.symbols} symbols; judged on ${r.samples.valid.toLocaleString()} later signals (${mlDay(r.period.valid_from)} → ${mlDay(r.period.valid_to)}). Each signal is replayed with its stop and a 2R target; R is the result in multiples of the risk.`));
  const rows = [["All signals", r.all], ["Grade skip (worst quarter)", r.skip], ["Kept (C, B, A)", r.keep], ["Grade B and A (better half)", r.good], ["Grade A (top tenth)", r.top]].map(([k, s]) => { const tr = el("tr"); tr.append(td(k, "sym"), td(String(s.n), "num"), td(mlR(s.avg_r), `num ${s.avg_r > 0 ? "up" : s.avg_r < 0 ? "down" : ""}`), td(mlPct(s.win_rate), "num")); return tr; });
  const w = el("div", "bd-table-wrap"); w.append(table(["Validation signals", "Count", "Avg result", "Winners"], rows)); card.append(w);
  const det = el("details"); det.append(el("summary", "small", "Per model and what drives it"));
  const pm = Object.entries(r.by_model).map(([k, v]) => { const tr = el("tr"); if (k === r.winner) tr.classList.add("ml-win"); tr.append(td(ML_NAME[k] + (k === r.winner ? " ✓" : ""), "sym"), td(mlR(v.skip.avg_r), "num"), td(mlR(v.keep.avg_r), "num"), td(mlR(v.top.avg_r), "num")); return tr; });
  const t = el("div", "bd-table-wrap"); t.append(table(["Model", "Skip", "Kept", "Grade A"], pm)); det.append(t, mlImportance(r)); card.append(det);
  if (m.live) card.append(el("p", "small", `Earlier model, on signals after it was trained: skip ${mlR(m.live.skip.avg_r)} (${m.live.skip.n}), kept ${mlR(m.live.keep.avg_r)} (${m.live.keep.n}).`));
  card.append(mlGradeTable(m));
  card.append(el("p", "dim tiny", `Trained ${mlDay(m.created_at)}${mlFitText(r)}`));
  return card;
}
/* What the fit really did. The time is shown only when it was measured: older reports timed pure computation on a
   clock that stands still while the server computes, which is where "0.0s" came from. */
function mlFitText(r) {
  const f = r.fit, t = r.train_ms >= 50 ? ` in ${(r.train_ms / 1000).toFixed(1)}s` : "";
  if (!f) return `${t}. This report predates the fit details: retrain to see how long the models really trained.`;
  return `${t} on ${f.rows.toLocaleString()} signals with ${f.features} inputs. The network ran ${f.mlp_passes} passes over them (${f.mlp_updates.toLocaleString()} weight updates) and the best one, pass ${f.mlp_best_pass}, was kept; the trees ran ${f.gbdt_rounds_run} rounds and the first ${f.gbdt_rounds_kept} were kept. "Best" is judged on a slice held out of the training period.`;
}
/* Per grade: how it did on the validation signals (the past) next to how it has done live (signals graded as they
   happened and replayed afterwards). A grade may place trades only on live evidence. */
function mlGradeTable(m) {
  const r = m.report, d = state.ml.data, live = (d.live_grades || {})[m.market] || {}, rule = d.live_rule || { min_n: 50, window_days: 90 }, box = el("div");
  box.append(el("h4", "small", "Grades: past test against live"));
  if (m.needs_retrain) box.append(el("div", "msg err small", "This filter was trained before the signal inputs changed (stop distance, time of day, higher-timeframe trend, relative volume, context). It cannot grade new signals until it is retrained: press Train signal filter. Until then no candle signal gets a grade."));
  const NAMES = { A: "A (top tenth)", B: "B", C: "C", skip: "skip (worst quarter)" };
  const rows = ["A", "B", "C", "skip"].map((g) => { const v = (r.grades || {})[g], l = live[g] || { n: 0, avg_r: null, low: null, open: 0, tradable: false }, tr = el("tr");
    tr.append(td(NAMES[g], "sym"), td(v ? `${mlR(v.avg_r)} (${v.n})` : "retrain", `num ${v && v.avg_r > 0 ? "up" : v && v.avg_r < 0 ? "down" : "dim"}`), td(`${l.n}${l.open ? ` +${l.open} open` : ""}`, "num"), td(mlR(l.avg_r), `num ${l.avg_r > 0 ? "up" : l.avg_r < 0 ? "down" : ""}`), td(mlR(l.low), `num ${l.low > 0 ? "up" : "dim"}`),
      td(l.tradable && !m.needs_retrain ? "yes" : "no", l.tradable && !m.needs_retrain ? "up" : "dim"));
    tr.title = `${NAMES[g]}: past test = average result of this grade on the validation signals (count). Live = signals graded as they happened in the last ${rule.window_days} days, replayed afterwards with the same stop, target and time limit.`; return tr; });
  const w = el("div", "bd-table-wrap"); w.append(table(["Grade", "Past test", "Live signals", "Live avg", "Live low end", "May trade"], rows)); box.append(w);
  const any = Object.values(live).some((l) => l.tradable);
  box.append(el("p", "dim tiny", `May trade: yes only with ${rule.min_n} settled live signals whose average result is above zero even at the low end of its likely range (average − 1.96 × its standard error). ${any ? "" : "No grade has that yet, so the autopilot takes no candle signal on its grade alone. "}Live signals are logged whether or not they were traded, over the last ${rule.window_days} days. The past test alone never unlocks trading: it has already happened.`));
  if (r.label) box.append(el("p", "dim tiny", `What is being predicted: ${r.label}`));
  return box;
}

/* The swing model as a station of the swing decision chain: what it said about each swing pick, and what those picks did. */
function mlSwingCheck(d, model) {
  const sec = el("section", "fl-card"), sc = d.swing_check, head = el("div", "th-head"), proven = !!(model && model.report.edge && !model.needs_retrain);
  head.append(el("h4", null, "Swing check: the model in the decision chain"), proven ? mlStatus("up", "may stop a pick") : mlStatus("muted", "watching only"));
  sec.append(head, el("p", "small", proven ? "Every swing pick of a scan is read by the swing model after the red-flag check and before the debate. The model has a proven edge, so a read that is confident against the pick stops it."
    : "Every swing pick of a scan is read by the swing model after the red-flag check and before the debate. The model has no proven edge on its validation data, so it stops nothing: its reads are only recorded here and judged."));
  if (!sc || (!sc.recent.length && !sc.open)) { sec.append(el("div", "dim small", "No swing pick has been read yet. Reads appear after the next swing scan.")); return sec; }
  const R = sc.record, rows = [["Model agreed with the pick", R.agreed], ["No confident view", R.no_view], ["Model was against the pick", R.against]].map(([k, b]) => { const tr = el("tr"), sh = (v) => (b.n ? `${Math.round((v / b.n) * 100)}%` : "—");
    tr.append(td(k, "sym"), td(String(b.n), "num"), td(sh(b.up), "num up"), td(sh(b.down), "num down"), td(sh(b.flat), "num dim"), td(b.avg_fwd_pct == null ? "—" : `${b.avg_fwd_pct > 0 ? "+" : ""}${b.avg_fwd_pct}%`, `num ${b.avg_fwd_pct > 0 ? "up" : b.avg_fwd_pct < 0 ? "down" : ""}`)); return tr; });
  const w = el("div", "bd-table-wrap"); w.append(table(["Settled picks", "Count", "2 ATR its way first", "2 ATR against first", "Neither", "Avg 20 sessions"], rows)); sec.append(w);
  sec.append(el("p", "dim tiny", `Each read is settled after 20 sessions with the model's own question: did the price move 2 ATR in the pick's direction before 2 ATR against it? ${sc.open} read${sc.open === 1 ? " is" : "s are"} still waiting. The check is worth keeping only if the "against" row does clearly worse than the "agreed" row.`));
  if (sc.recent.length) { const det = el("details"); det.append(el("summary", "small", "Latest reads")); const rr = sc.recent.map((x) => { const tr = el("tr"); tr.append(td(x.day, "small dim"), td(x.symbol, "sym"), td(x.side, "small"), td(x.decision, `sym ${x.decision === "BUY" ? "up" : x.decision === "SELL" ? "down" : "dim"}`), td(`${mlPct(x.p_up)} / ${mlPct(x.p_down)}`, "num small"), td(x.veto ? "stopped" : "passed", x.veto ? "down" : "dim"), td(x.status === "done" ? ["2 ATR against it first", "neither", "2 ATR its way first"][x.side === "short" ? 2 - x.outcome : x.outcome] : x.status, "small dim")); return tr; });
    const t = el("div", "bd-table-wrap"); t.append(table(["Day", "Symbol", "Pick", "Model", "Up / down", "Check", "Outcome"], rr)); det.append(t); sec.append(det); }
  return sec;
}

function renderMl() {
  const host = $("#ml"), d = state.ml.data; if (!d) return;
  host.innerHTML = "";
  const admin = state.me?.role === "admin", mk = state.ml.market, act = (task) => d.models.find((m) => m.active && m.task === task && m.market === mk);
  host.append(el("p", "small dim", "Two models learn from price history: a neural network and boosted decision trees. They are trained on the older part of the history and judged on the newest part, which they never saw. A model is allowed to influence trades only after it proves itself there; otherwise it is shown for information."));

  // Today's reads
  const sig = d.signals.filter((s) => (mk === "crypto") === /-USD/.test(s.symbol)), sec = el("section", "fl-card"); sec.append(el("h4", null, `Today's swing reads (${mk})`));
  if (!act("direction")) sec.append(el("div", "dim small", admin ? "No model yet. Press Train below." : "No model yet. Ask the admin to train one."));
  else if (!sig.length) sec.append(el("div", "dim small", "No reads: this watchlist is empty, or the price history of its symbols could not be loaded."));
  else {
    const rows = sig.map((s) => { const tr = el("tr"); const dec = td(s.decision, `sym ${s.decision === "BUY" ? "up" : s.decision === "SELL" ? "down" : "dim"}`);
      const bar = el("td"); const b = el("div", "ml-prob"); b.setAttribute("role", "img"); b.setAttribute("aria-label", `down ${mlPct(s.probs[0])}, neither ${mlPct(s.probs[1])}, up ${mlPct(s.probs[2])}`); ["down", "dim", "up"].forEach((c, k) => { const i = el("i", c); i.style.width = `${s.probs[k] * 100}%`; b.append(i); }); bar.append(b);
      tr.append(td(s.symbol, "sym"), dec, td(mlPct(s.confidence), "num"), bar, td(`${mlPct(s.probs[2])} / ${mlPct(s.probs[0])}`, "num small dim"), td(fmt(s.price), "num"), td(mlDay(s.bar_time), "small dim")); return tr; });
    const w = el("div", "bd-table-wrap"); w.append(table(["Symbol", "Decision", "Confidence", "Down · neither · up", "Up / down", "Close", "Bar"], rows)); sec.append(w);
    sec.append(el("p", "dim tiny", `BUY or SELL only when the model is at least ${mlPct(d.settings.threshold)} sure; otherwise HOLD. ${sig[0]?.proven ? "" : "This model has no proven edge yet: treat the reads as information only."}`));
  }
  host.append(sec);
  if (mk === "stocks") host.append(mlSwingCheck(d, act("direction")));
  const grid = el("div", "ml-grid"); const a = act("direction"), f = act("filter");
  grid.append(a ? mlDirectionCard(a) : el("section", "fl-card", "Swing model: not trained yet."), f ? mlFilterCard(f) : el("section", "fl-card", "Candle-signal filter: not trained yet."));
  host.append(grid);

  // Controls
  const ctl = el("section", "fl-card"); ctl.append(el("h4", null, "Training and use"));
  if (admin) {
    const row = el("div", "fl-filters");
    for (const [task, label] of [["direction", "Train swing model"], ["filter", "Train signal filter"]]) { const b = el("button", "ghost small", state.ml.busy === task ? "Training… (up to a minute)" : `${label} (${mk})`); b.disabled = !!state.ml.busy;
      b.onclick = async () => { state.ml.busy = task; renderMl(); state.ml.result = null; try { const r = await api("/api/ml/train", { method: "POST", body: JSON.stringify({ task, market: mk }) }); state.ml.result = { ok: true, market: mk, text: `${ML_TASK[task]} trained (${mk}). ${r.note || ""}` }; } catch (e) { state.ml.result = { ok: false, market: mk, text: `${ML_TASK[task]} was not trained (${mk}). ${e.message}` }; showBanner(state.ml.result.text); } state.ml.busy = false; loadMl(); }; row.append(b); }
    ctl.append(row);
    // The outcome stays next to the buttons: of the run just started, or of the latest logged run when it failed (such as the Sunday retrain).
    const res = state.ml.result;
    if (res && res.market === mk) { const box = el("div", `msg small ${res.ok ? "" : "err"}`, res.text); box.id = "mlResult"; box.setAttribute("role", "status"); ctl.append(box); }
    else for (const task of ["direction", "filter"]) { const last = d.runs.find((r) => r.task === task && r.market === mk); if (last && last.ok === 0) ctl.append(el("div", "msg err small", `The last training of the ${ML_TASK[task].toLowerCase()} failed (${new Date(last.at * 1000).toLocaleString()}). ${last.note}`)); }
    const s = d.settings, form = el("div", "ml-settings");
    const chk = (key, text, title) => { const l = el("label", "check small"), c = el("input"); c.type = "checkbox"; c.checked = !!s[key]; c.onchange = () => mlSave({ [key]: c.checked }); l.append(c, ` ${text}`); l.title = title; return l; };
    const th = el("label", "small"); const ti = el("input", "mono"); ti.type = "number"; ti.min = "0.5"; ti.max = "0.95"; ti.step = "0.05"; ti.value = s.threshold; ti.onchange = () => mlSave({ threshold: +ti.value }); th.append("Confidence needed for BUY / SELL ", ti);
    form.append(th, chk("filter", "Autopilot skips candle signals graded \"skip\"", "Only takes effect while the filter is marked useful."), chk("verdict", "Proven direction reads adjust the Auto Trader verdict", "Only takes effect while the direction model has a proven edge."), chk("retrain", "Retrain every Sunday", "Markets change: the models are rebuilt weekly on the newest history, and the old model is scored on what happened since."));
    ctl.append(form);
  } else ctl.append(el("div", "dim small", "The admin trains the models and decides how they are used."));
  if (d.runs.length) { const lg = el("details"); lg.append(el("summary", "small", "Training log")); for (const r of d.runs) lg.append(el("div", `small ${r.ok === 0 ? "down" : "dim"}`, `${new Date(r.at * 1000).toLocaleString()} · ${r.task} ${r.market} · ${(r.ms / 1000).toFixed(1)}s · ${r.note}`)); ctl.append(lg); }
  host.append(ctl);
  host.append(el("p", "dim tiny", "Past results do not guarantee future ones. A model that looked good on one period can fail on the next: that is why it is retrained weekly and re-scored on what came after. Research, not advice."));
}
async function mlSave(patch) { try { await api("/api/ml/settings", { method: "PUT", body: JSON.stringify(patch) }); } catch (e) { showBanner(e.message); } loadMl(); }

$$("#mlMarket button").forEach((b) => (b.onclick = () => { $$("#mlMarket button").forEach((x) => x.classList.toggle("on", x === b)); state.ml.market = b.dataset.k; renderMl(); }));
document.addEventListener("section", (e) => { if (e.detail === "ml") loadMl(); });
