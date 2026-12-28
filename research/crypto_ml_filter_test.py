"""Can a trained model tell good signals from bad ones? Idea: "How to train trading bots" cards by @RetroValix, 28 December 2026.

    pip install numpy numba pyarrow "scikit-learn>=1.10"
    python research/crypto_votes_test.py download old && python research/crypto_votes_test.py download new
    python research/crypto_ml_filter_test.py

Two of our own rules make the signals: buying a coin 8% under its 24-hour mean, and the four-vote trend rule. A model sees
only what was known before the buy and may refuse it. It is trained again every quarter on trades already closed by then.
A trade is taken when its chance of a gain beats the break-even chance, (L + C) / (W + L), from the training trades.
Fixed before any result was seen: features, models, their settings, quarters and the threshold. Nothing was tuned.
"""
import argparse

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

import crypto_votes_test as base

HOUR, DAY = base.HOUR, base.DAY
TREND = (4, (50, 200), True, 3, 3)
SWITCH = base.seconds("2024-03-14")  # Old data before, new data after.
END = base.seconds("2026-12-22")
PERIODS = {"2021-2022": ("2021-01-01", "2023-01-01"), "2023 - Mart 2024": ("2023-01-01", "2024-03-14"),
           "Mart 2024 - Aralık 2026": ("2024-03-14", "2026-12-22"), "Son 1 yıl": ("2025-12-22", "2026-12-22")}
MODELS = {
    "Lojistik": lambda: make_pipeline(StandardScaler(), LogisticRegression(alpha=10, max_iter=1000)),
    "Ağaçlar": lambda: HistGradientBoostingClassifier(max_depth=3, learning_rate=.05, max_iter=150, min_samples_leaf=50,
                                                      l2_regularization=1, random_state=1)}


def back(x, n):
    out = np.full(len(x), np.nan)
    out[n:] = x[:-n]
    return out


def mean(x, n):
    total = np.cumsum(np.concatenate([[0.], x]))
    out = np.full(len(x), np.nan)
    out[n - 1:] = (total[n:] - total[:-n]) / n
    return out


def view(bars):
    """What one coin looked like at each hourly close."""
    c, v = bars["c"], bars["v"]
    step = np.log(c / np.concatenate([c[:1], c[:-1]]))
    spread = {n: np.sqrt(np.maximum(mean(step ** 2, n) - mean(step, n) ** 2, 0)) for n in (24, 168)}
    return np.column_stack([*(np.log(c / back(c, n)) for n in (1, 4, 24, 168)), spread[24], spread[168],
                            np.log(c / mean(c / c[0], 24) / c[0])]), np.column_stack(
                            [np.log(mean(v, 24) + 1), np.log((v + 1) / (mean(v, 168) + 1))])


def dip(bars, start, end):
    t, c = bars["t"], bars["c"]
    signal = (c / (mean(c / c[0], 24) * c[0]) - 1 <= -.08) & (c > bars["o"]) & (mean(bars["v"], 24) * 24 >= base.LIQUIDITY)
    signal &= (t >= start) & (t < end) & (np.arange(len(t)) > 300)
    rows, free = [], 0
    for s in np.flatnonzero(signal):
        e = s + 1
        if e < free or e + 24 >= len(t) or t[e + 24] - t[s] != 25 * HOUR:
            continue
        floor = bars["o"][e] * .9
        hit = np.flatnonzero(bars["l"][e:e + 24] <= floor)
        x = e + hit[0] if len(hit) else e + 24
        sold = (min(bars["o"][x], floor) if x > e else floor) if len(hit) else bars["o"][x]
        rows.append((t[e], t[x] + (HOUR if len(hit) else 0), sold / bars["o"][e] - 1))
        free = x + 1
    return [np.array(column) for column in zip(*rows)] if rows else None


def collect(rule):
    """Opened, closed, gross return, coin and features of every signal, oldest first."""
    parts = []
    for kind, start, end in (("old", base.seconds("2018-01-01"), SWITCH), ("new", SWITCH, END)):
        coins = base.coins_of(kind)
        grid = np.arange(base.seconds("2017-08-17"), END, HOUR)
        falling, known = np.zeros(len(grid)), np.zeros(len(grid))
        views = {}
        for coin in coins:
            bars = base.grouped(kind, coin, 1)
            views[coin] = view(bars)
            at, day = np.searchsorted(grid, bars["t"]), views[coin][0][:, 2]
            falling[at] += day < 0
            known[at] += ~np.isnan(day)
        breadth = falling / np.maximum(known, 1)
        btc = base.grouped(kind, "BTC", 1)
        for coin in coins:
            bars = base.grouped(kind, coin, 1)
            found = dip(bars, start, end) if rule == "dip" else base.coin_run(kind, coin, start, end, TREND)
            if not found or not len(found[0]):
                continue
            # The last hour that had closed when the buy was made.
            own, market = (np.searchsorted(x["t"], found[0] - HOUR) for x in (bars, btc))
            market = np.minimum(market, len(btc["t"]) - 1)
            whole = (bars["t"][own] == found[0] - HOUR) & (btc["t"][market] == found[0] - HOUR)
            seen = np.column_stack([views[coin][0][own], views[coin][1][own], views["BTC"][0][market],
                                    breadth[np.searchsorted(grid, found[0] - HOUR)]])
            keep = whole & np.isfinite(seen).all(1)
            parts.append((*(x[keep] for x in found), np.full(keep.sum(), coin, "U12"), seen[keep]))
    columns = [np.concatenate(column) for column in zip(*parts)]
    order = np.argsort(columns[0], kind="stable")
    return [column[order] for column in columns]


