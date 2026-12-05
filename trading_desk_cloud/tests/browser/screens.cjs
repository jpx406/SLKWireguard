// Screen checks that need more than "it renders": the Invest screen, the desk-limits editor behind the "Change" link,
// and the Quant Terminal's TERMINAL | PAIRS switch. Each is run at desktop (1440 px) and phone (390 px) width.
// Run: bash tests/start.sh && python3 tests/e2e/reset.py && node tests/browser/screens.cjs
const { chromium, SIZES, checker, openApp, go, api, pageBox, settle } = require('./lib.cjs');

async function invest(t, app, tag) {
  const { page } = app, before = app.findings.length;
  await go(app, 'invest');
  await page.waitForSelector('#invest .inv-top', { timeout: 15000 }).catch(() => {});
  const d = await api(page, '/api/invest'), paper0 = await api(page, '/api/paper');
  const v = await page.evaluate(() => ({ headline: document.querySelector('#invest .inv-headline')?.textContent || '', note: document.querySelector('#investNote')?.textContent || '', kpis: document.querySelectorAll('#invest .inv-kpi').length,
    cards: [...document.querySelectorAll('#invest .inv-card')].map((c) => ({ sym: c.querySelector('.inv-sym')?.textContent, badge: c.querySelector('.inv-badge')?.textContent, label: c.querySelector('.inv-label')?.textContent, cls: c.className, score: c.querySelector('.inv-score')?.getAttribute('aria-label') })),
    evidence: document.querySelectorAll('#invest .inv-ev .inv-f').length, deskLine: !!document.querySelector('#invest .desk-line'), err: !!document.querySelector('#invest .msg.err') }));
  t.ok(!v.err && v.headline.length > 10, `${tag} · Invest shows one headline that says what to do`, v.headline);
  t.eq(v.headline, d.headline, `${tag} · Invest: the headline is the one GET /api/invest returns`);
  t.eq(v.note, `as of ${d.day}`, `${tag} · Invest: the toolbar says which day the answer is for`);
  t.ok(d.ideas.length > 0 && v.cards.length === d.ideas.length, `${tag} · Invest: one card per idea (${d.ideas.length})`, v.cards.length);
  t.eq(v.cards.map((c) => c.sym), d.ideas.map((i) => i.symbol), `${tag} · Invest: cards are in the order of the API (best first)`);
  const WORD = { buy: 'Buy', consider: 'Small position', wait: 'Wait', avoid: 'Avoid' };
  t.eq(v.cards.map((c) => c.badge), d.ideas.map((i) => WORD[i.action]), `${tag} · Invest: every card carries its verdict (Buy / Small position / Wait / Avoid)`);
  t.ok(v.cards.every((c) => !/short/i.test(c.badge + c.label)), `${tag} · Invest: long side only, no card says short`);
  t.eq(v.cards.map((c) => c.score), d.ideas.map((i) => `Score ${i.score} of 100`), `${tag} · Invest: the score meter has the score as its label`);
  t.ok(v.kpis === 5, `${tag} · Invest: account line (equity, cash, positions, risk, largest position)`, v.kpis);
  t.ok(v.evidence === d.evidence.length && v.evidence > 0, `${tag} · Invest: "how much each input can be trusted" lists every input`, v.evidence);
  t.ok(v.deskLine, `${tag} · Invest: the desk-limits line is on the screen`);
  // "Show every reason" opens and closes the list of factors
  const card = page.locator('#invest .inv-card').first(), more = card.locator('button', { hasText: /Show every reason|Hide the reasons/ });
  const hidden0 = await card.locator('.inv-why').evaluate((n) => n.hidden);
  await more.click();
  const open = await card.evaluate((c) => ({ hidden: c.querySelector('.inv-why').hidden, rows: c.querySelectorAll('.inv-why .inv-f').length, expanded: [...c.querySelectorAll('button')].find((b) => /reason/.test(b.textContent)).getAttribute('aria-expanded') }));
  t.ok(hidden0 && !open.hidden && open.expanded === 'true' && open.rows === d.ideas[0].factors.length, `${tag} · Invest: "Show every reason" opens every factor of the idea`, { hidden0, ...open, want: d.ideas[0].factors.length });
  await more.click();
  t.ok(await card.locator('.inv-why').evaluate((n) => n.hidden), `${tag} · Invest: the same button closes it again`);
  await page.locator('#investRefresh').click(); await settle(page, 800);
  t.ok((await page.locator('#invest .inv-card').count()) === d.ideas.length, `${tag} · Invest: Refresh redraws the same list`);
  const paper1 = await api(page, '/api/paper');
  t.ok(paper1.orders.length === paper0.orders.length && paper1.positions.length === paper0.positions.length, `${tag} · Invest: looking at the screen places no order`);
  const box = await pageBox(page);
  t.ok(!box.overX && box.scrollY === 0, `${tag} · Invest: fits the window (no sideways overflow, page not scrolled)`, box);
  t.ok(app.findings.length === before, `${tag} · Invest: no script error, console error or failed request`, app.findings.slice(before));
}

