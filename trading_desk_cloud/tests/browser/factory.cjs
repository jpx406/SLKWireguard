// How it works (factory.html): the debate room and its chat, in the whole-line view and in the full-room view, at the
// sizes the page is really shown at. Nothing may cover the chat, the chat may cover no label, and labels may not collide.
// Run: bash tests/start.sh && node tests/browser/factory.cjs [screenshot-dir]
const { chromium, BASE, OUT, checker } = require('./lib.cjs');
const SIZES = { wide: [1440, 900], laptop: [1100, 760], 'app frame': [820, 800], tablet: [720, 900], phone: [390, 800] };

/** Watch until a debate has run to the manager's rating (at most `ms`): collect overlaps, the most lines shown and the smallest type. */
const watch = (page, ms) => page.evaluate(async (ms) => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width }; };
  const hits = (a, b) => a.l < b.r - 1 && a.r > b.l + 1 && a.t < b.b - 1 && a.b > b.t + 1, shown = (q) => [...document.querySelectorAll(q)].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0);
  const out = { chatHits: new Set(), labelHits: new Set(), outside: 0, maxLines: 0, minFont: 99, samples: 0 }; let done = false; const end = performance.now() + ms, stage = box(document.querySelector('.stage'));
  while (!(done && out.samples > 5) && performance.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    const labels = shown('.lbl'), chat = shown('.chat')[0];
    labels.forEach((a, i) => labels.slice(i + 1).forEach((b) => { if (hits(box(a), box(b))) out.labelHits.add(`${a.firstChild.textContent} / ${b.firstChild.textContent}`); }));
    if (!chat || !chat.querySelector('li')) continue;
    const c = box(chat); out.samples++; if (chat.querySelector('li.boss') && out.maxLines >= 2) done = true; out.maxLines = Math.max(out.maxLines, chat.querySelectorAll('li').length);
    for (const e of shown('.lbl, .tally > div')) if (hits(box(e), c)) out.chatHits.add(e.textContent);
    if (c.l < stage.l - 1 || c.r > stage.r + 1 || c.t < stage.t - 1 || c.b > stage.b + 1) out.outside++;
    for (const e of chat.querySelectorAll('li, li b')) out.minFont = Math.min(out.minFont, parseFloat(getComputedStyle(e).fontSize));
  }
  return { ...out, chatHits: [...out.chatHits], labelHits: [...out.labelHits] };
}, ms);

async function one(t, b, name, [w, h]) {
  const page = await b.newPage({ viewport: { width: w, height: h } }), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  // Without a graphics card a drawn frame takes most of a second. The checks are about the page's layout, so the 3D
  // drawing is skipped (the camera still moves) except for the screenshots.
  await page.route('**/three-OrbitControls-*.js', async (route) => { const res = await route.fetch(); await route.fulfill({ response: res, body: `${await res.text()}
;(() => { const R = THREE.WebGLRenderer; THREE.WebGLRenderer = function (o) { const r = new R(o), draw = r.render.bind(r); r.render = (s, c) => { if (window.__draw) draw(s, c); else c.updateMatrixWorld(); }; return r; }; })();` }); });
  await page.goto(`${BASE}/factory.html`);
  await page.click('#speed'); // 2×
  for (const view of ['line', 'room']) {
    const tag = `${name} ${w}px · ${view === 'room' ? 'full room' : 'whole line'}`;
    if (view === 'room') await page.click('#room');
    await page.waitForFunction(() => document.querySelectorAll('.chat:not([hidden]) li').length >= 2, null, { timeout: 60000, polling: 100 });
    const r = await watch(page, 45000);
    t.ok(r.samples > 5, `${tag}: the debate is shown in the chat`, r);
    t.ok(!r.chatHits.length, `${tag}: the chat covers no label or counter`, r.chatHits);
    t.ok(!r.labelHits.length, `${tag}: station labels do not collide`, r.labelHits);
    t.ok(!r.outside, `${tag}: the chat stays inside the picture`, String(r.outside));
    t.ok(r.maxLines >= 3, `${tag}: at least three lines of the exchange fit`, String(r.maxLines));
    t.ok(r.minFont >= 11, `${tag}: chat text is at least 11 px`, String(r.minFont));
    await page.waitForFunction(() => document.querySelectorAll('.chat:not([hidden]) li').length >= 3, null, { timeout: 30000, polling: 50 });
    await page.click('#play'); await page.evaluate(() => { window.__draw = true; }); await page.waitForTimeout(1500);
    await page.locator('.stage').screenshot({ path: `${OUT}/factory-${name.replace(' ', '-')}-${view}.png` });
    await page.evaluate(() => { window.__draw = false; }); await page.click('#play');
  }
  await page.click('#room');
  t.eq(await page.evaluate(() => [document.querySelector('.stage').classList.contains('room'), document.querySelector('#room').getAttribute('aria-pressed')]), [false, 'false'], `${name} ${w}px · Full room switches back to the whole line`);
  t.ok(!errors.length, `${name} ${w}px · no script errors`, errors);
  await page.close();
}

(async () => {
  const t = checker(), b = await chromium.launch();
  await Promise.all(Object.entries(SIZES).map(([n, s]) => one(t, b, n, s).catch((e) => t.ok(false, `${n}: ran to the end`, e.message.slice(0, 200)))));
  await b.close(); process.exit(t.done('factory'));
})();
