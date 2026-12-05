"""Random-walk prices for the local mock feed: 300 daily bars and 120 one-minute bars per symbol.
KO is built to be cointegrated with PEP (the Quant Terminal's default pair), so the Pairs view has a real result to show."""
import json, math, random, sys
random.seed(3); P = {}
for s, px in [("SPY", 500), ("QQQ", 400), ("AAPL", 200), ("NVDA", 136), ("TSLA", 411), ("AMD", 120), ("MSFT", 420), ("META", 600)]:
    bars = []; p = px * 0.9
    for k in range(300, 0, -1): c = p * (1 + random.gauss(0.0004, 0.012)); bars.append([k * 1440, round(p, 2), round(max(p, c) * 1.004, 2), round(min(p, c) * 0.996, 2), round(c, 2)]); p = c
    for m in range(120, 1, -1): c = p * (1 + random.gauss(0, 0.0008)); bars.append([m, round(p, 2), round(max(p, c) + 0.02, 2), round(min(p, c) - 0.02, 2), round(c, 2)]); p = c
    P[s] = bars
# log KO = 0.9 + 0.8 log PEP + a spread that reverts (half of a gap closes in about a week)
rnd = random.Random(11); lp, sp, pep, ko = math.log(150), 0.0, [], []
def bar(ago, prev, c): return [ago, round(prev, 2), round(max(prev, c) * 1.003, 2), round(min(prev, c) * 0.997, 2), round(c, 2)]
pp = pk = None
for k in list(range(400, 0, -1)) + [m / 1440 for m in range(30, 1, -1)]:
    step = 0.011 if k >= 1 else 0.0005
    lp += rnd.gauss(0, step); sp = (0.9 if k >= 1 else 1) * sp + rnd.gauss(0, 0.009 if k >= 1 else 0.0003)
    a, b = math.exp(lp), math.exp(0.9 + 0.8 * lp + sp); ago = round(k * 1440)
    pep.append(bar(ago, pp or a, a)); ko.append(bar(ago, pk or b, b)); pp, pk = a, b
P["PEP"], P["KO"] = pep, ko
json.dump(P, open(sys.argv[1], "w"))
