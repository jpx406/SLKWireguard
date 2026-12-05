// Smoke test: every screen at three window sizes (script errors, failed requests, sideways overflow, a page that
// scrolled away, empty screens), then the Auto Trader switch at narrow widths (it once scrolled the whole app out of view).
// Run: bash tests/start.sh, then: node tests/smoke.cjs   (needs Playwright with Chromium installed)
const { chromium } = require('playwright'); const out = process.argv[2] || require('os').tmpdir(); let failed = 0;
const SECS = ['dashboard', 'invest', 'master', 'quant', 'chart', 'board', 'paper', 'monitor', 'winners', 'deep', 'strat', 'ml', 'flow', 'thesis', 'kronos', 'crypto', 'learn', 'journal', 'briefs', 'copilot', 'risk'];
(async () => { const b = await chromium.launch(); const findings = [];
  for (const [w, h] of [[1440, 900], [1000, 760], [390, 800]]) { const ctx = await b.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); let cur = 'load';
    p.on('pageerror', (e) => findings.push([w, cur, 'script error', e.message.slice(0, 160)]));
    p.on('console', (m) => { if (m.type() === 'error' && !/stream|favicon|fonts\.g/.test(m.text())) findings.push([w, cur, 'console', m.text().slice(0, 160)]); });
    p.on('response', (r) => { if (r.url().includes('localhost:8787') && r.status() >= 400 && !/api\/stream/.test(r.url())) findings.push([w, cur, 'http ' + r.status(), r.request().method() + ' ' + r.url().replace('http://localhost:8787', '').slice(0, 90)]); });
    await p.goto('http://localhost:8787'); await p.waitForTimeout(4000);
    for (const s of SECS) { cur = s; try { await p.evaluate((x) => navigate(x), s); } catch (e) { findings.push([w, s, 'navigate', e.message.slice(0, 100)]); continue; } await p.waitForTimeout(3800);
      const r = await p.evaluate((s) => { const pane = document.querySelector(`.pane[data-section="${s}"]`); const hid = []; for (const i of document.querySelectorAll('input')) { const cs = getComputedStyle(i); if (cs.position === 'absolute' && i.offsetParent === document.body && i.getBoundingClientRect().width > 0) hid.push((i.closest('label')?.className || i.name || i.id || '?').slice(0, 30)); }
        const small = []; if (innerWidth < 500 && pane) for (const n of pane.querySelectorAll('button, a, input[type=checkbox], select')) { const q = n.getBoundingClientRect(); if (q.width > 0 && (q.height < 24 || q.width < 24) && getComputedStyle(n).opacity !== '0') small.push(`${n.tagName}:${(n.textContent || n.name || n.title || '').trim().slice(0, 18)}:${Math.round(q.width)}x${Math.round(q.height)}`); }
        return { has: !!pane, vis: pane ? pane.getBoundingClientRect().height > 40 : false, text: pane ? pane.innerText.trim().length : 0, err: pane ? [...pane.querySelectorAll('.msg.err')].map((x) => x.textContent.slice(0, 120)) : [], overX: document.documentElement.scrollWidth > innerWidth + 1, scrollY: document.scrollingElement.scrollTop, loading: pane ? /^Loading…?$/.test(pane.innerText.trim().slice(-9)) : false, hid: [...new Set(hid)], small: [...new Set(small)].slice(0, 6), banner: document.querySelector('#banner:not(.hidden)')?.textContent.slice(0, 140) || '' }; }, s);
      if (!r.has) findings.push([w, s, 'no pane', '']); else { if (!r.vis || r.text < 30) findings.push([w, s, 'empty screen', `text ${r.text}`]); if (r.err.length) findings.push([w, s, 'error box', r.err.join(' / ')]); if (r.overX) findings.push([w, s, 'sideways overflow', '']); if (r.scrollY) findings.push([w, s, 'page scrolled', String(r.scrollY)]); if (r.hid.length) findings.push([w, s, 'unanchored hidden input', r.hid.join(', ')]); if (r.small.length) findings.push([w, s, 'small touch targets', r.small.join(' | ')]); if (r.banner) findings.push([w, s, 'banner', r.banner]); }
      if (w === 1440) await p.screenshot({ path: `${out}/c-${s}.png` }); }
    await ctx.close(); }
  const seen = new Set(); for (const f of findings) { const k = f.slice(1).join('|'); if (seen.has(k)) continue; seen.add(k); console.log(f.join(' · ')); if (!/small touch targets|flow/.test(f.join(' '))) failed++; }
  // The Auto switch must never move the page (regression: blank screen in the narrower layouts).
  for (const w of [1000, 820, 390]) { const ctx = await b.newContext({ viewport: { width: w, height: 760 } }); const p = await ctx.newPage(); await p.goto('http://localhost:8787'); await p.waitForTimeout(3500); await p.evaluate(() => navigate('master')); await p.waitForTimeout(4000);
    const sw = p.locator('#master .mt-row .mt-switch'); if (await sw.count()) { const k = sw.nth(Math.min(2, (await sw.count()) - 1)); await k.scrollIntoViewIfNeeded(); await k.click(); await p.waitForTimeout(4000); }
    const r = await p.evaluate(() => ({ y: document.scrollingElement.scrollTop, top: document.querySelector('header, .topbar')?.getBoundingClientRect().top }));
    if (r.y !== 0 || r.top !== 0) { console.log(`FAIL width ${w}: the page moved after switching Auto on`, JSON.stringify(r)); failed++; } else console.log(`PASS width ${w}: switching Auto on keeps the page in place`);
    await ctx.close(); }
  console.log(failed ? `${failed} problem(s)` : 'smoke test clean'); await b.close(); process.exit(failed ? 1 : 0); })();
