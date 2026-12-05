#!/bin/bash
# Local test server: a mock price feed and wrangler dev with sign-in bypassed, the clock moved to the next weekday 10:30 New York.
# It OVERWRITES .dev.vars: keep a copy of yours first.
A="$(cd "$(dirname "$0")/.." && pwd)"; S="${TMPDIR:-/tmp}/trading-desk-test"; mkdir -p "$S"
[ -f "$S/prices.json" ] || python3 "$A/tests/make_prices.py" "$S/prices.json"
pkill -f mock_yahoo.py; pkill -f "wrangler de[v]"; sleep 1
SHIFT=$(python3 -c "
import datetime, zoneinfo
ny=zoneinfo.ZoneInfo('America/New_York'); now=datetime.datetime.now(ny); t=now.replace(hour=10,minute=30,second=0,microsecond=0)
if t<now: t+=datetime.timedelta(days=1)
while t.weekday()>4: t+=datetime.timedelta(days=1)
print(int((t-now).total_seconds()))")
echo $SHIFT > $S/shift
rm -rf $A/.wrangler/state
cd $S && CLOCK_SHIFT=$SHIFT nohup python3 $A/tests/mock_yahoo.py 8798 $S/prices.json > yahoo.out 2>&1 &
printf '%s\n' 'DEV_NO_AUTH="1"' 'ANTHROPIC_API_KEY="sk-ant-test"' 'MARKET_DATA_BASE="http://127.0.0.1:8798"' 'DEV_ORIGIN="http://localhost:8787"' "DEV_CLOCK_SHIFT_SEC=$SHIFT" > $A/.dev.vars
cd $A && nohup npx wrangler dev --port 8787 --test-scheduled --log-level info > $S/wrangler.log 2>&1 &
for i in $(seq 1 50); do curl -s -m 3 http://127.0.0.1:8787/api/me | grep -q role && break; sleep 1; done
curl -s -m 5 http://127.0.0.1:8787/api/me | cut -c1-120; echo
