// Smoke test: every screen at three window sizes. A screen fails when it throws a script error, logs a console error,
// gets a failed request, shows an error box or a banner, stays empty or stuck on "Loading…", overflows sideways, or
// scrolls the whole page away. Then: no screen overflows sideways at 390 px (reported per screen), and the Auto Trader
// switch must not move the page (it once scrolled the whole app out of view in the narrower layouts).
// Run: bash tests/start.sh && python3 tests/e2e/reset.py && node tests/browser/smoke.cjs [screenshot-dir]
const { chromium, OUT, SIZES, checker, openApp, go, pageBox, sections, settle } = require('./lib.cjs');
// The screens this test was written for. Screens added to the page later are picked up from the page itself.
const KNOWN = ['dashboard', 'invest', 'factory', 'master', 'quant', 'chart', 'board', 'paper', 'monitor', 'winners', 'deep', 'strat', 'ml', 'flow', 'thesis', 'kronos', 'crypto', 'learn', 'journal', 'briefs', 'copilot', 'risk'];
// The Flow screen reads an outside options-flow feed that the local server does not have: its data errors are expected.
const TOLERATED = (screen, kind) => kind === 'small touch targets' || screen === 'flow';
// The "More" menu is a screen of its own only in the phone layout (wider layouts show the same entries in the sidebar).
const PHONE_ONLY = ['more'];

(async () => {
  const t = checker(), b = await chromium.launch(), narrow = {};
  for (const [name, size] of Object.entries(SIZES)) {
    const app = await openApp(b, size), w = size[0];
    const secs = [...new Set([...KNOWN, ...(await sections(app.page))])];
    if (name === 'desktop') { const have = await sections(app.page); t.ok(KNOWN.every((s) => have.includes(s)), 'every known screen exists in the page', KNOWN.filter((s) => !have.includes(s))); }
    for (const s of secs) {
      if (PHONE_ONLY.includes(s) && w > 500) continue;
      const before = app.findings.length;
      try { await go(app, s); } catch (e) { t.ok(false, `${name} ${w}px · ${s}`, 'navigate: ' + e.message.slice(0, 120)); continue; }
      const r = await app.page.evaluate((s) => {
        const pane = document.querySelector(`.pane[data-section="${s}"]`), hid = [];
        // a visually hidden input that is positioned against the body (not its label) makes the page jump when it gets focus
        for (const i of document.querySelectorAll('input')) { const cs = getComputedStyle(i); if (cs.position === 'absolute' && i.offsetParent === document.body && i.getBoundingClientRect().width > 0) hid.push((i.closest('label')?.className || i.name || i.id || '?').slice(0, 30)); }
        const small = []; if (innerWidth < 500 && pane) for (const n of pane.querySelectorAll('button, a, input[type=checkbox], select')) { const q = n.getBoundingClientRect(); if (q.width > 0 && (q.height < 24 || q.width < 24) && getComputedStyle(n).opacity !== '0') small.push(`${n.tagName}:${(n.textContent || n.name || n.title || '').trim().slice(0, 18)}:${Math.round(q.width)}x${Math.round(q.height)}`); }
        return { has: !!pane, vis: pane ? pane.getBoundingClientRect().height > 40 : false, text: pane ? pane.innerText.trim().length : 0, err: pane ? [...pane.querySelectorAll('.msg.err')].map((x) => x.textContent.slice(0, 120)) : [],
          loading: pane ? /^Loading…?$/.test(pane.innerText.trim().slice(-9)) : false, hid: [...new Set(hid)], small: [...new Set(small)].slice(0, 6), banner: document.querySelector('#banner:not(.hidden)')?.textContent.slice(0, 140) || '' };
      }, s);
      const box = await pageBox(app.page), problems = app.findings.slice(before).map(([, kind, text]) => [kind, text]);
      if (!r.has) problems.push(['no pane', '']);
      else {
        if (!r.vis || r.text < 30) problems.push(['empty screen', `text ${r.text}`]);
        if (r.loading) problems.push(['still loading', '']);
        if (r.err.length) problems.push(['error box', r.err.join(' / ')]);
        if (box.overX) problems.push(['sideways overflow', `${box.scrollW}px wide in a ${box.innerW}px window`]);
        if (box.scrollY) problems.push(['page scrolled', String(box.scrollY)]);
        if (r.hid.length) problems.push(['unanchored hidden input', r.hid.join(', ')]);
        if (r.small.length) problems.push(['small touch targets', r.small.join(' | ')]);
        if (r.banner) problems.push(['banner', r.banner]);
      }
      const real = problems.filter(([kind]) => !TOLERATED(s, kind)), noted = problems.filter(([kind]) => TOLERATED(s, kind));
      t.ok(!real.length, `${name} ${w}px · ${s}`, real.map((p) => p.join(': ')).join(' ; '));
      if (noted.length) console.log(`     note (${s}, not counted): ${noted.map((p) => p.join(': ')).join(' ; ').slice(0, 300)}`);
      if (w === 390) narrow[s] = box;
      if (name === 'desktop') await app.page.screenshot({ path: `${OUT}/c-${s}.png` }).catch(() => {});
    }
    await app.ctx.close();
  }
  // No screen may be wider than a 390 px phone.
  for (const [s, box] of Object.entries(narrow)) t.ok(!box.overX, `390px · ${s} does not overflow sideways`, `${box.scrollW}px wide`);
  // The Auto switch must never move the page (regression: blank screen in the narrower layouts).
  for (const w of [1000, 820, 390]) {
    const app = await openApp(b, [w, 760]); await go(app, 'master', 2500);
    const sw = app.page.locator('#master .mt-row .mt-switch'), n = await sw.count();
    if (!t.ok(n > 0, `${w}px · the Auto Trader lists symbols with an Auto switch`)) { await app.ctx.close(); continue; }
    const k = sw.nth(Math.min(2, n - 1)); await k.scrollIntoViewIfNeeded(); await k.click(); await settle(app.page, 2500);
    const r = await app.page.evaluate(() => ({ y: document.scrollingElement.scrollTop, top: document.querySelector('header, .topbar')?.getBoundingClientRect().top }));
    t.ok(r.y === 0 && r.top === 0, `${w}px · switching Auto on keeps the page in place`, r);
    await app.ctx.close();
  }
  await b.close(); process.exit(t.done('smoke'));
})().catch((e) => { console.error(e); process.exit(2); });
