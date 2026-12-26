// Replay and ML Signals show why something failed: a bad symbol in Replay, a training run without price data.
// Run: bash tests/start.sh && python3 tests/e2e/reset.py && node tests/browser/feed_errors.cjs [folder for screenshots]
const fs = require('fs'), path = require('path'), os = require('os');
const { chromium, checker, openApp, go, api, settle } = require('./lib.cjs');
const PRICES = path.join(process.env.TD_TEST_DIR || path.join(process.env.TMPDIR || os.tmpdir(), 'trading-desk-test'), 'prices.json');
(async () => {
  const t = checker(), browser = await chromium.launch(), before = fs.readFileSync(PRICES, 'utf8'), shots = process.argv[2];
  const feed = (errors) => { fs.writeFileSync(PRICES + '.tmp', JSON.stringify({ ...JSON.parse(before), _errors: errors })); fs.renameSync(PRICES + '.tmp', PRICES); };
  try {
    const app = await openApp(browser, [1440, 900]), page = app.page;
    feed({ BADSYM: [404, 'No data found'], '*': [429, ''] });
    await api(page, '/api/config', { method: 'PUT', body: JSON.stringify({ config: { desk_mode: 'full' } }) });
    await page.reload(); await settle(page, 2500);
    await go(app, 'replay', 1500);
    const sym = page.locator('#replay input').first(); await sym.fill('BADSYM'); await sym.press('Enter');
    await page.waitForFunction(() => /no data for BADSYM/.test(document.querySelector('#replay').textContent), null, { timeout: 15000 }).catch(() => {});
    t.ok(await page.evaluate(() => /no data for BADSYM/.test(document.querySelector('#replay').textContent)), 'Replay names the symbol Yahoo does not know');
    if (shots) await page.screenshot({ path: path.join(shots, 'replay_bad_symbol.png') });
    await go(app, 'ml', 2500);
    await page.locator('#ml button', { hasText: 'Train swing model' }).click();
    await page.waitForSelector('#mlResult', { timeout: 30000 }).catch(() => {});
    const text = await page.evaluate(() => document.querySelector('#mlResult')?.textContent || '');
    t.ok(/Swing model was not trained \(stocks\).*limiting requests/.test(text), 'a failed training says why next to the button', text);
    t.ok(await page.evaluate(() => !document.querySelector('#banner').classList.contains('hidden')), 'and in the banner');
    t.ok(await page.locator('#ml button', { hasText: 'Train swing model' }).isEnabled(), 'the button can be pressed again');
    if (shots) { await page.locator('#mlResult').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, 'ml_training_failed.png') }); }
    await page.reload(); await settle(page, 2500); await go(app, 'ml', 2500);
    t.ok(await page.evaluate(() => /The last training of the swing model failed/.test(document.querySelector('#ml').textContent)), 'the failure is still shown after a reload');
    await api(page, '/api/config', { method: 'PUT', body: JSON.stringify({ reset: true }) });
  } finally { fs.writeFileSync(PRICES, before); await browser.close(); }
  process.exit(t.done('feed errors'));
})().catch((e) => { console.error(e); process.exit(2); });
