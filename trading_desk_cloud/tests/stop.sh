#!/bin/bash
# Stop the test servers started by tests/start.sh: only the process groups recorded in $TD_TEST_DIR/pids.
S="${TD_TEST_DIR:-${TMPDIR:-/tmp}/trading-desk-test}"
[ -f "$S/pids" ] || exit 0
for pid in $(cat "$S/pids"); do
  case "$pid" in ''|*[!0-9]*) continue;; esac
  # the id is a process-group leader (see start.sh): end the whole group, but only if it is still one of ours
  if kill -0 "$pid" 2>/dev/null && grep -qaE "mock_yahoo|wrangler" "/proc/$pid/cmdline" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
  fi
done
sleep 1
for pid in $(cat "$S/pids"); do
  case "$pid" in ''|*[!0-9]*) continue;; esac
  if kill -0 "$pid" 2>/dev/null && grep -qaE "mock_yahoo|wrangler" "/proc/$pid/cmdline" 2>/dev/null; then kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null; fi
done
rm -f "$S/pids"
exit 0
