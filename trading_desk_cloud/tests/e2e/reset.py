"""Put the test desk back to a known state: default prices (tests/make_prices.py), an empty paper account, default
desk limits. Run before the browser tests so the screens are judged on the same data every time.
    python3 tests/e2e/reset.py [--auto]      --auto leaves auto-trade switched on (the default here is off)"""
import subprocess, sys
from lib import *

if __name__ == "__main__":
    if not server_up():
        sys.exit(f"no test server at {BASE}: run `bash tests/start.sh` first")
    subprocess.run([sys.executable, os.path.join(ROOT, "tests", "make_prices.py"), PRICES + ".new"], check=True)
    os.replace(PRICES + ".new", PRICES)
    clean({"auto_trade": "--auto" in sys.argv}, cash=10000)
    for t in ("paper_auto", "tv_auto"):
        try:
            sql(f"DELETE FROM {t}")
        except Exception:
            pass
    print("desk reset:", get("/paper")["account"]["equity"], "paper dollars,", len(json.load(open(PRICES))), "symbols in the price feed")