async function deskEditor(t, app, tag) {
  const { page } = app, before = app.findings.length;
  await api(page, '/api/config', { method: 'PUT', body: JSON.stringify({ reset: true }) });
  await go(app, 'invest');
  const line = page.locator('#invest .desk-line');
  await line.waitFor({ timeout: 15000 });
  const change = line.locator('button', { hasText: 'Change' });
  t.ok((await change.count()) === 1, `${tag} · desk limits: the line has a "Change" link for the admin`);
  t.ok(/5 open at once/.test(await line.textContent()), `${tag} · desk limits: the line shows the limits in force`, await line.textContent());
  const edge = await line.evaluate((n) => { const cs = getComputedStyle(n); return { w: parseFloat(cs.borderLeftWidth), c: cs.borderLeftColor }; });
  t.ok(edge.w >= 2, `${tag} · desk limits: the line has its coloured left edge`, edge);
  await change.scrollIntoViewIfNeeded(); await change.click();
  const dlg = page.locator('dialog#deskDlg');
  await dlg.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  t.ok(await dlg.evaluate((d) => d.open).catch(() => false), `${tag} · desk limits: "Change" opens the dialog`);
  const cfg0 = (await api(page, '/api/config')).config;
  const shown = await dlg.evaluate((d) => Object.fromEntries([...d.querySelectorAll('input[type=number]')].map((i) => [i.name, Number(i.value)])));
  t.ok(Object.keys(shown).length >= 15 && Object.entries(shown).every(([k, v]) => cfg0[k] === v), `${tag} · desk limits: the dialog shows the stored values`, Object.entries(shown).filter(([k, v]) => cfg0[k] !== v));
  const fit = await dlg.evaluate((d) => { const r = d.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), w: innerWidth, over: document.documentElement.scrollWidth > innerWidth + 1 }; });
  t.ok(fit.left >= 0 && fit.right <= fit.w && !fit.over, `${tag} · desk limits: the dialog fits the window`, fit);
  // Cancel changes nothing
  await dlg.locator('input[name=max_concurrent]').fill('4');
  await dlg.locator('button', { hasText: 'Cancel' }).click();
  t.ok(!(await dlg.evaluate((d) => d.open)), `${tag} · desk limits: Cancel closes the dialog`);
  t.eq((await api(page, '/api/config')).config.max_concurrent, 5, `${tag} · desk limits: Cancel saves nothing`);
  // Save changes GET /api/config and every copy of the line
  await change.click(); await dlg.waitFor({ state: 'visible' });
  await dlg.locator('input[name=max_concurrent]').fill('3');
  await dlg.locator('input[name=max_trades_per_day]').fill('7');
  await dlg.locator('input[name=src_deep]').uncheck();
  await dlg.locator('button[type=submit]', { hasText: 'Save' }).click();
  await page.waitForFunction(() => !document.getElementById('deskDlg').open, null, { timeout: 10000 }).catch(() => {});
  await settle(page, 600);
  const c1 = await api(page, '/api/config');
  t.ok(!(await dlg.evaluate((d) => d.open)), `${tag} · desk limits: Save closes the dialog`);
  t.eq([c1.config.max_concurrent, c1.config.max_trades_per_day], [3, 7], `${tag} · desk limits: saving changes what GET /api/config returns`);
  t.eq(c1.config.sources_off, ['deep'], `${tag} · desk limits: unticking a source switches it off`);
  t.eq(c1.config.max_entries_per_symbol_per_day, cfg0.max_entries_per_symbol_per_day, `${tag} · desk limits: fields that were not touched keep their values`);
  const text = await line.textContent();
  t.ok(/at most 7 entries a day, 3 open at once/i.test(text) && /Switched off: Deep Analysis/.test(text), `${tag} · desk limits: the line on the screen updates at once`, text);
  await go(app, 'dashboard');
  const dash = await page.locator('.pane[data-section="dashboard"] .desk-line').first().textContent().catch(() => '');
  t.ok(/3 open at once/.test(dash), `${tag} · desk limits: the Dashboard shows the same numbers`, dash);
  // a value outside its bounds is not accepted as typed
  await go(app, 'invest'); await change.click(); await dlg.waitFor({ state: 'visible' });
  await dlg.locator('input[name=max_concurrent]').fill('999');
  await dlg.locator('button[type=submit]', { hasText: 'Save' }).click(); await settle(page, 600);
  const c2 = (await api(page, '/api/config')).config.max_concurrent;
  t.ok(c2 <= 50, `${tag} · desk limits: a value above the maximum is refused or clamped (stored: ${c2})`);
  if (await dlg.evaluate((d) => d.open)) await dlg.locator('button', { hasText: 'Cancel' }).click();
  // Back to defaults
  await change.click(); await dlg.waitFor({ state: 'visible' });
  await dlg.locator('button', { hasText: 'Back to defaults' }).click();
  await page.waitForFunction(() => !document.getElementById('deskDlg').open, null, { timeout: 10000 }).catch(() => {});
  const c3 = await api(page, '/api/config');
  t.ok(c3.config.max_concurrent === 5 && c3.config.max_trades_per_day === 10 && c3.config.sources_off.length === 0, `${tag} · desk limits: "Back to defaults" restores them`, c3.config);
  t.ok(c3.config.broker_mirror !== true, `${tag} · desk limits: the Alpaca paper mirror stays off`);
  t.ok(app.findings.length === before, `${tag} · desk limits: no script error, console error or failed request`, app.findings.slice(before));
}

