# Tests

Three layers. Everything is paper trading on a local server with a mock price feed: no test can reach a broker.

| Layer | Where | Needs | Command | Time |
|---|---|---|---|---|
| Unit | `tests/unit/*.test.mjs` | Node 22, nothing running | `npm test` | about 1 s |
| End to end | `tests/e2e/test_*.py` | the local test server | `npm run test:e2e` | about 1.5 min |
| Browser | `tests/browser/*.cjs` | the local test server, Playwright with Chromium | `npm run test:e2e` | about 3 min |

## Commands

```bash
npm test                              # unit tests only: fast, no server (same as npm run test:unit)
npm run test:e2e                      # start the server, run tests/e2e and tests/browser, stop the server
bash tests/run-e2e.sh --no-browser    # the same without the browser tests
bash tests/run-e2e.sh --keep          # leave the server running afterwards
```

Working on one test:

```bash
node --test tests/unit/exits.test.mjs                      # one unit file
node --test --test-name-pattern="fitExits" tests/unit/*.test.mjs

bash tests/start.sh                                        # server on :8787, price feed on :8798
python3 tests/e2e/test_risk_gate.py                        # one e2e file
python3 tests/e2e/test_risk_gate.py Limits.test_cooldown_after_a_stop
python3 tests/e2e/reset.py && node tests/browser/screens.cjs
python3 tests/e2e/reset.py && node tests/browser/smoke.cjs /tmp/shots   # optional folder for screenshots
bash tests/stop.sh
```

`TD_TEST_DIR` chooses where the test state lives (default `$TMPDIR/trading-desk-test`): the database, `prices.json`,
the server logs (`wrangler.log`, `yahoo.out`) and the process ids. Set it the same way for `start.sh`, the tests and
`stop.sh`.

## The local test server (`tests/start.sh`, `tests/stop.sh`)

`start.sh` starts two processes and waits until the API answers:

- `tests/mock_yahoo.py` on port 8798: a stand-in for the Yahoo chart API. It reads `prices.json`
  (`{SYM: [[minutes_ago, open, high, low, close], ...]}`, oldest first) on every request, so a test moves the market by
  rewriting the file. The same bars are returned for every bar size.
  An intraday range past Yahoo's limit gets HTTP 422, and `"_errors": {SYM or "*": [status, description]}` makes symbols fail.
- `wrangler dev` on port 8787 with sign-in bypassed (`DEV_NO_AUTH=1`: every request is the admin), prices from the mock
  feed, and the clock moved to the next trading day 10:30 New York (weekends and the holidays in `src/briefs.ts` are
  skipped). The clock then runs normally, so a server left running for hours drifts past the close: start it again.

Nothing in the repo is written. The settings are passed with `--env-file` (so `.dev.vars` is neither read nor
changed) and the local D1 is kept under `$TD_TEST_DIR/state` with `--persist-to` (not in `.wrangler/state`). Every
start begins with an empty database.

`start.sh` refuses to start when port 8787 or 8798 is taken by something it did not start. `stop.sh` ends only the two
process groups whose ids `start.sh` wrote to `$TD_TEST_DIR/pids`; it never kills by name, so another `wrangler dev`
on the same machine is left alone.

## Unit tests (`tests/unit`)

`lib/bundle.mjs` bundles modules from `src/` with esbuild into a temp folder and imports them
(`const { sanitizeDesk } = await load("deskcfg")`). The tests call the pure functions only: no database, no network.

| File | What it pins down |
|---|---|
| `deskcfg.test.mjs` | `DEFAULT_DESK` values, `sanitizeDesk` clamping and list filters, `inBlackout`, `sourceOf`, `entryTypeOf` (breakout words wait for a close, pullback words are "the most to pay", geometry when there are no words, explicit type wins, the copy desk waits) |
| `deepmap.test.mjs` | `deepDecision`: Sell is never a short by itself, a short needs trader action Short and no cash / avoid language, a long needs manager and trader to agree; `stagedSize` ("35-40% of a normal position" is 0.375) |
| `exits.test.mjs` | `applyExit` (a stop only moves away from the entry, 0.35 x ATR day floor, 2 x ATR swing floor, 1.5R / 3R targets, 0.3% / 2% without an ATR), `sanitizeExit`, `atrAsOf` is causal, `fitExits` (too few plans, noise, a consistently better multiple, better on old plans only, multiple 0 never chosen), `edgeOf` |
| `learn.test.mjs` | `replay` with the three entry types (never reached is `no_trigger`, fill at the close that confirms, no chasing, stop slippage, gaps, targets, time exits, swing window, causality), `spearman`, `scoreGateFrom`, `backtestSignals` with and without the stop floor, `dailyAtrOfBars`, `walkSignalExit` |
| `pairs.test.mjs` | a synthetic cointegrated pair passes and its hedge ratio and half-life are recovered, independent walks pass at most 10% of the time, `kalman` and `rollingZ` are causal, `zscoreTest` fills on the next bar, `analyzePair` |
| `invest_deepscore.test.mjs` | `trendOf`, `decide` (thresholds, two proven inputs for a Buy, risk-off, "get out"), `forwardReturns`, `isHit`, `gateFrom` |
| `market_errors.test.mjs` | what a failed or empty Yahoo answer becomes: kinds, messages, HTTP status, the single retry, nothing bad cached (fetch is a stand-in) |
| `ml_training_errors.test.mjs` | `loadHistory` (benchmark missing, three failures in a row, fewer than half loaded, symbols left out), too short a period, `runState` |
| `strategy.test.mjs` | the failure analyzer (a group with a positive total R is never flagged; a loser needs 20 trades and an upper bound below zero), allow-lists, `ruleBlocks`, `guardRules` (never a rule set that keeps nothing), `validateRows`, `applyScoreGate`, `buildProposal` |
| `picks_health_promote.test.mjs` | `normalizePick` ("AMDSell long", "UPBDSWING", "HYPE32196-USDSWING", real tickers that end in a word), `routineHealth`, `isLimitError`, `validatePromotion` |

