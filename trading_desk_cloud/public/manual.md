# Trading Desk — User Manual

This manual explains every section of the desk, the strategy behind each one, how to read its recommendations, and at the end a complete routine for getting the most out of all the tools together.

**Three facts to keep in mind while reading.**

1. **Everything is paper money.** The desk cannot place a real order anywhere. It simulates fills against real market prices.
2. **Nothing here is financial advice or a promise of profit.** The desk gives opinions with evidence. Most trading edges are small and many disappear; the desk is built to measure that honestly, not to hide it.
3. **The AI suggests; plain code decides.** Risk limits, the kill switch and the market-regime rules cannot be overridden by any AI opinion.

---

## Contents

0. Swing mode: how the desk works now
1. Core ideas you need first
2. The screen: top bar, sidebar, right panel
3. Auto Trader (the simple master control)
4. Dashboard
5. Quant Terminal
6. Chart
7. Market Board
8. Briefs & Autopilot (the scans)
9. Paper Trading
10. Monitor and chart windows
11. Winners / copy desk
12. Deep Analysis
13. Crypto
14. Performance (the learning loop)
15. Journal
16. Kronos forecasts
17. Copilot and Position Size
18. The safety layer
19. Settings and costs
20. **The full guideline: how to use everything together**
21. Glossary
22. Troubleshooting

---

## 0. Swing mode: how the desk works now

The desk is a **swing desk** by default. It looks for trades that last days, not minutes.

**What the desk does in swing mode**

1. After the close, the swing scan proposes a few swing plans (long only).
2. A red-flag check looks at every pick for facts that make a multi-day trade a bad idea: earnings within a week, a new share offering, a guidance cut, a legal blow, a halt, a going-concern warning. It can only stop a trade.
3. The swing model (machine learning: a neural network and boosted decision trees) reads every pick. It can only stop a trade, and only while it has a proven edge and is at least 70% confident against the pick. Until it has that edge it only watches, and its reads are recorded on ML Signals.
4. Deep Analysis debates every pick (up to the limit per scan): a bull and a bear argue for two rounds, a risk desk comments, a manager gives a rating. A plan is traded on the paper account only if the debate agrees (manager Buy or Overweight, trader Buy).
5. The position has a stop 2 × daily ATR away and a target at least 3 times the risk. It stays open up to 20 sessions.

**What is off**

- Day-trade plans and candle signals are not traded automatically.
- The pre-market, pre-open, open, midday and power-hour routines do not run.
- Monitor, Options Flow, Replay and Crypto are hidden from the menu. ML Signals stays, because its swing model checks every swing pick.
- Positions are not closed at the end of the day.

**What you do each day.** Open **Invest** once, after the close or before the open. Read the recommendations and the open positions. That is all swing mode asks of you.

**Why a plan was not traded.** Look at the risk log in Paper Trading. "red-flag" means the red-flag check found a dated fact against the trade and names it. "debate-gate" means Deep Analysis did not agree, did not finish within two hours, is out of date (older than 3 days, or the price has moved more than 7% since), or was not run for that symbol. "swing mode" means the plan was a day trade.

**Settings.** On the desk line press **Change**:

- **Mode**: "Swing" or "Day trading and swing". The second brings back every screen and routine.
- **Red-flag check on every swing pick**: untick it to trade without the check.
- **Swing model check on every swing pick**: untick it so the model never stops a pick. Its reads are still recorded.
- **A swing plan is traded only after a fresh Deep Analysis agrees**: untick it to trade swing plans without the debate.

**Is the gate worth it?** Open **Deep Analysis**. The scorecard compares every rating with SPY over the same sessions, because a rising market lifts most stocks. "Did the gate help?" compares the picks the gate let through with the picks it stopped. It gives a verdict once 20 of each have been checked, about two to three months. Until 20 bullish ratings have been checked, plans trade at half size.

The sections below describe every screen, including the ones swing mode hides.

## 1. Core ideas you need first

**A plan.** Every recommendation is a plan with four numbers: an **entry** (the most you pay on a buy, the least you accept on a short), a **stop-loss** (where you admit you are wrong), one or two **targets** (where you take profit) and a **size**. A recommendation without these is only an opinion.

**R (risk units).** 1R is the distance from entry to stop. A trade that hits a target twice as far as the stop makes +2R; a stopped trade loses −1R. The desk measures everything in R so that a $50 stock and a $70,000 coin can be compared.

**Why R matters more than win rate.** With targets at 2R you only need to win a little over one trade in three to break even. With targets at 1R you need more than half. Always read win rate and average R together.

**Score (0–100).** The scan's own judgment of a setup's quality. It is an opinion; the Performance page checks whether higher scores really win more (calibration).

**Horizon.** *Day* plans are opened and closed the same session. *Swing* plans are held for days until the stop or target.

**Long and short.** Long = buy first, profit if it rises. Short = sell first, profit if it falls.

**Sessions (New York time).** Pre-market 07:00–09:30, regular 09:30–16:00, after-hours 16:00–20:00. Crypto trades all day, every day.

**The overnight session (since 6 December 2026).** Nasdaq and NYSE Arca now also trade US stocks overnight, 21:00–04:00 New York, after a one-hour pause at 20:00. It runs Sunday to Thursday nights; there is none on Friday or Saturday night or on the evening before a holiday. **The desk does not trade it.** In those hours no paper order fills and no stop triggers, exactly as before, and Paper Trading says "OVERNIGHT SESSION" instead of "MARKET CLOSED". The reasons:
- The exchanges accept only limit orders overnight and do not trigger stop orders, so a stop would not protect a real position there either.
- Volume is thin, and the desk's price feeds deliver no overnight bars to fill against.
- Nothing else moved: the official close is still 16:00, daily bars and the previous close use it, a swing trade is still counted in sessions, and an order placed after 20:00 still belongs to the next trading day (the exchanges date overnight trades the same way).

What it changes for you: a stock can now move between 21:00 and 04:00 on news, so the price at 07:00 may already be far from the close. Stops and entries then fill at the first pre-market price, as with any gap. The pre-market and full scans are told to read the overnight high, low and volume together with the pre-market levels.

**Completed bars only.** Candle signals and automatic entries only use bars that have finished, so nothing appears and then vanishes.

---

## 2. The screen

**Finding your way (new).** The sidebar has six groups instead of twenty separate screens. Pick a group, then a screen from the strip of tabs at the top:

| Group | Screens | The question it answers |
|---|---|---|
| **Home** | Invest, Dashboard, How it works | What should I do today, and how is the account doing? |
| **Ideas** | Market Board, Winners, Deep Analysis, Research, Options Flow | Where do trade ideas come from? |
| **Trade** | Auto Trader, Paper Trading | What is the desk trading, and what do I hold? |
| **Charts** | Chart, Monitor, Crypto | What is the price doing? |
| **Lab** | Replay, Strategies, ML Signals, Kronos, Quant & Pairs | Experiments that still have to prove themselves |
| **Review** | Performance, Journal | What worked, what did not, and why? |

A group remembers the screen you last used in it. On a phone the bottom bar shows Watchlist, Home, Trade, Charts and More; **More** lists every screen under the same six headings. Briefs, Copilot and Position Size stay in the side panel on the right.

**One score everywhere (new).** Auto Trader's verdict and the Invest screen now use the same rule, so a stock cannot be "Buy setup" on one and "Wait" on the other. Each input (trend, scan plan, Deep Analysis, the rule-based analysts, Kronos, the ML model) adds points only as far as its own record allows. A **Buy** needs 68 points or more **and at least two proven inputs in favour**; with one proven input the most it can be is "Worth a look" (a small position).

**Top bar.** Sidebar toggle (collapses the menu to icons), the rules badge (*Paper Mode* when your trading rules are loaded), clocks for Riyadh and New York, the market state with a countdown, the Claude status dot, your account, the right-panel toggle and Preferences.

**Sidebar.** The list of sections and, under it, your **watchlist**. Clicking a watchlist symbol changes the symbol everywhere: Chart, Dashboard and Quant Terminal follow at once.

