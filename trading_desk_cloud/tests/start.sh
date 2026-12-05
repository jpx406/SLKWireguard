#!/bin/bash
# Local test server: a mock price feed (port 8798) and wrangler dev (port 8787) with sign-in bypassed and the clock
# moved to the next trading day 10:30 New York, on an empty database.
#
#   bash tests/start.sh          start (stops an earlier run of this script first)
#   bash tests/stop.sh           stop
#
# Nothing in the repo is touched: the settings go in with --env-file (your .dev.vars is not read or written) and the
# local D1 lives in the state directory ($TD_TEST_DIR, default $TMPDIR/trading-desk-test), not in .wrangler/state.
# Only the processes this script started are ever stopped (their ids are kept in $TD_TEST_DIR/pids).
A="$(cd "$(dirname "$0")/.." && pwd)"; S="${TD_TEST_DIR:-${TMPDIR:-/tmp}/trading-desk-test}"; mkdir -p "$S"
PORT=8787; FEED=8798
bash "$A/tests/stop.sh" >/dev/null 2>&1
busy() { python3 -c "import socket,sys; s=socket.socket(); s.settimeout(1); sys.exit(0 if s.connect_ex(('127.0.0.1', int(sys.argv[1]))) == 0 else 1)" "$1"; }
for p in $PORT $FEED; do if busy $p; then echo "Port $p is in use by something this script did not start: not touching it. Free the port and run again." >&2; exit 1; fi; done
[ -f "$S/prices.json" ] || python3 "$A/tests/make_prices.py" "$S/prices.json"
# Seconds from now to the next trading day 10:30 New York (weekends and the holidays in src/briefs.ts are skipped).
SHIFT=$(python3 - "$A/src/briefs.ts" <<'PY'
import datetime, re, sys, zoneinfo
src = open(sys.argv[1]).read(); m = re.search(r"const HOLIDAYS = new Set\(\[(.*?)\]\)", src, re.S)
holidays = set(re.findall(r"\d{4}-\d{2}-\d{2}", m.group(1))) if m else set()
ny = zoneinfo.ZoneInfo("America/New_York"); now = datetime.datetime.now(ny); t = now.replace(hour=10, minute=30, second=0, microsecond=0)
if t < now: t += datetime.timedelta(days=1)
while t.weekday() > 4 or t.strftime("%Y-%m-%d") in holidays: t += datetime.timedelta(days=1)
utc = datetime.timezone.utc  # subtract in UTC: two New York times subtract as wall clocks, which is an hour off across a clock change
print(int((t.astimezone(utc) - now.astimezone(utc)).total_seconds()))
PY
)
echo "$SHIFT" > "$S/shift"
rm -rf "$S/state"; : > "$S/pids"
printf '%s\n' 'DEV_NO_AUTH="1"' 'ANTHROPIC_API_KEY="sk-ant-test"' "MARKET_DATA_BASE=\"http://127.0.0.1:$FEED\"" "DEV_ORIGIN=\"http://localhost:$PORT\"" "DEV_CLOCK_SHIFT_SEC=$SHIFT" > "$S/dev.vars"
# Each server is started as the leader of its own process group and its id is written down, so stop.sh can end exactly
# these two (with their children) and nothing else.
spawn() { python3 -c 'import subprocess, sys
p = subprocess.Popen(sys.argv[2:], stdin=subprocess.DEVNULL, stdout=open(sys.argv[1], "w"), stderr=subprocess.STDOUT, start_new_session=True)
print(p.pid)' "$@"; }
(cd "$S" && CLOCK_SHIFT=$SHIFT spawn "$S/yahoo.out" python3 "$A/tests/mock_yahoo.py" $FEED "$S/prices.json") >> "$S/pids"
(cd "$A" && NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}" no_proxy="127.0.0.1,localhost${no_proxy:+,$no_proxy}" spawn "$S/wrangler.log" "$A/node_modules/.bin/wrangler" dev --port $PORT --test-scheduled --log-level info \
  --env-file "$S/dev.vars" --persist-to "$S/state" --show-interactive-dev-session=false) >> "$S/pids"
for i in $(seq 1 90); do curl -s -m 3 "http://127.0.0.1:$PORT/api/me" | grep -q role && break; sleep 1; done
ME=$(curl -s -m 5 "http://127.0.0.1:$PORT/api/me" | cut -c1-120)
if ! echo "$ME" | grep -q role; then echo "The server did not come up. Last lines of $S/wrangler.log:" >&2; tail -20 "$S/wrangler.log" >&2; bash "$A/tests/stop.sh" >/dev/null 2>&1; exit 1; fi
echo "$ME"
echo "server http://localhost:$PORT · price feed http://127.0.0.1:$FEED · state $S · clock shift ${SHIFT}s"