async function quant(t, app, tag) {
  const { page } = app, before = app.findings.length;
  await page.evaluate(() => { try { localStorage.removeItem('quantView'); } catch { /* private mode */ } state.quant.view = 'terminal'; });
  await go(app, 'quant', 2000);
  const view = () => page.evaluate(() => ({ buttons: [...document.querySelectorAll('#quant .q-view button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]), form: !!document.querySelector('#quant .q-pform'), sub: document.querySelector('#quant .q-sub')?.textContent || '',
    stored: (() => { try { return localStorage.getItem('quantView'); } catch { return null; } })(), text: document.querySelector('#quant').innerText.length, tags: [...document.querySelectorAll('#quant .q-tag')].map((x) => x.textContent) }));
  await page.waitForSelector('#quant .q-view button', { timeout: 15000 }).catch(() => {});
  let v = await view();
  t.eq(v.buttons, [['TERMINAL', 'true'], ['PAIRS', 'false']], `${tag} · Quant: the TERMINAL | PAIRS switch starts on TERMINAL`);
  t.ok(!v.form && v.text > 200, `${tag} · Quant: the terminal view is drawn`, v.text);
  await page.locator('#quant .q-view button', { hasText: 'PAIRS' }).click();
  await page.waitForSelector('#quant .q-pform', { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => state.pairs && !state.pairs.busy && (state.pairs.data || state.pairs.err), null, { timeout: 30000 }).catch(() => {});
  await settle(page, 1200);
  v = await view();
  t.eq(v.buttons, [['TERMINAL', 'false'], ['PAIRS', 'true']], `${tag} · Quant: PAIRS is pressed after clicking it`);
  t.ok(v.form && /PAIRS · /.test(v.sub), `${tag} · Quant: the pairs view shows its form and title`, v.sub);
  t.eq(v.stored, 'pairs', `${tag} · Quant: the choice is remembered`);
  t.ok(v.tags.some((x) => /NO ORDERS/.test(x)), `${tag} · Quant: the pairs view says it is signals only`, v.tags);
  const pd = await page.evaluate(() => ({ err: state.pairs.err, a: state.pairs.data?.a, b: state.pairs.data?.b, passes: state.pairs.data?.engle_granger?.passes, inputs: [...document.querySelectorAll('#quant .q-pform input')].map((i) => i.name) }));
  t.ok(!pd.err && pd.a && pd.b, `${tag} · Quant: the default pair is analysed without an error`, pd);
  t.ok(['a', 'b', 'entry', 'exit'].every((n) => pd.inputs.includes(n)), `${tag} · Quant: the pair form has both legs and the entry / exit levels`, pd.inputs);
  let box = await pageBox(page);
  t.ok(!box.overX && box.scrollY === 0, `${tag} · Quant: the pairs view fits the window`, box);
  // test another pair from the form
  await page.locator('#quant .q-pform input[name=a]').fill('SPY'); await page.locator('#quant .q-pform input[name=b]').fill('QQQ');
  await page.locator('#quant .q-pform button[type=submit]').click();
  await page.waitForFunction(() => state.pairs && !state.pairs.busy && state.pairs.a === 'SPY' && (state.pairs.data || state.pairs.err), null, { timeout: 30000 }).catch(() => {});
  await settle(page, 800);
  const p2 = await page.evaluate(() => ({ err: state.pairs.err, legs: state.pairs.data ? [state.pairs.data.a, state.pairs.data.b].sort() : null, sub: document.querySelector('#quant .q-sub')?.textContent }));
  t.ok(!p2.err && JSON.stringify(p2.legs) === JSON.stringify(['QQQ', 'SPY']) && /SPY/.test(p2.sub) && /QQQ/.test(p2.sub), `${tag} · Quant: TEST PAIR analyses the pair typed into the form`, p2);
  await page.locator('#quant .q-view button', { hasText: 'TERMINAL' }).click();
  await page.waitForFunction(() => !document.querySelector('#quant .q-pform'), null, { timeout: 15000 }).catch(() => {});
  await settle(page, 1200);
  v = await view();
  t.eq(v.buttons, [['TERMINAL', 'true'], ['PAIRS', 'false']], `${tag} · Quant: TERMINAL switches back`);
  t.ok(!v.form && v.stored === 'terminal' && v.text > 200, `${tag} · Quant: the terminal is drawn again and the choice is stored`, { form: v.form, stored: v.stored, text: v.text });
  box = await pageBox(page);
  t.ok(!box.overX && box.scrollY === 0, `${tag} · Quant: the terminal view fits the window`, box);
  t.ok(app.findings.length === before, `${tag} · Quant: no script error, console error or failed request`, app.findings.slice(before));
}

(async () => {
  const t = checker(), b = await chromium.launch();
  for (const name of ['desktop', 'phone']) {
    const app = await openApp(b, SIZES[name]), tag = `${name} ${SIZES[name][0]}px`;
    for (const part of [invest, deskEditor, quant]) {
      try { await part(t, app, tag); } catch (e) { t.ok(false, `${tag} · ${part.name} ran to the end`, String(e.message || e).split('\n')[0].slice(0, 300)); }
    }
    await api(app.page, '/api/config', { method: 'PUT', body: JSON.stringify({ reset: true }) }).catch(() => {});
    await app.ctx.close();
  }
  await b.close(); process.exit(t.done('screens'));
})().catch((e) => { console.error(e); process.exit(2); });
