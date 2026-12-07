"use strict";
/* Navigation groups. The desk has about twenty screens; several answer the same question. The sidebar now shows six
   groups, and a tab strip at the top of the content lists the screens of the group you are in:
     Home    what to do today and how the account stands
     Ideas   where trade ideas come from
     Trade   automation and the paper account
     Charts  charts and the multi-chart monitor
     Lab     experiments that have to prove themselves
     Review  results and the journal
   Every screen keeps its id, so navigate("paper") and all existing links work unchanged. */
const NAV_GROUPS = [
  { id: "home", label: "Home", sections: ["invest", "dashboard", "factory"] },
  { id: "ideas", label: "Ideas", sections: ["board", "winners", "deep", "thesis", "flow"] },
  { id: "trade", label: "Trade", sections: ["master", "paper"] },
  { id: "charts", label: "Charts", sections: ["chart", "monitor", "crypto"] },
  { id: "lab", label: "Lab", sections: ["replay", "strat", "ml", "kronos", "quant"] },
  { id: "review", label: "Review", sections: ["learn", "journal"] },
];
const NAV_LABELS = { invest: "Invest", dashboard: "Dashboard", factory: "How it works", board: "Market Board", winners: "Winners", deep: "Deep Analysis", thesis: "Research", flow: "Options Flow", master: "Auto Trader", paper: "Paper Trading",
  chart: "Chart", monitor: "Monitor", crypto: "Crypto", replay: "Replay", strat: "Strategies", ml: "ML Signals", kronos: "Kronos", quant: "Quant & Pairs", learn: "Performance", journal: "Journal" };
const NAV_ICONS = { home: '<path d="M3 11 12 3l9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>', ideas: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.800 1-2.500A6 6 0 0 0 12 3z"/>',
  trade: '<rect x="2" y="7" width="20" height="10" rx="5"/><circle cx="16" cy="12" r="3"/>', charts: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-7"/>',
  lab: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.800 3h10.400a2 2 0 0 0 1.800-3l-5-9V3"/><path d="M7.500 15h9"/>', review: '<path d="M4 4h12a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4z"/><path d="M8 9h8M8 13h5"/>' };
const navGroupOf = (sec) => NAV_GROUPS.find((g) => g.sections.includes(sec)) || null;
const navIcon = (id) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${NAV_ICONS[id]}</svg>`;
// Swing mode hides the screens that exist for day trading (Desk limits, Change brings them back).
let navHidden = new Set(); try { navHidden = new Set(JSON.parse(localStorage.getItem("navHidden") || "[]")); } catch { navHidden = new Set(); }
const navHas = (sec) => !!document.querySelector(`.pane[data-section="${sec}"]`) && MAIN_SECTIONS.includes(sec) && !navHidden.has(sec);
/** Apply the desk mode from GET /api/config: which screens exist, where the app starts. */
function navApplyMode(d) {
  const hide = d && d.mode !== "full" ? d.day_screens || [] : [], was = [...navHidden].sort().join(), now = [...hide].sort().join();
  document.body.dataset.deskMode = d && d.mode === "full" ? "full" : "swing";
  if (was !== now) { navHidden = new Set(hide); try { localStorage.setItem("navHidden", JSON.stringify(hide)); } catch { /* private mode */ } navRebuildMore(); const strip = document.getElementById("subnav"); if (strip) strip.dataset.group = ""; }
  for (const b of document.querySelectorAll(".nav-group")) { const g = NAV_GROUPS.find((x) => x.id === b.dataset.group); b.title = `${g.label}: ${g.sections.filter(navHas).map((s) => NAV_LABELS[s]).join(", ")}`; }
  const cur = state.nav.main; if (navHidden.has(cur)) navigate("invest"); else renderSubnav();
}
// The mode comes with the desk config; apply it as soon as it is known and whenever the admin changes it.
if (typeof loadDeskConfig === "function") loadDeskConfig().then((d) => { navApplyMode(d); navSwingStart(d); }).catch(() => {});
document.addEventListener("deskconfig", () => { if (state.desk?.data) navApplyMode(state.desk.data); });
/** Swing mode starts on Invest with daily candles; this runs once per page load and never overrides a screen you already chose. */
function navSwingStart(d) {
  if (!d || d.mode === "full") return;
  if (state.nav.main === "chart" && state.nav.current === "chart" && !sessionStorage.getItem("navStarted")) navigate("invest");
  try { sessionStorage.setItem("navStarted", "1"); } catch { /* private mode */ }
  const day = document.querySelector('#rangeBtns button[data-r="1Y"], .range button[data-r="1Y"], button[data-r="1Y"]');
  if (day && !localStorage.getItem("swingChartSet")) { try { localStorage.setItem("swingChartSet", "1"); } catch { /* private mode */ } day.click(); }
}
function navRebuildMore() { for (const b of document.querySelectorAll(".more-item[data-nav-gen]")) b.hidden = navHidden.has(b.dataset.section); }
let navLast = {}; try { navLast = JSON.parse(localStorage.getItem("navLast") || "{}") || {}; } catch { navLast = {}; }

(function buildNav() {
  const list = document.querySelector(".sidebar .nav-list"); if (!list) return;
  // The old one-button-per-screen items stay in the page (other code looks them up) but are not shown.
  for (const it of list.querySelectorAll(".nav-item[data-section]")) if (navGroupOf(it.dataset.section)) it.classList.add("nav-legacy");
  const frag = document.createDocumentFragment();
  for (const g of NAV_GROUPS) { const b = document.createElement("button"); b.type = "button"; b.className = "nav-item nav-group"; b.dataset.group = g.id; b.title = `${g.label}: ${g.sections.filter(navHas).map((s) => NAV_LABELS[s]).join(", ")}`;
    b.innerHTML = `${navIcon(g.id)}<span>${g.label}</span>`; b.onclick = () => navigate(navHas(navLast[g.id]) && g.sections.includes(navLast[g.id]) ? navLast[g.id] : g.sections.find(navHas)); frag.append(b); }
  list.prepend(frag);
  // The tab strip of the current group, at the top of the content panel.
  const content = document.querySelector(".panel.content"), strip = document.createElement("div"); strip.id = "subnav"; strip.className = "subnav"; strip.setAttribute("role", "tablist"); strip.setAttribute("aria-label", "Screens in this group"); strip.hidden = true;
  content?.prepend(strip);
  strip.addEventListener("keydown", (e) => { if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return; const tabs = [...strip.querySelectorAll("button")], i = tabs.indexOf(document.activeElement); if (i < 0) return; e.preventDefault(); const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); n.click(); });
  // Phone: the "More" list grouped the same way, and the tab bar points at groups.
  const more = document.querySelector(".more-pane .more-list");
  if (more) { for (const it of more.querySelectorAll(".more-item[data-section]")) if (navGroupOf(it.dataset.section)) it.classList.add("nav-legacy");
    const box = document.createDocumentFragment();
    for (const g of NAV_GROUPS) { const h = document.createElement("div"); h.className = "more-head"; h.textContent = g.label; box.append(h);
      for (const s of g.sections.filter((x) => !!document.querySelector(`.pane[data-section="${x}"]`) && MAIN_SECTIONS.includes(x))) { const b = document.createElement("button"); b.type = "button"; b.className = "more-item"; b.dataset.section = s; b.dataset.navGen = "1"; b.hidden = navHidden.has(s); b.innerHTML = `${navIcon(g.id)}<span>${NAV_LABELS[s]}</span><svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m9 18 6-6-6-6"/></svg>`; box.append(b); } }
    const h = document.createElement("div"); h.className = "more-head"; h.textContent = "Tools"; box.append(h); more.prepend(box); }
  const tabs = [...document.querySelectorAll(".tabbar button[data-section]")];
  const set = (btn, sec, group) => { if (!btn) return; btn.dataset.section = sec; btn.dataset.group = group; const sp = btn.querySelector("span"); if (sp) sp.textContent = NAV_GROUPS.find((g) => g.id === group).label; const ic = btn.querySelector("svg"); if (ic) ic.outerHTML = navIcon(group); };
  if (tabs.length === 5) { set(tabs[1], "invest", "home"); set(tabs[2], "master", "trade"); set(tabs[3], "chart", "charts"); }
})();

