// Shared helpers for the browser tests (Playwright + Chromium; `require('playwright')` must resolve).
// The server is the one tests/start.sh runs: sign-in is bypassed, prices come from the mock feed.
const { chromium } = require('playwright');
const BASE = process.env.TD_BASE_URL || 'http://localhost:8787';
const OUT = process.argv[2] || process.env.TD_SHOTS || require('os').tmpdir();
const SIZES = { desktop: [1440, 900], tablet: [1000, 760], phone: [390, 800] };

/** Counts checks and prints one line per check. */
function checker() {
  let pass = 0, fail = 0; const failed = [];
  return {
    ok(cond, text, detail) { if (cond) { pass++; console.log(`PASS ${text}`); } else { fail++; failed.push(text); console.log(`FAIL ${text}${detail ? ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); } return !!cond; },
    eq(actual, expected, text) { return this.ok(JSON.stringify(actual) === JSON.stringify(expected), text, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); },
    get pass() { return pass; }, get fail() { return fail; },
    done(name) { console.log(`\n${name}: ${pass} passed, ${fail} failed`); if (fail) console.log('failed:\n  ' + failed.join('\n  ')); return fail ? 1 : 0; },
  };
}

/** A page of the app at a window size. `findings` collects script errors, console errors and failed requests as [where, kind, text]. */
async function openApp(browser, [w, h], where = { cur: 'load' }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } }), page = await ctx.newPage(), findings = [];
  page.on('pageerror', (e) => findings.push([where.cur, 'script error', e.message.slice(0, 200)]));
  page.on('console', (m) => { if (m.type() === 'error' && !/stream|favicon|fonts\.g/.test(m.text())) findings.push([where.cur, 'console', m.text().slice(0, 200)]); });
  page.on('response', (r) => { if (r.url().startsWith(BASE) && r.status() >= 400 && !/api\/stream/.test(r.url())) findings.push([where.cur, 'http ' + r.status(), r.request().method() + ' ' + r.url().replace(BASE, '').slice(0, 100)]); });
  await page.goto(BASE);
  await page.waitForFunction(() => typeof navigate === 'function' && typeof state === 'object' && !!state.me, null, { timeout: 20000 });
  await settle(page, 1500);
  return { ctx, page, findings, where };
}
/** Wait until the page has stopped loading: a minimum time, then no request for half a second (at most `max` ms). */
async function settle(page, min = 1200, max = 7000) {
  await page.waitForTimeout(min);
  try { await page.waitForLoadState('networkidle', { timeout: max }); } catch { /* a polling screen never goes idle: judge it as it is */ }
  await page.waitForTimeout(400);
}
async function go(app, section, min) { app.where.cur = section; await app.page.evaluate((s) => navigate(s), section); await settle(app.page, min); }
/** Call the app's own api() helper from inside the page (same session, same headers). */
const api = (page, path, opts) => page.evaluate(([p, o]) => api(p, o), [path, opts || null]);
/** Sideways overflow of the whole page, and the scroll position (the app scrolls inside panes, never the document). */
const pageBox = (page) => page.evaluate(() => ({ overX: document.documentElement.scrollWidth > innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: innerWidth, scrollY: document.scrollingElement.scrollTop }));
/** Every screen the app has (the panes in the page), in page order. */
const sections = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('.pane[data-section]')].map((p) => p.dataset.section))]);

module.exports = { chromium, BASE, OUT, SIZES, checker, openApp, settle, go, api, pageBox, sections };