Statistical tests use a seeded random generator (`rng` in `lib/bundle.mjs`), so they give the same answer every run.

## End-to-end tests (`tests/e2e`)

Python `unittest` against the running server. `lib.py` has the helpers: `api()`, `sql()` (the local D1, opened
directly as the SQLite file wrangler keeps; `TD_SQL=wrangler` uses `wrangler d1 execute --local` instead, slower),
`market()` / `set_prices()` (the mock feed), `brief()` / `run_brief()` (insert a finished scan brief and run the
every-minute job), `tick()` (run the job and wait until it has finished), `rewind()` (make an order or position
older, so the bars of the last minutes count as having come after it), and `clean()`.

Every test starts from a clean desk (`clean()` in `setUp`): a 100,000 paper account with auto-trade on, default desk
limits and exit policy, no briefs, no logs. Each test uses its own symbols, because the worker remembers a symbol's
daily ATR for 30 minutes. The market-regime size multiplier is switched off in the account settings so that sizes
are exact numbers.

How a test drives the order engine: a finished brief is inserted into `briefs` (`status = 'done'`, day = the New York
date of the shifted clock), the scheduled job is triggered (`/cdn-cgi/handler/scheduled`), and the orders, positions
and the risk log are read back from the database. The Claude agent is not configured locally (`AGENT_ID` is empty);
the job must auto-trade anyway, and one test says so.

| File | What it covers |
|---|---|
| `test_order_engine.py` | a breakout pick is placed and waits (`stop_on_close`), fills only at a five-minute close beyond the trigger, and is not chased; a pullback pick above the market fills at the market; the stop is at least 0.35 x daily ATR from the real starting price; size from risk % and the 20% cap; a trade risking under 0.25% of equity is skipped; a brief cannot place a second order for a symbol (client id); the job works without `AGENT_ID`; stale prices, other days and low scores place nothing |
| `test_risk_gate.py` | entries per symbol per day, cooldown after a stop, max concurrent, max per day, daily and weekly loss halt (manual orders still allowed), per-source kill switch, crypto off by default, the account kill switch, account limits stricter than the desk's |
| `test_exits_manual.py` | copy-desk picks (slot `winners` or an insider / congress / fund source) become swing trades (`exit_mode` hold, 10 sessions, 1.5 x ATR stop, 3R target); manual orders fill "entry = the most to pay" and are not gated; an automatic stop fills 0.05% worse than its price (a manual one does not); the scale-out exit sells half at +1R and never leaves the stop under break-even |
| `test_market_errors.py` | Replay's 5- and 1-minute history stays inside Yahoo's limits (the mock feed refuses longer ranges with HTTP 422); bad symbols, rate limits, refused lookbacks and empty ranges are answered in words; swing training names the symbols it left out, and fails with the reason while keeping the model in use |
| `test_api.py` | `GET/PUT /api/config` (shape, defaults, clamping, reset), `/api/sources`, `/api/tradelog`, `/api/exits`, `/api/invest`, `/api/strategies`, `/api/pairs?a=..&b=..`, `/api/paper` |
| `reset.py` | not a test: puts default prices and an empty account back (run before the browser tests) |

## Browser tests (`tests/browser`)

Playwright scripts (CommonJS, because `package.json` says `"type": "module"`). Each prints one `PASS` / `FAIL` line
per check and exits non-zero when a check failed. `lib.cjs` has the shared helpers.

| File | What it covers |
|---|---|
| `smoke.cjs` | every screen at 1440, 1000 and 390 px: no script error, console error or failed request, no error box or banner, not empty, not stuck on "Loading…", no sideways overflow, the page itself not scrolled; then "no screen overflows sideways at 390 px" per screen; then the Auto Trader switch must not move the page at 1000, 820 and 390 px. Screens added to the page later are found automatically. The Flow screen needs an outside feed and is reported, not counted; small touch targets are reported, not counted |
| `screens.cjs` | at 1440 and 390 px: the Invest screen (headline, one card per idea in API order, verdict badges, "Show every reason", no order placed); the desk-limits editor (the "Change" link on the blue-edged line opens the dialog, Cancel saves nothing, Save changes `GET /api/config` and the line on every screen, "Back to defaults"); the Quant Terminal's TERMINAL / PAIRS switch (pressed state, the pairs form, a pair typed into the form, switching back) |
| `feed_errors.cjs` | Replay names an unknown symbol; a failed swing training shows its reason next to the button, in the banner and after a reload |

`tests/smoke.cjs` is kept as a one-line wrapper so the old command (`node tests/smoke.cjs`) still works.

## When a test fails

- Run it again on its own first. The server reloads when a file under `src/` or `public/` is saved, and a request
  that lands in the middle of a reload can fail.
- `$TD_TEST_DIR/wrangler.log` has the server's log; the risk log (`SELECT * FROM risk_log`) says why the gate refused
  an entry, and most e2e assertions print it.
- If the server has been running for hours its clock is past the session the tests expect: `lib.py` says so; start it
  again with `bash tests/start.sh`.
