"""Random-walk prices for the local mock feed: 300 daily bars and 120 one-minute bars per symbol."""
import json, random, sys
random.seed(3); P = {}
for s, px in [("SPY", 500), ("QQQ", 400), ("AAPL", 200), ("NVDA", 136), ("TSLA", 411), ("AMD", 120), ("MSFT", 420), ("META", 600)]:
    bars = []; p = px * 0.9
    for k in range(300, 0, -1): c = p * (1 + random.gauss(0.0004, 0.012)); bars.append([k * 1440, round(p, 2), round(max(p, c) * 1.004, 2), round(min(p, c) * 0.996, 2), round(c, 2)]); p = c
    for m in range(120, 1, -1): c = p * (1 + random.gauss(0, 0.0008)); bars.append([m, round(p, 2), round(max(p, c) + 0.02, 2), round(min(p, c) - 0.02, 2), round(c, 2)]); p = c
    P[s] = bars
json.dump(P, open(sys.argv[1], "w"))
