#!/bin/bash
# End-to-end and browser tests in one go: start the local test server, run tests/e2e and tests/browser, stop the server.
#   bash tests/run-e2e.sh              everything
#   bash tests/run-e2e.sh --no-browser only tests/e2e (no Playwright needed)
#   bash tests/run-e2e.sh --keep       leave the server running afterwards (stop it with: bash tests/stop.sh)
# The exit code is 0 only when every part passed.
A="$(cd "$(dirname "$0")/.." && pwd)"; export TD_TEST_DIR="${TD_TEST_DIR:-${TMPDIR:-/tmp}/trading-desk-test}"
BROWSER=1; KEEP=0
for a in "$@"; do case "$a" in --no-browser) BROWSER=0;; --keep) KEEP=1;; esac; done
cd "$A" || exit 2
bash tests/start.sh || exit 2
[ $KEEP = 1 ] || trap 'bash "$A/tests/stop.sh"' EXIT
fail=0; summary=""
run() { local name="$1"; shift; echo; echo "=== $name"; if "$@"; then summary="$summary\n  passed  $name"; else summary="$summary\n  FAILED  $name"; fail=1; fi; }
run "e2e: order engine, risk gate, exits, API (tests/e2e)" python3 -m unittest discover -s tests/e2e -p "test_*.py" -v
if [ $BROWSER = 1 ]; then
  mkdir -p "$TD_TEST_DIR/shots"
  python3 tests/e2e/reset.py && run "browser: Invest, desk limits, Quant pairs (tests/browser/screens.cjs)" node tests/browser/screens.cjs "$TD_TEST_DIR/shots"
  python3 tests/e2e/reset.py && run "browser: swing mode menu and switch (tests/browser/swing.cjs)" node tests/browser/swing.cjs "$TD_TEST_DIR/shots"
  python3 tests/e2e/reset.py && run "browser: every screen at three sizes (tests/browser/smoke.cjs)" node tests/browser/smoke.cjs "$TD_TEST_DIR/shots"
  # Last: it leaves a failed training behind, which the ML Signals screen rightly keeps showing.
  python3 tests/e2e/reset.py && run "browser: Replay and training failures (tests/browser/feed_errors.cjs)" node tests/browser/feed_errors.cjs "$TD_TEST_DIR/shots"
fi
echo; echo -e "=== summary$summary"
exit $fail