**Right panel.** Three tabs: **Briefs** (the scans and their results), **Copilot** (chat with the agent) and **Position Size** (a risk calculator).

**Collapsing.** The sidebar and the right panel collapse with their top-bar buttons. Any section heading with a small triangle collapses when clicked. All choices are remembered on the device.

**Phone and tablet.** A tablet shows the sidebar and one section. A phone shows one section with a tab bar (Watchlist, Chart, Board, Paper, More).

---

## 3. Auto Trader

**What it is.** The one screen for running automatic paper trading. It has a **Stocks** tab and a **Crypto** tab. If you only learn one section, learn this one.

### How to use it

1. **Pick a style** (top). *Conservative*: only verdicts of 70 or more, entries from the plan only, 3 trades at most. *Balanced*: 60 or more, plan or a strong candle signal, 5 at most. *Active*: 50 or more, 8 at most.
2. **Set the money per trade.** The size of each trade is this amount divided by the entry price.
3. **Turn the master switch on.** The desk turns Auto on for everything the style accepts, best verdict first. Off stops them all. You can also use the switch on any single row.
4. **Click a row** to see its clean chart with the entry, stop and target lines, what the desk recommends and why, and the levels.
5. **Adjust levels if you want.** Change the stop-loss, the target or the money for that symbol and press *Save levels*. The screen shows what you lose at the stop and gain at the target before you commit.
6. **In a trade**, the same fields move the open position's stop and target, and *Sell now* closes it.

### The verdicts

| Verdict | Meaning | What to do |
|---|---|---|
| Buy setup / Short setup | Score 65+, the evidence agrees | Auto on is reasonable |
| Worth a look | 55–64, fair but not strong | Smaller amount, or confirm with a Deep Analysis |
| Wait | Under 55, or no plan yet | Leave Auto off; run a scan |
| Avoid | Crash regime, or your own strategy rules exclude it | Skip |
| Missed | Price is already past the stop or the target | Do not chase |
| In trade | You hold it | Manage stop and target |

### The strategy behind the verdict

The verdict starts at 50 and moves with the evidence:

- **The scan's plan and score** move it the most (a score of 88 adds about 23 points).
- **Deep Analysis rating** adds up to 15 points when it agrees with the trade's direction and subtracts when it disagrees.
- **Kronos forecast** adds or subtracts up to 15 points by its probability.
- **Reward against risk**: +5 when the target is at least twice the risk, −10 when it is less than the risk.
- **Market regime**: −5 in sideways or jumpy markets; in a crash everything becomes Avoid.
- **Your approved strategy rules** turn a plan they exclude into Avoid.
- **Price against the levels**: a plan the price has already run through becomes Missed.

### The Six and the market radar

Under the recommendation you will find **The Six**: six rule-based analysts that each look at the price bars with one job and vote from bearish to bullish.

| Agent | Job | What it measures |
|---|---|---|
| NOVA | finds the ceiling | room up to the recent high and down to the recent low |
| ORIN | prices the tail | how bad the bad case is against your stop |
| VESK | holds the trend | moving averages and the strength of the recent move |
| LUMA | reads the flow | buying against selling volume, and volume against normal |
| KIRA | cuts losers early | fresh reversal candles, price against VWAP and EMA 9 |
| DASH | scales the open | the opening drive, the gap, the opening range |

Their average is the consensus (−100 to +100) and it moves the verdict by up to 8 points. They are arithmetic on real bars, instant and free, and the screen says plainly that they are not six AI models. The more of them agree, the more the consensus means.

The **Cleanest now** chip is the market radar: every symbol ranked by liquidity, tight bars, active volume, one-sided flow and trend. It answers "which market is easiest to trade right now", the idea behind bots that watch hundreds of markets and trade the cleanest one.

### Recommendations

- Start with **Balanced** and a small amount.
- Prefer rows where at least two independent sources agree (scan score plus a Deep rating, for example).
- A switch on a row with *no plan* lets the desk trade strong candle signals only. That is the least-proven entry type; keep the amount small.
- Do not widen a stop to avoid being stopped out. Move a stop only in the direction that reduces risk.

---

## 4. Dashboard

**How it works** (Home, third tab) is an animated 3D picture of the desk as a factory. Each crate is one stock idea. It rides a conveyor from the swing scan to the paper account, and each station can push it off the line: the range gauge, the red-flag check, the swing model, the debate room and the risk gate. People in hard hats are Claude agents following skills; monitors are statistical models; server cabinets are plain code with fixed rules. In the debate room the bull and the bear square up and argue, and a chat above the room shows the exchange line by line, ending with the trader and the manager's rating. The debate is the slowest station, so crates queue in front of it. Click a station label to read what it does. Drag to look around; Pause, Speed and Restart shift are above the picture. It is a simulation with example tickers and made-up stop rates, not your desk's record: the real figures are on Deep Analysis, Kronos and Performance.

**What it is.** The overview. Use it at the start and end of the day.

- **Cards:** paper equity, today's result, win rate and average R of the last 90 days of plans, the active strategy version, today's plans.
- **Live chart** of the selected symbol with signals and the plan monitor.
- **Strategy performance:** your paper equity against simply holding SPY since your first trade. If you are not beating buy-and-hold over months, the automatic trading is not adding value yet.
- **Strategy research:** a heat-map of the candle-signal rule over minimum strength and hold time for the selected symbol. Green cells made money in the test, red cells lost. Hover for trade counts and out-of-sample results.
- **Backtest results:** total R, win rate, drawdown and trade count of the signal rule on the selected symbol, after costs.
- **Paper trading:** open positions and today's plans with their live status.

**How to read the heat-map.** A single bright green cell surrounded by red is luck. A block of green neighbours is more believable. Always check the out-of-sample value in the hover.

---

## 4a. Invest (the simple screen)

**What it is.** One screen that answers "what should I buy today, and how much?" from everything the desk knows. Open **Invest** in the sidebar.

**How to read it.**

