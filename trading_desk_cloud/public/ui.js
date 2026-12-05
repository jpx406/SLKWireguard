"use strict";
/* Shared building blocks for every screen: SVG nodes, theme colours, number helpers, collapsible sections, stat tiles
   and tables. They used to live inside the Market Board and Paper Trading files and were borrowed from there by
   everything else. `el`, `fmt` and friends come from app.js and are only needed when these functions are called. */
const SVG_NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
};
const cssv = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const nv = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));
const pct = (v) => (nv(v) === null ? "—" : `${nv(v) > 0 ? "+" : ""}${fmt(v)}%`);
const signCls = (v) => (nv(v) > 0 ? "up" : nv(v) < 0 ? "down" : "");
const biasCls = (b) => (/short|bear/i.test(b || "") ? "down" : /long|bull/i.test(b || "") ? "up" : "");
/** A titled block. Clicking the heading collapses it; the choice is remembered per title on this device. */
const _secKey = (t) => "td.sec." + String(t).replace(/[0-9(),.$%+-]+/g, "").replace(/ +/g, " ").trim().toLowerCase().slice(0, 40);
const section = (title, extra) => {
  const s = el("section", "bd-sec"); const h = el("h3", null, title); if (extra) h.append(extra); s.append(h);
  const key = _secKey(title); h.tabIndex = 0; h.setAttribute("role", "button"); h.title = "Click to collapse or expand";
  const set = (c) => { s.classList.toggle("collapsed", c); h.setAttribute("aria-expanded", String(!c)); };
  try { set(localStorage.getItem(key) === "1"); } catch { set(false); }
  const toggle = (e) => { if (e.target.closest("button, a, input, select")) return; const c = !s.classList.contains("collapsed"); set(c); try { localStorage.setItem(key, c ? "1" : "0"); } catch { /* ok */ } };
  h.onclick = toggle; h.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(e); } };
  return s;
};
function stat(label, value, cls = "", sub = "") {
  const c = el("div", "bd-card"); c.append(el("div", "dim small", label), el("div", `mono big ${cls}`, value)); if (sub) c.append(el("div", `small ${cls}`, sub)); return c;
}
function table(headers, rows) {
  const t = el("table", "bd-table"), th = el("tr");
  headers.forEach((h) => th.append(el("th", null, h))); const thead = el("thead"); thead.append(th); t.append(thead);
  const tb = el("tbody"); rows.forEach((r) => tb.append(r)); t.append(tb);
  const w = el("div", "bd-table-wrap"); w.append(t); return w;
}
function td(text, cls = "") { return el("td", cls, text == null ? "—" : String(text)); }
