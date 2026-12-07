---
name: ml-neural-trader
description: Rules for building, validating and wiring the machine-learning models (neural network and boosted trees) in the Trading Desk app. Use when changing anything under trading_desk_cloud/src/ml or how model output reaches trades.
---
# Financial ML rules for this app

The app runs on Cloudflare Workers (TypeScript, D1). There is no Python runtime, so PyTorch, XGBoost and a local
FastAPI service do not apply. The models are written out in `trading_desk_cloud/src/ml/`: a multi-layer perceptron
trained by backpropagation and gradient-boosted trees with a softmax objective. Keep it that way.

1. **No leakage.** Split by time across all symbols: older rows train, newer rows validate. Never shuffle across the
   cut. Drop training rows whose label window reaches past the cut (embargo). Features at bar i use bars 0..i only.
2. **Scaling.** Fit the scaler on the training rows only, store it inside the model JSON, and apply the same one live.
3. **Two models, same rows.** Always train the neural network and the boosted trees on identical data and report
   both, plus their average. Early stopping and probability calibration use a slice held out of the TRAINING period,
   never the validation period.
4. **Confidence gate.** BUY or SELL only when the probability is at or above the threshold (0.70 by default);
   otherwise HOLD.
5. **Earn the right to trade.** A model influences orders only if, on validation data, its confident calls beat
   chance by a margin that is also more than twice its sampling error, on at least 30 signals, with a positive
   average result after costs. Otherwise it is display-only and the screen says so. Never loosen this to make a
   model look useful; random-walk data must fail it (there is a test).
6. **One code path.** The same feature function builds training rows and the live row.
7. **Isolation.** Everything lives in `src/ml/`. Orders still go through the existing paper engine and its risk
   gate. The app never places real orders.
8. **Retrain and re-score.** Weekly retrain; before replacing a model, score it on the bars that arrived after it
   was trained and keep that record.
9. **Report honestly.** If there is no edge, say so in plain words in the UI and in any summary.

10. **Labels mirror the trade.** The swing label is the swing trade the exit engine places (`src/exits.ts`): 2 ATR either
    way within 20 sessions. The signal filter trains on `backtestSignals`, which applies the same stop floor as live
    entries. If the exit policy defaults change, change the label and retrain; never train on exits the desk does not use.
11. **Live evidence before a grade trades.** Validation is still the past. Every candle signal the filter grades is
    logged when it is graded (`ml_signal_log`, traded or not) and settled later on the bars that followed with the
    backtest's own exit rule (`walkSignalExit`: stop floor, target, fixed hold). A grade is `tradable` only with at
    least 50 settled live signals whose expectancy is above zero at the low end (mean − 1.96 × SE > 0). The label is
    realized R at that fixed hold; a stored model whose feature list differs from `SIGNAL_FEATURES` grades nothing
    until it is retrained; early stopping may not end a fit before its minimum passes / rounds.
12. **The swing model is a station of the swing decision chain.** The direction task is the swing model: it reads
    `SWING_FEATURES` (the 26 common inputs plus the 16 in `SWING_EXTRA`, 252 sessions of warm-up) through `swingRows`,
    with the deeper fit in `SWING_FIT`. The candle-signal filter keeps `FEATURES`; never widen that list for the swing
    model, or the filter's contract and its live record break. In the chain (`swingGate` in `src/deepmap.ts`, after the
    red-flag check and before the debate) `swingCheck` may only STOP a pick, and only when the active model has a proven
    validation edge, is at or above the threshold against the pick's side, and `swing_ml_check` is on. It never adds
    size and never approves. Every read is logged in `ml_swing_log` and settled with the model's own label; keep that
    record honest and visible on the screen.
