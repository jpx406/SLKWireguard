// Swing mode in the browser: the day-trading screens leave the menu, the switch in Desk limits brings them back.
// Run: bash tests/start.sh && python3 tests/e2e/reset.py && node tests/browser/swing.cjs
const { chromium, checker, openApp, go, api, settle } = require('./lib.cjs');
(async () => {
  const t = checker(), browser = await chromium.launch();
  const app = await openApp(browser, [1440, 900]), page = app.page;
  await api(page, '/api/config', { method: 'PUT', body: JSON.stringify({ reset: true }) });
  await page.reload(); await settle(page, 3500);
  const tabs = async (group) => { await page.locator('.nav-group', { hasText: group }).click(); await settle(page, 700); return page.evaluate(() => [...document.querySelectorAll('#subnav button')].map((b) => b.textContent.trim())); };
  t.eq(await page.evaluate(() => document.body.dataset.deskMode), 'swing', 'the desk starts in swing mode');
  t.eq(await page.evaluate(() => state.nav.main), 'invest', 'swing mode opens on Invest');
  const lab = await tabs('Lab'), charts = await tabs('Charts'), ideas = await tabs('Ideas');
  t.ok(!lab.includes('Replay') && lab.includes('ML Signals') && lab.includes('Kronos') && lab.includes('Strategies') && lab.includes('Quant & Pairs'), 'Lab shows Strategies, ML Signals, Kronos and Quant & Pairs', lab);
  t.ok(!charts.includes('Monitor') && !charts.includes('Crypto'), 'Charts has no Monitor or Crypto tab', charts);
  t.ok(!ideas.includes('Options Flow') && ideas.includes('Deep Analysis'), 'Ideas has no Options Flow tab', ideas);
  await go(app, 'invest', 3500);
  const line = await page.evaluate(() => document.querySelector('#invest [data-desk]')?.textContent || '');
  t.ok(/Swing desk/.test(line) && /swing plans only/.test(line), 'the desk line says it is a swing desk', line.slice(0, 160));
  await page.locator('#invest [data-desk] button', { hasText: 'Change' }).click(); await settle(page, 800);
  t.ok(await page.evaluate(() => document.querySelector('#deskDlg input[name="desk_mode"][value="swing"]').checked && document.querySelector('#deskDlg [name="swing_requires_deep"]').checked), 'the settings show Swing selected and the Deep Analysis gate on');
  await page.check('#deskDlg input[name="desk_mode"][value="full"]'); await page.click('#deskDlg button.primary'); await settle(page, 1500);
  const lab2 = await tabs('Lab'), charts2 = await tabs('Charts');
  t.ok(lab2.includes('Replay') && lab2.includes('ML Signals') && charts2.includes('Monitor'), 'switching to day trading brings the screens back without a reload', [lab2, charts2]);
  t.eq((await api(page, '/api/config')).config.desk_mode, 'full', 'the mode is saved');
  await api(page, '/api/config', { method: 'PUT', body: JSON.stringify({ reset: true }) });
  await browser.close(); process.exit(t.done('swing'));
})().catch((e) => { console.error(e); process.exit(2); });