function renderSubnav() {
  const strip = document.getElementById("subnav"); if (!strip) return;
  const n = state.nav, cur = typeof layoutMode === "function" && layoutMode() === "wide" ? n.main : n.current, g = navGroupOf(cur);
  for (const b of document.querySelectorAll(".nav-group")) { const on = !!g && b.dataset.group === g.id; b.classList.toggle("on", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
  for (const b of document.querySelectorAll(".tabbar button[data-group]")) { const on = !!g && b.dataset.group === g.id && document.body.dataset.kind === "main"; b.classList.toggle("on", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
  const secs = g ? g.sections.filter(navHas) : [];
  strip.hidden = !g || secs.length < 2 || document.body.dataset.kind !== "main"; if (strip.hidden) return;
  navLast[g.id] = cur; try { localStorage.setItem("navLast", JSON.stringify(navLast)); } catch { /* private mode */ }
  if (strip.dataset.group !== g.id) { strip.dataset.group = g.id; strip.textContent = "";
    const name = document.createElement("span"); name.className = "subnav-group"; name.textContent = g.label; strip.append(name);
    for (const s of secs) { const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "tab"); b.dataset.section = s; b.textContent = NAV_LABELS[s]; b.onclick = () => navigate(s); strip.append(b); } }
  for (const b of strip.querySelectorAll("button")) { const on = b.dataset.section === cur; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; if (on && strip.scrollWidth > strip.clientWidth) b.scrollIntoView({ block: "nearest", inline: "center" }); }
}
document.addEventListener("section", renderSubnav);
addEventListener("resize", () => { clearTimeout(renderSubnav._t); renderSubnav._t = setTimeout(renderSubnav, 150); });
renderSubnav();