- The **headline** is the answer for today: how many ideas qualify, or "nothing qualifies" (doing nothing is a position too). Under it, the state of the market and your account: cash, open positions, risk per trade.
- Each **card** is one symbol with a verdict: **Buy**, **Small position**, **Wait** or **Avoid**, and a score out of 100 (68 or more is a buy, 58 to 67 a small position).
- A buy shows the trade the way the desk would place it: about how many shares, where to buy, the stop (2 × the stock's daily range away), the target (3 times the risk), how long to give it, and how many dollars it risks. **Open a paper order with these levels** fills the order ticket for you; nothing is sent until you confirm.
- **Show every reason** lists each input that speaks for or against, with a tag: *counted*, *small weight* or *shown, not counted*.

**Why some inputs do not count.** Every input has to earn its place with its own results. The daily trend counts because it was the one thing that held up over six years of prices. A scan plan counts fully only when the scans' own replayed record is positive beyond chance; Deep Analysis by its scorecard; Kronos only after 30 scored forecasts with 55% right. Anything unproven is still shown so you can read it, but it cannot push an idea to "Buy". The table at the bottom, **How much each input can be trusted**, shows where each one stands on your own data.

**Limits.** Long side only (shorts lost in every test). It is research on a paper account, not advice, and the screen never places an order by itself. In a rising market many stocks will show "Small position": holding the index is the benchmark they all have to beat.

### Desk limits (one set of numbers)

The blue-edged line on Invest, Paper Trading, Auto Trader, Deep Analysis and the Dashboard is the same sentence everywhere: how many automatic entries a day, how many open at once, the risk per trade, and when new entries stop. The admin presses **Change** to edit them, to switch a part of the desk off (scan routines, copy desk, candle signals, plans, Deep Analysis, strategy auto-trader), or to turn on things that are off until they prove themselves (crypto auto-trading, the Kronos veto, more signal grades).

What the limits do, in plain terms:

- **At most 10 automatic entries a day, 5 open at once, 2 per symbol.** After a stop on a symbol the desk waits 30 minutes before trying it again.
- **Daily and weekly halt.** If the account is down 1% on the day (3% on the week), no new automatic entries are placed. Open positions keep their stops and targets. Your own manual orders are never blocked.
- **Breakouts wait.** A plan such as "buy the break above 88.10" no longer buys at 87.40 because that is cheaper. It waits until a 5-minute bar closes above 88.10, and does not chase if the price is already far past it. Pullback plans still buy at the market when the market is below the entry.
- **No tiny trades.** A trade that would risk less than 0.25% of the account is skipped: it cannot pay for its costs. The Auto Trader row says so and tells you to raise that chart's amount.
- **Each skip says why.** The note on an Auto Trader row names the filter: opening blackout, blocked pattern, grade not allowed, stop too tight, risk too small, or the risk gate's own reason.

### What else changed after the audit (18 November 2026)

- **Dashboard.** "Paper vs SPY" now also shows the fair comparison: the index scaled to how much of your account was actually invested. A new table, **Results by source**, shows each part of the desk (manual, scan routines, copy desk, candle signals, plans, Deep Analysis, strategies) with trades, win rate, P&L, average R and a verdict; the admin can switch a losing part off right there. Win rates say whether they count closed trades or replayed plans.
- **Performance.** The failure analyzer no longer calls a group a loser because its win rate is low. A group is a loser only when it has 20 or more plans and even the optimistic end of its average result is below zero. Groups that make money are listed as **kept** and can become an allow-list. A proposal that would leave fewer than 30 trades in the test period is rejected automatically, with the reason. A **Score calibration** panel shows whether higher scores really did better; when they did not, the score threshold is set aside and the allow-list is used.
- **ML Signals.** Each grade shows its result in the past test next to its live record (signals are logged and scored whether or not they were traded). A grade may trade only after 50 live signals with a positive low end. Old models show "needs retraining": press **Train**.
- **Deep Analysis.** A scorecard checks every rating 5, 10 and 20 sessions later. Each result is compared with SPY over the same sessions. Until 20 bullish ratings have been checked after 10 sessions, Deep Analysis plans trade at half size; when under 45% beat SPY and the average is behind, they are not traded. "Sell" now means *get out of the long*, not *short it*.
- **Kronos.** It no longer starts a paid run that cannot finish: it checks the sandbox first, pauses itself after a failure, and shows what it has cost so far. The free built-in forecast answers in the meantime.
- **Journal.** Every closed paper trade appears automatically with its source, plan, result in R and exit reason; you can add a note to any trade.
- **TV Strategies.** **Promote to rule** keeps a tested strategy with its in-sample and out-of-sample numbers for the admin to approve or reject. Approval does not start trading by itself.
- **Quant Terminal.** Trimmed to the panels with real inputs (equity, risk, the win-probability update, the analog matcher, correlation) plus Pairs.
- **Briefs.** A routine health table (last success, cost, failures in 7 days) and a banner when a routine fails, is skipped or the API spend cap is hit. The Market Board says how old the scan on screen is.
- **Wording.** Short positions read "Sold short at" and "Cover".

### New tools (December 2026)

**Replay (Lab).** Practise on a past day without touching your paper account. Pick a symbol and a day; the chart reveals one bar at a time (Play, Step, speed). Enter a stop and a target, then Buy or Sell short: the order fills at the next bar's open, exactly as the desk would. At the end you see your trades in R against simply buying at the open and selling at the close, and **What would the desk have done?** shows the trades the desk's own candle-signal rule would have taken that day and which filter would have blocked each. *Exam* mode only moves forward; *Review* mode lets you scrub freely. Finished exam sessions are kept in a table so you can see whether practice is improving.

**Journal tags and review (Review).** Give each closed trade a *setup* tag (breakout, pullback…) and a *mistake* tag (chased, stop too tight, moved stop…). The Review block then shows results per tag, per source, per hour and per weekday, names your three most expensive mistakes, and counts untagged trades. The **chart** link on a trade opens it in Replay with the entry and exit marked.

**Walk-forward and Portfolio (Lab › Strategies).** *Walk-forward* is a stricter test than the single in-sample / out-of-sample split: settings are chosen on one stretch of history and judged only on the stretch that follows, several times over. It says "holds up" only when the unseen parts have 30 or more trades, are positive, positive in most folds, not far below the tuned result, and beyond what chance explains. On pure random prices that verdict appears about 2% of the time. *Portfolio* runs one strategy across several symbols with shared money and a limit on positions held at once, against simply holding those symbols.

**Nightly check (Lab › Strategies › Promoted).** Every evening each approved strategy is tested again on fresh prices. The admin switch "Run approved strategies automatically (paper)" lets the desk arm the paper auto-trader for those that still pass and pause the ones that fail, with the reason. It is off until you turn it on.

**Alerts on your phone (Desk limits › Change › Alerts).** The desk can message you on Telegram (or call a web address) when an automatic order fills, a position closes, trading halts, a routine fails, the losing-streak guard pauses something, and with a summary after the close. Set it up once from your PC, then tick the events you want:

```
.\node_modules\.bin\wrangler.cmd secret put TELEGRAM_BOT_TOKEN
.\node_modules\.bin\wrangler.cmd secret put TELEGRAM_CHAT_ID
```

**Alpaca paper mirror (Desk limits › Change).** Optional and off by default. When on, each automatic paper order that fills in the desk is also sent to your Alpaca *paper* account, and the desk shows the difference between its own fill and Alpaca's. The desk can only reach Alpaca's paper address; it cannot reach a live account. It needs Alpaca paper-trading keys.

**Housekeeping.** Once a night the desk deletes old log rows (risk log, signal log, caches, long report texts). Your trades, orders, plans, journal and research are never deleted.

## 5. Quant Terminal

**What it is.** A dense, always-dark terminal view of the same data, for people who like to see everything at once. It follows the selected symbol.

| Panel | What it shows | How to use it |
|---|---|---|
| Account | Equity, trades, win rate, average R/R, Sharpe, equity curve, drawdown gauge | The gauge runs 0–10 toward your drawdown limit; above 7 is a warning |
| Candles | Live 5-minute bars | Context |
| Resolution grid | The latest plans as tiles, green won, red lost, amber open | Click a tile to switch symbol |
| Excursion survival | Share of plans that reached +1R, +2R, +3R, and that went against you | If many reach +1R but few reach +2R, nearer targets would pay better |
| Order flow aurora | Buying and selling pressure estimated from bars | A rising amber line with green dominance supports longs |
| Range membrane | Volatility ridges over recent windows | "Stretched" means ranges are unusually wide: smaller size |
| Phase vortex | How many watchlist symbols move the same way | 100% coherence means the market, not the stock, is driving |
| Ruin cone | 300 simulated futures from your own results | P(ruin) is the chance of hitting your drawdown limit; keep it low |
| Analog matcher | The most similar past windows and what followed | A hint, not a forecast; needs agreement elsewhere |
| Bayesian update | Your win probability after the evidence | Compare with the break-even rate printed below it |

**The KILL SWITCH** in the header cancels working orders, closes every paper position and stops automatic entries until you press it again.

**Honesty note.** The tape-pressure panel is an estimate from bars and the range panel replaces an order book the desk does not have. Both are labelled.

### Pairs view

Press **PAIRS** in the terminal header (TERMINAL takes you back; the desk remembers your choice). A pairs trade buys one stock and shorts a related one, betting that the gap between them closes. The view answers three questions before it shows any signal, one panel each, on up to three years of daily prices:

1. **Engle-Granger: is it really cointegrated?** The desk fits `log A = alpha + beta × log B + spread`. Beta is the hedge ratio. It then tests whether the spread keeps returning to a level or wanders off like a random walk. The test statistic must be −3.34 or lower (the 5% level). The gauge also shows the same test on the first and second half of the history; a pair that passes only on the whole sample is marked *caution*. Two stocks that move together day to day (high correlation) can still drift apart for good, so correlation alone proves nothing.
2. **Ornstein-Uhlenbeck: how fast does it revert?** The **half-life** is the number of trading days in which half of a gap closes. Between 2 and 60 days is tradable on daily bars. Shorter is eaten by costs; longer ties up money while the relationship may change.
3. **Kalman filter: is the hedge ratio still right?** The cyan line is the ratio re-estimated one day at a time; the dashed line is the ratio fixed on the first 60% of the history. A drift above 15% means the fixed ratio is stale.
4. **Z-score rule: fade the extremes, exit near the mean.** Z is how many typical gaps the spread is from its recent mean. Beyond +2 the desk would short the spread (short A, buy B); below −2 it would buy it (buy A, short B); it closes when z is back inside ±0.5, and gives up beyond ±4 or after four half-lives. You can change the entry and exit levels. The table tests the rule on the last 40% of the history, which the fixed ratio never saw, with fills at the next day's open and 0.02% cost per leg.

The line under the verdict is today's reading: **long spread**, **short spread**, **flat**, **wait** or **no trade**, with how many dollars of B to hold per dollar of A. When the pair fails the cointegration test, or the hedge ratio is negative, it always says *no trade*.

**Pair scanner.** Below the panels, about twenty classic pairs (KO/PEP, XOM/CVX, V/MA…) and the pairs of your first eight watchlist symbols are ranked by the test, strongest first. Select a row to open it. Results are kept for 30 minutes.

**Honesty notes.** Signals only: the Pairs view places no orders, and the paper account cannot yet hold a two-leg position as one trade. The test ignores the cost of borrowing the short leg. Scanning many pairs finds some that pass by luck (about 1 in 20), which is why a pair must also pass in both halves. On the last three years of data most famous pairs do **not** pass: that is the usual result, not a fault.

---

## 6. Chart

**What it is.** The full chart of one symbol.

- **Range and bar size:** 1D, 5D, 1M, 3M, 1Y; bars from 1 minute to daily.
- **Indicators:** VWAP (the session's average price weighted by volume), EMA 9 and EMA 20 (short moving averages), PDH/PDL (previous day's high, low and close).
- **Signals:** candle patterns on completed bars. **Models** chooses which run: classic patterns, extended patterns, the trend gate and volume confirmation.
- **Auto:** automatic paper trading for this one chart, with an amount and an entry rule.
- **Window:** opens the chart in its own browser window.
- **Plan bar** under the chart: what the plan monitor sees (waiting for entry, in trade, exit).

### The candle strategy

A candle pattern alone is weak evidence. The desk therefore adds context:

- **Trend gate.** A bullish reversal counts only after a downtrend or a flat market; a bearish one only after an uptrend or flat.
- **Volume confirmation.** A bar with 1.3 times the usual volume adds a star.
- **Strength.** One star means the trend fits; two stars means the trend fits and volume confirms. Automatic entries need the first star at least and a "strong" pattern family (engulfing, morning or evening star, three soldiers or crows, piercing line, dark cloud, kickers, three inside or outside, inside-bar breakout).
- **Reliability per chart.** Each chip shows the pattern's past win rate on this very symbol. Patterns proven bad here are skipped by the autopilot.

**When a signal becomes a trade (Auto with signals):** entry at the close of the pattern bar, stop just beyond the pattern's low (long) or high (short), target at twice the risk, at most 4 entries per symbol per day, 30 minutes of pause after an exit.

**Recommendations.** Use signals as timing inside a plan, not as the plan. The best case is a strong bullish signal near a plan's entry. Check *Pattern reliability* on the Performance page before trusting a pattern on a symbol.

---

## 7. Market Board

**What it is.** The full result of one scan: market regime and summary, index levels, sector performance, breadth, today's events, and the ranked recommendations.

**Using it.** Click a row to open the plan: a chart with the risk and reward zones, the catalyst, the exit plan and what invalidates the idea. Buttons place a paper order with the plan pre-filled, open it on the main chart, or run a Deep Analysis.

**Reading a pick.** Check, in order: the catalyst (why today), the setup (what pattern), score and confidence, reward against risk (prefer 2 or more), the **edge** sentence (why it should work) and the **bear case** (why it could fail). A pick whose bear case sounds stronger than its edge is a pass.

**Filters.** The full scan can be filtered by price, volume, market cap, sector and more (scan filters, admin).

---

## 8. Briefs & Autopilot (the scans)

**What it is.** The scheduled research runs. Each one is a session of the Claude agent using your trader skills. Turn *Autopilot* on and tick the routines you want; or press *Run Now*.

| Routine | New York | What it does | Strategy |
|---|---|---|---|
| Pre-market scan | 08:00 | Gappers, news, calendar | Early list |
| Full market scan | 08:15 | Every skill over the whole market | The day's main plan |
| Crypto scan | 08:30, every day | Market overview, trending and top movers, your pairs | Swing plans with halved risk |
| Winners / copy desk | 08:40 | What proven buyers are buying | Follow insiders, funds, Congress |
| Final pre-open plan | 09:10 | Refresh levels before the bell | Drop what faded |
| Opening range update | 09:50 | First 20 minutes | What is triggering |
| Midday check | 12:30 | Afternoon setups | Continuation, VWAP reclaims |
| Power hour | 15:00 | Last-hour setups | Closing strength or weakness |
| End-of-day review | 16:15 | What worked, what was missed | Lessons |
| Swing setups | 16:40 | Daily and weekly charts | 2–10 day holds |

**What every scan reads first.** Your active strategy rules, the playbook built from your own track record, and fresh Kronos forecasts. Later scans start from the morning's plan and only refresh what changes during the day, which saves cost.

**After a scan.** Picks scoring 65 or more get a Deep Analysis automatically (up to 5 per scan). If auto-trade is on, picks that pass your triggers and the risk gate become paper orders.

**Recommendations.** For a day trader: full scan, pre-open plan and opening range update. For a swing trader with little time: swing setups and winners only. Each scan costs money; see section 19.

---

## 9. Paper Trading

**What it is.** Your simulated account, starting at $10,000. Each user has their own; you can view others' accounts read-only.

**Order ticket.** Market or limit, sized by shares, dollars or risk percent, with an optional stop-loss and take-profit, and an exit mode: *End of day* (closed 5 minutes before the close) or *Hold* (kept until stop, target or you close it).

**How fills work.**

- The entry is the most you pay. If the market is already at or below it (long), the order fills now at the market price; otherwise it waits.
- Fills are checked every minute on 1-minute bars.
- If one bar touches both the stop and the target, the stop counts. This is deliberately pessimistic.
- A price that gaps through the stop before entry cancels the order.
- Stocks trade in the three sessions; crypto fills at any hour, in fractions.

**Settings & Auto-Trade.** Auto-trade takes scan recommendations by your triggers: minimum score, which scans, long or short only, minimum reward-to-risk, minimum price, time window, maximum positions, maximum trades per day, a daily loss limit, blocked symbols. Sizing: risk percent of equity, the recommended shares, fixed dollars, or quarter Kelly.

**Chart autopilot list.** Every per-symbol Auto with its state, with Stop and Remove.

**Recommendations.** Risk 1% of equity or less per trade. Keep the daily loss limit on (2–3% of equity is common). Let trades reach the stop or target instead of closing early out of nerves; the statistics only mean something if you follow the plan.

---

**Adding paper money.** Paper Trading › Settings › "Add paper money": type an amount and press **Add Money**. Orders, positions and history stay as they are. The amount is added to your cash and to the money you put in, so it does not count as profit and does not move the drawdown guard. Your return in % is then measured on the larger total. "Reset with This Amount" is still there and still deletes everything.

## 10. Monitor and chart windows

**Monitor** is a grid of live charts (2×2 up to 4×3) of your watchlist or any symbols you type, each with signals and a plan-status line, plus one combined signal feed. **Windows** opens charts in separate browser windows for several screens. Use these to watch; use Auto Trader to act.

---

## 11. Winners / copy desk

**What it is.** A copy-trading desk built on public disclosures rather than a copy-trading app.

**The strategy, in order of evidence.**

1. **Insider cluster buys.** Several officers or directors buying their own company's stock on the open market within 30 days. This is the best-documented edge in academic work. It weakens in illiquid stocks and with large position sizes.
2. **Congress.** New buys disclosed by members. Evidence for copying *after* the filing delay is weak, so these add conviction but do not time an entry.
3. **Superinvestors and funds.** New positions and adds by long-term managers. The data is at least 45 days old: conviction only.
4. **Leaderboards and social interest.** Timing only, never a reason by itself.

Names where several independent source types agree rank highest. Each becomes a day or swing plan with entry, stop and targets.

**Using it.** *Run Now*, read the *Followed by* chips, tick the plans you like, set an amount and press *Auto-trade selected*.

**Recommendations.** Favour picks with an insider cluster plus one other source. Treat a pick supported only by social interest as a pass. These work better as swings than as day trades.

---

## 12. Deep Analysis

**What it is.** A slower second opinion on one symbol from TradingAgents: four analysts (market, news, fundamentals, sentiment), a bull-against-bear debate, a trader, a risk desk and a portfolio manager, ending in a rating: **Buy, Overweight, Hold, Underweight, Sell**.

**Using it.** Type a symbol and run it, or let the autopilot run it on picks scoring 65 or more. It takes 5–15 minutes. Open a run to read the bull case, the bear case, the trader's plan and the full report. It keeps a decision log and learns from its own settled calls.

**The strategy.** It answers "should I hold this for days?", not "should I buy in the next ten minutes?". Its rating badge appears across the app and moves the Auto Trader verdict by up to 15 points.

**Recommendations.** Use it to confirm swing ideas and to veto day trades that fight a Sell rating. It is the most expensive analysis per symbol, so do not run it on everything.

---

**Red-flag checks.** Below the scorecard, the last checks are listed: each pick with "no red flag found", a note such as the next earnings date, or STOPPED and the fact that stopped it.

**How ratings are judged.** A rating is "right" when the price went its way. That alone proves little in a rising market, so the scorecard also shows the return against SPY and how often the rating beat SPY after 10 sessions. The size of Deep Analysis plans follows that record.

**The debate, round by round.** Each new analysis shows the rounds of the debate: the bull's best point, the bear's answer, and at the end what the risk desk said. Analyses made before this change do not have it.

## 13. Crypto

**What it is.** A separate desk for pairs such as BTC-USD, ETH-USD, SOL-USD, with two views.

- **Desk:** a grid of live charts like the Monitor. Each tile has Kronos (forecast), Deep, Paper Buy, Auto and FOMO.
- **Dashboard:** crypto profit and loss, positions, win rate, the latest scan and the outcomes of crypto plans.

**What is different from stocks.** No sessions and no closing bell: orders fill at any hour, positions are held until the stop or target, and the autopilot works at weekends. Sizes can be fractions.

**The strategy.** Crypto moves three to five times more than stocks, so the crypto scan plans swings with half the usual risk. Bitcoin sets the regime: when BTC is in a crash state the desk stops opening crypto trades.

**FOMO.** The FOMO app has no public interface the desk can connect to. The buttons open it; any real trade there is tapped by you. The desk only analyses.

**Recommendations.** Keep crypto to a small share of the account. Use Balanced or Conservative. Expect wider stops.

---

## 14. Performance (the learning loop)

**What it is.** Where the desk checks itself and improves. This is the most important section for long-term results.

**How outcomes are measured.** Every recommendation is recorded when it is made and then replayed only on the bars that came after it: did the price reach the entry, then the target or the stop, or did time run out? Plans that never triggered and losers are kept, so the record cannot flatter itself.

**Reading the numbers.**

- **Win rate with its lower bound.** "60% wins, lower bound 31%" from 10 trades means the sample is too small to promise anything. Trust groups with 30 or more trades.
- **Average R.** Positive means the group made money per trade.
- **Profit factor.** Total wins divided by total losses; above 1.3 is decent.
- **Calibration.** If the 80–100 score group does not win more than the 60–69 group, the score is not informative yet.
- **Tables** by scan, setup type, score, hour, horizon, side, source, symbol and market regime show where money is made and lost.

**The self-improving loop.**

1. **Observe:** all plans and trades are logged.
2. **Analyze:** the failure analyzer lists what goes wrong with evidence (a losing setup type, a losing hour, drawdown, overtrading, slippage, a losing regime).
3. **Reason:** *Propose from statistics* or *Ask Claude to reason* turns that into candidate rules.
4. **Validate:** each proposal is replayed on the past, split into an older part and a newer unseen part. The verdict says *improves*, *neutral*, *worse* or *insufficient*.
5. **Update:** you approve or reject. One version is active at a time; *Retire* returns to no rules.

Approved rules are enforced: scans read them, and automatic trading skips plans that break them.

**The playbook.** A short text of what has worked and what has not, placed at the top of every scan's instructions.

**Candle patterns.** *Pattern reliability* shows each pattern's record on the selected symbol; *Backtest signal rule* tests the automatic signal rule there, after costs, against simply holding.

**Recommendations.** Approve a version only when the verdict is *improves* on at least 30 trades and it keeps more than half of the trades. Review once a week, not daily. Fewer rules are better than many.

---

### Exit engine: why trades are no longer stopped out by noise

At the bottom of the self-improving loop there is a panel called **Exit engine**. It answers one problem: automatic trades were being stopped out too often.

**What was wrong.** Two things, both measured on real prices:

- *The stops were too close.* A stock moves a certain amount on a normal day (its **ATR**, the average daily range). A stop placed closer than a third of that range is hit by ordinary wobble more than half the time, whether the idea was right or not. On 12,000 real signals the tight stop was hit 57% of the time; the same trades with a stop at 0.35 × ATR were hit 18% of the time and lost a quarter as much.
- *The stop was measured from the planned entry, not the real one.* If the plan said "buy at 131.25, stop 129.90" and the market was at 130.00, the trade filled at 130.00 and sat 10 cents from its stop.

**What the desk does now.** For every automatic entry (from scans or from the chart autopilot):

1. The stop is at least **0.35 × daily ATR** away for a day trade and **2 × ATR** for a swing trade, measured from the real starting price. If the plan's stop is further, it is kept.
2. The position is made **smaller** when the stop is widened, so the dollars at risk do not change.
3. The target is at least **1.5 times the risk** (day) or **3 times** (swing).
4. A swing trade that hits neither level is closed after **20 sessions**.
5. Swing **shorts** from scans are not auto-traded (over six years of daily data shorts lost in every test).

The note on each order says what was changed, for example *stop widened from 99.8 to 98.6 (0.35 × daily ATR 4)*.

**The guard.** Two lines at the top of the panel say whether day-trade and swing entries are trading normally or **paused**. A type is paused when at least 30 of its plans settled in the last 60 days, they lost on average by more than chance can explain, and the last 20 are still negative. Plans keep being scored while paused, and entries resume by themselves when results recover. You can switch the guard off.

**It learns.** Each settled plan is replayed with every stop distance, and the two tables show the result side by side (how often stopped, win rate, average R, and the same for the most recent plans). After each close the desk changes its own distance only when another one was clearly better on old **and** recent plans. Untick "Let the desk re-fit…" to keep your own numbers. **Re-fit now** runs it immediately; **Back to defaults** restores the measured values.

**Not used on purpose:** moving the stop to break-even and trailing stops. Both made results slightly worse in every test.

**Honest limit.** A wider stop stops noise and costs from deciding the trade. It cannot turn a bad idea into a good one. If the picks themselves have no edge, the guard is what stops the losses, and the tables are where you will see it.

## 15. Journal

Your own notes on real or paper trades, with statistics. Writing why you took a trade and what happened is the cheapest improvement tool there is. Use it for anything the automatic record cannot know: your mood, a rule you broke, news you reacted to.

---

## 16. Kronos forecasts

**What it is.** A statistical model trained on billions of price bars. Given the last 400 bars it samples possible futures and reports the average path, a band, the chance of closing higher and the expected move.

**Using it.** Type a symbol, choose a bar size and press Forecast. The first run takes several minutes; later ones about a minute. The result draws on the chart as a dashed line with a dotted band.

**Two models.** *Kronos* runs in the agent's sandbox (minutes, costs a session). *Instant (built-in)* runs at once and free: it resamples this symbol's own past returns, an honest baseline with no opinion beyond recent drift and volatility. If a Kronos run fails, the row shows the reason and the agent's notes, and the built-in forecast is used instead so the chart still gets a band.

**Is it useful?** Unproven. The page scores every forecast once its time has passed, per model: Kronos is only worth its cost if it beats the built-in baseline. Rely on it only while the direction hit rate is above 55% and the Brier score is below 0.22 over 30 or more forecasts. It knows nothing about news.

**Recommendations.** Treat it as one more vote. Never trade on it alone.

---

**The range job (what the forecasts are for now).** A forecast is no longer asked "up or down?": no model of this kind has shown it can tell, and the desk no longer counts a forecast's direction anywhere. It is asked how far the price is likely to travel, which can be checked and which a swing desk can use.

- After every scan the desk makes a 20-session range for each swing pick: the free built-in one always, and Kronos on the first 3 (a paid run each; the number is a setting, 0 turns Kronos off).
- Both models are scored on the same bars: how often the price landed inside the 10-90% band (80% is right) and the interval score (narrow and right beats wide and right). The Kronos page shows the table.
- A range changes a trade only from a model with a record: 30 scored daily forecasts. Kronos is used only while it beats the built-in model on paired forecasts; otherwise the built-in range is used, scaled so that 80% of past outcomes would have landed inside.
- What it may do to a swing plan: widen the stop by up to 1.5 times when it expects clearly more movement than the stock has shown lately (the size shrinks with it), and skip a plan whose target has under 2% chance of being reached. The order note shows the chance of reaching the target and of touching the stop. Skips are in the risk log under "range".
- Settings: Desk limits › Change › "Forecast range may widen a swing stop…" and the two numbers under "Forecast range (swing plans)".
- In swing mode the Kronos screen stays in the menu (Lab › Kronos).

## 17. Copilot and Position Size

**Copilot.** Chat with the agent that has your skills. Good questions: "check this plan against my rules", "what is the catalyst in NVDA today", "explain why this pick was scored 72". It can never place an order.

**Position Size.** Enter account size, risk percent, entry and stop. It returns the number of shares, the dollar risk and the 1R, 2R and 3R targets, and can draw the plan on the chart.

---

## 16a. TV Strategies

**TV Strategies** holds the 23 classic rule-based strategies found on TradingView (moving-average crosses, RSI, MACD, Supertrend, breakouts and others), a tester that shows how each would have done, and a switch to let one trade your paper account.

### Testing a strategy

1. Type a symbol and press **Load**. Choose the bar size (5m, 15m, 1h, 1D) and whether it may go long, short or both.
2. Pick a strategy from the list under the chart. One sentence says how it trades.
3. Change its settings if you like and press **Test**. **Standard settings** puts them back.

The chart marks every entry with an arrow (green up for long, red down for short) and exits with the result.

### The tabs

- **Overview:** the five headline numbers and the account curve. The dashed grey line is simply holding the symbol. The red strip underneath is the drawdown: how far the account was below its best at each point.
- **Performance:** the full table for all trades, longs and shorts.
- **Trades analysis:** result by month (or by day on intraday bars), each trade in order, and how the results are spread.
- **List of trades:** every trade with dates, prices and result.
- **All strategies:** all 23 on your symbol, best first. Click one to test it.
- **Auto trade:** let the strategy trade paper money.

### The numbers

| Number | Meaning | Good sign |
|---|---|---|
| Total P&L | growth of the account over the period | above buy & hold |
| Max drawdown | largest fall from a peak | small enough that you would have stayed with it |
| Profitable trades | share of winners | on its own means little: trend strategies win 30-40% of the time |
| Profit factor | money won divided by money lost | above 1.3 over many trades |
| Payoff ratio | average win divided by average loss | high when winners are few |

### First 70% and last 30%

Every result is split in two. A strategy that made money in the first part and lost in the last part has stopped working. The ranking sorts by the last 30% for that reason. Remember that the best of 23 strategies on past data is partly luck; prefer ones that are positive in both parts, with at least 20 to 30 trades.

### Auto trade

Set the money per trade and press **Start**. From then on, each time a bar finishes the desk checks which way the strategy is positioned. When it changes, the paper position is closed and a new one opened to match. It does not jump into a trade that is already running; it waits for the next change. Paper money only.

- One strategy per symbol.
- If the test shows the strategy lost money, the screen warns you before you start.
- Entries go through the desk's safety layer (kill switch, drawdown guard, market regime).
- The switch pauses it; **Remove** deletes it. An open paper position stays open until you close it or the strategy does.

### Screener, Yield curves and Scripts

The buttons at the top of TV Strategies switch between four views.

- **Screener:** find symbols by what they are doing. Pick Stocks, ETFs, Crypto, Forex or Bonds, add filters (market cap, change, volume, P/E, RSI and others) or a preset such as unusual volume, and sort by any column. Click a symbol to open it in the strategy tester; press **+** to add a stock to your watchlist.
- **Yield curves:** the interest rate a government pays for each loan length. A normal curve slopes up. When short rates are above long rates (an *inverted* curve, flagged in red), markets are expecting a slowdown. The dotted lines show where the curve was a week, a month or a year ago.
- **Scripts:** indicators and strategies published by the TradingView community. You can read and copy the code; the desk cannot run it.

- **Pine runner:** runs a Pine script here, on this desk's price data. Paste a script, pick an example, or press **Use on chart** on a script in the Scripts view, then press **Run**. Indicators are drawn on the chart or in a pane below it; strategies also show their trades and results. The symbol and bar size at the top apply. Some scripts will not run: the engine does not support every feature. Labels, lines, boxes, tables and candle colours that a script draws are shown on the chart; zoom in if labels overlap. To change a script's settings, edit the numbers in its `input` lines. Scripts run in a sealed sandbox and cannot touch your account. A Pine strategy cannot be auto-traded; only the 23 in the Strategy tester can.

- **Convert:** under a Pine *strategy's* result, press **Convert**. Claude rewrites it as a desk strategy (a minute or two, one Claude run). The desk then replays the conversion and compares its trades with the original's. If at least 90% match, it is marked **verified**, joins the Strategy tester's list, and can be auto-traded on paper. If not, it stays test-only. Indicators cannot be converted: they have no buy and sell rules. Some strategies cannot either, and the desk will say why.

This data comes from TradingView's public pages through unofficial channels. It can be delayed or stop working without notice, so use it to find ideas, then confirm on the Chart and with a scan.

### Triple RSI

One extra strategy sits in the list beside the 23 classics: **Triple RSI**, a published end-of-day system that buys a sharp pullback inside an up-trend and sells when the bounce comes. It wins most of its trades (about three in four on the daily charts tested, not the 90% often advertised) but trades rarely and spends most of the time in cash, so it earns much less than simply holding. Use it on **1D** bars; it was not designed for intraday.

### Recommendations

- Test on the daily chart first: more history, fewer false signals, lower costs.
- Use **Long only** on stocks unless you have a reason to short.
- Do not tune the settings until the result looks good. A setting that only works at one exact value will not work tomorrow.
- Run an auto-trader for a few weeks on paper and compare it with the test before trusting it.

---

## 16b. ML Signals

Two computer models learn from price history: a **neural network** and **boosted decision trees**. They are trained on the older part of the history and judged on the newest part, which they never saw. That second step is what makes the numbers on this screen trustworthy: it is how the model would have done if you had switched it on back then.

### The two jobs

- **Swing model:** for each symbol, will the price rise 2 ATR before it falls 2 ATR within 20 sessions (the same distances as the desk's swing stop)? It reads 42 things about the chart, including what a swing trader looks at: the 200-day trend, the 52-week range, momentum over three and six months, the volatility regime, trend strength and the state of the market. Its neural network has three hidden layers. It also works as a station in the swing decision chain (**Swing check** on this screen): every swing pick of a scan is read, a proven and confident read against the pick stops it, and each read is settled after 20 sessions so you can see whether the picks the model opposed really did worse. If the card says "retrain needed", press Train swing model.
- **Older wording (direction model):** the same model. Will the price rise by a meaningful amount before it falls by the same amount? It answers **BUY**, **SELL** or **HOLD**. It says BUY or SELL only when it is at least 70% sure (you can change that number); otherwise HOLD.
- **Candle-signal filter:** grades each candle signal the desk finds as **A**, **B**, **C** or **skip**, from how similar signals did before.

### If training fails

The reason appears next to the **Train** buttons and stays in the training log. The usual cause is the price source limiting requests: wait a few minutes and press Train again. The model in use is not touched by a failed training. If a few symbols had no data, training still runs and the log names the ones left out.

### Display only, or proven

Each model carries a badge:

- **Display only:** on data it never saw, it did not beat chance clearly enough. You can look at its reads, but the desk does not act on them. Most direction models end up here, and that is the honest result: next week's direction is close to a coin toss from price data alone.
- **Proven edge / useful:** it beat chance by a margin too large to be luck. Only then can it influence trades.

When this manual was written, on real data, the direction model was display-only, and the filter for 5-minute stock signals was useful: the signals it graded *skip* lost more than twice as much as the rest.

### Reading the direction table

- **Confidence** is the model's probability for its strongest side.
- The bar shows down (red), neither (grey) and up (green).
- **Calls ≥ 70%** in the model card is how many confident calls it made in the test period, **Right** how often they were correct, and **Avg** the average result per trade after costs.

### Reading the filter table

Results are in **R**: 1R is the amount risked on a trade. "−0.88R" means the average signal in that group lost 88% of its risk. Compare *Grade skip* with *Kept*: the bigger the gap, the more the filter is worth.

### Using it

- Admin: press **Train** for stocks and for crypto once. After that the models retrain every Sunday.
- Tick **Autopilot skips candle signals graded "skip"** to let the filter veto the worst signals. It only acts while the filter is marked useful.
- Leave the confidence at 70% unless the confidence table (under "Confusion matrix, confidence levels…") shows a lower level was reliable over many calls.

### Recommendations

- Treat a display-only model as a curiosity, not advice.
- The filter removes bad trades; it does not create good ones. In testing, candle signals alone lost money even after filtering. Use them together with a plan from a scan or Deep Analysis.
- Check the card after each Sunday retrain. The line "Earlier model, on the days after it was trained" is the model's real record.

---

## 17a. Options Flow

Options traders often move before the stock does, and the dealers who take the other side of their trades have to hedge. **Options Flow** shows both: where the option money went today, and where dealer hedging is likely to slow the stock down or speed it up. Data comes from Cboe and is about 15 minutes delayed.

### Reading the top row

- **Flow score:** from -100 to +100. Positive means more money went into bullish trades (calls bought, puts sold) than bearish ones. Near zero means no clear lean.
- **Premium today:** total dollars paid for options in the selected expiries.
- **Put/Call volume:** above 1 means more puts than calls traded.
- **IV30:** how big a move the options market is pricing for the next month.

Use **Today / Week / 45 days / All** to choose which expiries count. *Today* shows same-day options, which drive intraday moves; *45 days* is the default.

### The three lists

- **Premium leaders:** the contracts with the most money traded. *Vol / OI* above 1 (shown in amber) means more traded today than existed yesterday: new positions, not old ones being moved.
- **New since last refresh:** what traded since the screen last updated.
- **Unusual:** heavy volume against little or no open interest.

**Side** is an estimate: *bought* means the last trade was near the ask (someone paid up), *sold* near the bid. *Mid* trades are not counted as bullish or bearish.

### The gamma map

Each bar is one strike. Green strikes act as brakes, red strikes as accelerators.

| Term | Meaning | How to use it |
|---|---|---|
| Positive gamma | dealers buy dips and sell rallies | expect a quiet, range-bound day; fade the edges |
| Negative gamma | dealers sell drops and buy rallies | expect big, fast moves; do not fade, use wider stops |
| Magnet | largest positive strike | price tends to stall or pin here, especially near expiry |
| Pit | largest negative strike | moves speed up through here |
| Flip | where gamma changes sign | above it the day is calmer, below it wilder |
| Call wall / Put wall | most call / put gamma | the usual ceiling and floor |

### Recommendations

- Check SPY first each morning: its gamma regime sets the tone for everything else.
- Use the magnet and the walls as targets and as places **not** to chase a breakout.
- One large trade is not a signal. Look for the same direction across several strikes and expiries, with volume above open interest.
- This screen has no individual trades, so it cannot show sweeps or blocks, and the side is an estimate. Treat it as context for a plan, never as the plan.

---

## 17b. Research (thesis tracker and price watches)

The other screens answer "what do I trade today". **Research** answers "why do I own this, and what would prove me wrong". It is for positions you hold for weeks or months. The method is adapted from the open-source LangAlpha project.

### Start a thesis

Type a symbol, choose long or short and a horizon, and write in one sentence why you would own it (optional, but it gives the analyst something to test). Press **Start thesis**. After a few minutes you get:

- **Pillars:** three to five claims the position rests on. Each must be something evidence could disprove ("data-center revenue grows above 30% a year"), with the level that confirms it, the level that warns, and the level that breaks it. *Core* pillars are the ones the position cannot survive without.
- **Scenarios:** bull, base and bear prices for your horizon, and the price at which the thesis is simply wrong.
- **Security call:** *callable* (there is enough to act on), *conditional* (waiting for one named input), *re-underwrite* (the thesis changed: start over rather than trim), or *inputs missing*.
- **Price watches** at the levels that would change the decision.

### Status words

| Status | Meaning |
|---|---|
| strengthening | evidence is beating the plan |
| intact | evidence matches the plan |
| watch | a warning level was touched; the next proof point decides |
| impaired | a break level was crossed, the thesis still stands on other pillars |
| broken | the reason to own it is gone |
| changed | the business is no longer what you underwrote |
| untested | no evidence yet |

The overall status follows the core pillars by a fixed rule the desk enforces itself: one core pillar impaired means at least *watch*, two mean *impaired*, and a broken core pillar breaks the thesis. This stops the most common mistake: a thesis that stays "fine" for a year while every reason for it quietly fails.

### Keep it honest

- **Add a development** whenever something happens: an earnings print, a guidance cut, a deal, a sharp move. The analyst verifies it, works out what actually caused it, and re-checks each pillar.
- **The evidence ledger** only grows. Old rows are never edited, so you can see whether your reason for holding has changed.
- **Drift check:** each update names the usual self-deceptions if it finds them: the reason changed, the levels moved, only good news was logged, the horizon stretched, or the price is being read as proof.

### Price watches

Add a watch for any symbol: rises to a price, falls to a price, or moves up or down in a day by a percent. The desk checks every minute. A fired watch shows in the list and as a notification. With **wake the thesis** ticked, the analyst re-checks the thesis on the spot; that costs a Claude run, so use it on the levels that matter (the break price, the bear and bull values).

### Recommendations

- Write the thesis **before** you buy, not after. The break price is your exit, decided while you are calm.
- Two or three core pillars are enough. Ten pillars means you have not decided what matters.
- When a thesis turns *impaired* or *broken*, act on the security call. Do not add a new reason to keep holding: that is the first drift pattern.
- Research is slower and costs more per run than a scan. Keep it for positions you mean to hold.

---

## 17c. Live prices: the stream

The small indicator at the top right says how fresh the prices are.

- **Live stream** with a ring pulsing around the dot: trades are pushed to your screen as they happen. The watchlist, the price in the header, prices in tables and the last candle of the chart move by themselves and flash green or red.
- **Real-time** or **Yahoo feed**, no pulse: prices are re-read every 10 seconds.
- **Stocks closed**: the US market is shut, so stock prices do not move.
- **No update for…** in amber: nothing has arrived for 45 seconds; check your connection.

Hover (or long-press) the indicator to see what is streaming and why not, if it is not.

The stream needs Alpaca keys (Settings). On Alpaca's free plan it covers trades on the **IEX exchange** only, so a busy stock ticks many times a second and a quiet one may not tick for a while, and at most **30 symbols** at once (your watchlist and whatever is on screen come first). Anything outside that still refreshes every 10 seconds. Alpaca allows one stream per account: if you also stream with the same keys from another program, the desk goes back to 10-second refreshes and says so in the tooltip.

The stream only reads prices. It cannot place orders.

## 18. The safety layer

These run in plain code before every automatic order.

| Guard | What it does |
|---|---|
| Kill switch | Cancels orders, closes all positions, blocks automatic entries until re-armed |
| Max drawdown guard | Equity 15% (setting) under its peak trips the kill switch by itself |
| Daily loss limit | Stops automatic entries for the day |
| Stale data check | No entry when the newest price bar is over 20 minutes old |
| Market regime | Calm trend: full size. Sideways or jumpy: half size. Crash: no entries |
| Strategy rules | Plans your approved rules exclude are skipped |
| Pattern reliability | Signals proven bad on a chart are skipped |
| Entry limits | One trade per symbol, 4 entries per symbol per day, 30-minute pause after an exit |

Every block is written to a risk log (hover the footer of the Quant Terminal, or see the autopilot's note on the Paper page).

---

## 19. Settings and costs

**Preferences** (gear): appearance, text size, notifications.

**Paper settings:** everything in section 9, plus the drawdown guard and regime sizing.

**Admin Settings:** trading rules, data source, users, and cost controls: a daily spending cap, the model and effort per task, the score threshold and the number of automatic Deep Analyses per scan, the playbook switch, the Kronos gate.

**What costs money.** Every scan, chat, Deep Analysis, Kronos forecast and strategy review is a Claude session. Charts, signals, the paper engine, the autopilot, Auto Trader verdicts, backtests and the Performance statistics cost nothing.

**Keeping cost down.** Set a daily cap. Run fewer routines. Keep "later briefs reuse the morning research" on. Raise the Deep Analysis threshold or lower its per-scan limit.

---

## 20. The full guideline: how to use everything together

### Stage 1 — First week: learn and observe (no automation)

1. Add 6–10 liquid symbols you understand to the watchlist.
2. Turn Autopilot on with three routines: full scan, pre-open plan, opening range update.
3. Each morning read the Market Board. For every pick read the edge and the bear case.
4. Place two or three paper trades by hand from picks you understand. Use the plan's stop and target unchanged.
5. In the evening open Performance and look at how the day's plans ended.
6. Write one line per trade in the Journal.

Goal: understand a plan, R, and the difference between a good idea and a good trade.

### Stage 2 — Weeks 2 to 4: simple automation

1. Open Auto Trader. Choose **Balanced** and a small amount per trade (about 5% of the account).
2. In Paper settings: risk 1%, daily loss limit about 2% of equity, drawdown guard 15%, regime sizing on.
3. Turn the master switch on after the full scan arrives. Check once at midday and once after the close.
4. Do not interfere with open trades except to reduce risk.
5. Let Deep Analysis run automatically on high scores; read at least the bull and bear case of each.

Goal: collect 50 or more settled plans. Statistics before that are noise.

### Stage 3 — From month 2: let the desk improve itself

1. Once a week open Performance. Read the failure analyzer.
2. Press *Propose from statistics*. If you want reasoning in words, *Ask Claude to reason*.
3. Approve a version only if it *improves* out of sample on 30 or more trades and keeps over half of them. Otherwise reject and wait.
4. Check calibration. If scores below 70 lose, raise the auto-trade minimum score to match.
5. Check *Pattern reliability* on the symbols you trade most.
6. Compare paper equity with SPY on the Dashboard every month.

Goal: a small set of rules that your own record supports.

### A daily routine (about 20 minutes)

| When (New York) | Do this | Where |
|---|---|---|
| 08:20 | Read regime, summary and top picks | Market Board |
| 08:30 | Check the verdicts; confirm the master switch and style | Auto Trader |
| 09:15 | Glance at the final pre-open plan | Briefs |
| 10:00 | See what triggered | Auto Trader, Dashboard |
| 12:30 | One check; reduce risk if a trade stalls | Auto Trader |
| 16:05 | Day's result, plans won and lost | Dashboard |
| Evening | One Journal line; scan the swing setups if you hold overnight | Journal, Briefs |

### A weekly routine (about 30 minutes)

1. Performance: win rate with lower bound, average R, drawdown.
2. Failure analyzer and one proposal; approve or reject.
3. Kronos track record: keep or disable the gate.
4. Cost: Admin Settings usage; trim routines you do not read.
5. Watchlist: remove symbols you never trade, add ones the scans keep finding.

### Combining the tools: what "strong" looks like

The best automatic trades have several independent supports. Count them:

- a scan plan scoring 75 or more with reward at least twice the risk;
- a Deep Analysis rating that agrees;
- a Winners source (ideally an insider cluster) on the same name;
- a strong candle signal near the entry;
- a calm-trend market regime;
- a setup type and hour your own record shows as profitable.

Four or more: full normal size. Two or three: half size. One: watch only.

### Profiles

**Complete beginner.** Auto Trader on Conservative, small amount, three routines. Read the "What the desk recommends" box for every trade. Touch nothing else for a month.

**Busy part-timer.** Swing setups and Winners only, Balanced style, exit mode Hold. Check once a day after the close.

**Active day trader.** Full routine set, Monitor on a second screen with signals, Active style on a short list, Quant Terminal for risk. Weekly strategy review is mandatory at this pace.

**Crypto.** Crypto scan daily, Conservative or Balanced, small amounts, wider stops. Watch the BTC regime chip.

### Ten rules that protect you

1. Paper first. Months, not days.
2. Risk 1% or less per trade.
3. Never move a stop further away.
4. A daily loss limit, always on.
5. Trust groups of 30 or more trades, not a good week.
6. One change at a time, then measure.
7. If you cannot say the edge and the bear case, skip the trade.
8. In a crash regime, stand aside.
9. Beating buy-and-hold over months is the test. A high win rate alone is not.
10. When in doubt, press the kill switch and think.

### What the desk cannot do

It cannot know news before it happens, guarantee a fill at your price in a fast market, or turn a strategy with no edge into a profitable one. Paper results are usually better than real ones because real orders move prices and real money moves emotions. If you ever trade real money, start at the smallest size and expect worse results than on paper.

---

## 21. Glossary

- **ATR:** average true range, a measure of how much a symbol moves per bar.
- **Brier score:** accuracy of a probability forecast; 0 is perfect, 0.25 is a coin flip.
- **Calibration:** whether a higher score really means a better trade.
- **CVD:** cumulative volume delta, buying minus selling volume added up.
- **Drawdown:** the fall from the highest equity to a later low.
- **EMA:** exponential moving average.
- **In-sample / out-of-sample:** the data a rule was chosen on, and newer data it never saw.
- **Kelly fraction:** the bet size that maximises growth in theory; the desk uses a quarter of it, capped at 2%.
- **MFE / MAE:** the furthest a trade went in your favour and against you.
- **Profit factor:** total winnings divided by total losses.
- **R:** one unit of risk, entry to stop.
- **Regime:** the market's state: calm trend, sideways, jumpy or crash.
- **Sharpe (per trade):** average result divided by its variability.
- **VWAP:** volume-weighted average price of the session.
- **Walk-forward:** testing only on data that came after the decision.

---

## 22. Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| A scan shows an error and $0 | Agent not configured or budget too low | Admin Settings; rerun the setup script |
| Nothing is bought with Auto on | Kill switch on, crash regime, stale data, price past the levels, or the daily cap of entries | Read the row's status line and the risk log |
| Sizes are half what I set | Sideways or jumpy regime | Normal; or turn regime sizing off in Paper settings |
| Kronos run shows error | Sandbox cannot reach the model host | Rerun the setup script; read the agent notes under the row |
| Master switch turned nothing on | No verdict meets the style | Run a scan, or choose a more active style |
| Empty chart | Market closed or wrong symbol | Try 5D; check the symbol |
| Winners shows "sources with problems" | A site refused the sandbox | The rest still works; report which source |
| Numbers look too good | Too few trades | Wait for 30 or more per group |