def day_weight(times):
    _, index, count = np.unique(times // DAY, return_inverse=True, return_counts=True)
    return 1 / count[index]


def walk(rows, build, cost):
    """Chance of a gain and whether the trade was taken, from models that knew only closed trades."""
    opened, closed, gross, _, seen = rows
    chance, taken = np.full(len(opened), np.nan), np.zeros(len(opened), bool)
    quarters = np.arange(np.datetime64("2021-01"), np.datetime64("2027-01"), np.timedelta64(3, "M")).astype("datetime64[s]").astype("int64")
    for start, end in zip(quarters, quarters[1:]):
        now = (opened >= start) & (opened < end)
        past = closed < start
        if not now.any() or past.sum() < 300:
            continue
        won = gross[past] > 0
        model = build()
        weight = day_weight(opened[past])
        model.fit(seen[past], won, **({"logisticregression__sample_weight": weight} if hasattr(model, "steps") else {"sample_weight": weight}))
        real = gross[past] > 0
        win, loss = np.average(gross[past][real], weights=weight[real]), -np.average(gross[past][~real], weights=weight[~real])
        chance[now] = model.predict_proba(seen[now])[:, 1]
        taken[now] = chance[now] > (loss + 2 * cost) / (win + loss)
    return chance, taken


def ranking(chance, won):
    """Share of winner and loser pairs put in the right order; 0.5 is a coin toss."""
    order = np.argsort(np.argsort(chance)) + 1
    wins = won.sum()
    return (order[won].sum() - wins * (wins + 1) / 2) / max(wins * (~won).sum(), 1)


def difference(opened, values, taken):
    """95% interval of taken minus refused trades, resampling whole days."""
    days, index = np.unique(opened // DAY, return_inverse=True)
    sums = np.array([[np.bincount(index, values * pick, len(days)), np.bincount(index, pick, len(days))] for pick in (taken, ~taken)])
    rng = np.random.default_rng(1)
    drawn = sums[:, :, rng.integers(0, len(days), (2000, len(days)))].sum(-1)
    with np.errstate(divide="ignore", invalid="ignore"):
        gap = drawn[0, 0] / drawn[0, 1] - drawn[1, 0] / drawn[1, 1]
    return np.nanpercentile(gap, [2.5, 97.5])


def main(cost):
    for rule, name in (("dip", "24 saatlik ortalamanın %8 altı"), ("trend", "Dört sinyalli trend")):
        rows = collect(rule)
        opened, closed, gross, coins, _ = rows
        values = base.net(gross, cost)
        print(f"\n=== {name}: {len(opened)} sinyal")
        for model, build in MODELS.items():
            chance, taken = walk(rows, build, cost)
            for period, (start, end) in PERIODS.items():
                now = (opened >= base.seconds(start)) & (opened < base.seconds(end)) & ~np.isnan(chance)
                yes, no = now & taken, now & ~taken
                line = lambda pick: base.account((opened[pick], closed[pick], gross[pick], coins[pick]), cost) if pick.any() else (0, 0)
                low, high = difference(opened[now], values[now], taken[now]) if yes.any() and no.any() else (np.nan, np.nan)
                average = lambda pick: f"{values[pick].mean():+.2%}" if pick.any() else "yok"
                (every, fall), (some, less) = line(now), line(yes)
                print(f"{model:9s}{period:24s} sıralama {ranking(chance[now], gross[now] > 0):.2f} | hepsi {now.sum()} {average(now)} hesap {every:+.0%} düşüş {fall:.0%}"
                      f" | alınan {yes.sum()} {average(yes)} hesap {some:+.0%} düşüş {less:.0%} | elenen {average(no)} | fark [{low:+.2%}, {high:+.2%}]")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cost", type=float, default=.003, help="fee plus spread per side")
    main(parser.parse_args().cost)
