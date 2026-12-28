"""Tests the rules shown on Davidd Tech's "10 AI trades" cards (X, 27 December 2026) without leverage or short selling.

    pip install numpy numba pyarrow
    python research/crypto_votes_test.py download old      # 2017 to March 2024, every Atlas coin found
    python research/crypto_votes_test.py download new      # to December 2026, nine large coins
    python research/crypto_votes_test.py test

The cards name their indicators but not the formulas, so this is our own version of what they describe: several trend
signals vote on a closed bar, the buy is the next open, stop and target are fixed at entry and nothing else closes the
trade. Fixed before any result was seen: the 72 settings, the periods and the way the best one is picked (lower end of
the daily interval in 2021-2022). The stop comes first when one bar holds both the stop and the target.
Data: github.com/mdeacey/binance-crypto-coins-prices (MIT) and github.com/Speirsy11/crypto-dataset (CC0).
"""
import argparse
import io
import itertools
import json
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from numba import njit

FOLDER = Path("data/crypto-1h")  # data/ is ignored by Git.
OLD = "https://raw.githubusercontent.com/mdeacey/binance-crypto-coins-prices/main/csv/{}USDT_M5.csv"
NEW = ("https://media.githubusercontent.com/media/Speirsy11/crypto-dataset/main/data/interval_id=5m/symbol_id={0}USDT/"
       "year={1}/month={2:02d}/{0}USDT-5m-{1}-{2:02d}.parquet")
LISTED = json.loads((Path(__file__).parents[1] / "packages/core/crypto/atlas-coins.json").read_text())["coins"]
# LIT is another coin in the old data; dollar and gold coins do not trend. ZEC is not in Atlas.
SKIPPED = {"LIT", "USDC", "TUSD", "USDP", "FDUSD", "DAI", "PAXG", "XAUT"}
LARGE = ["BTC", "ETH", "SOL", "BNB", "XRP", "TRX", "DOGE", "ADA", "BCH"]
HOUR, DAY = 3600, 86400
LIQUIDITY = 5e6
# Bar hours, fast and slow average, Bitcoin must also be rising, stop in ATRs, target as a multiple of the stop.
SETTINGS = list(itertools.product((1, 2, 4), ((20, 50), (50, 200)), (False, True), (2, 3), (1.5, 2, 3)))
PERIODS = {"2021-2022": ("old", "2021-01-01", "2023-01-01"), "2023 - Mart 2024": ("old", "2023-01-01", "2024-03-14"),
           "Mart 2024 - Aralık 2026": ("new", "2024-03-14", "2026-12-22"), "Son 1 yıl": ("new", "2025-12-22", "2026-12-22")}


def seconds(day):
    return int(np.datetime64(day, "s").astype("int64"))


def hourly(t, o, h, l, c, v):
    """Hours with all twelve 5-minute bars; o5 and o15 are the opens 5 and 15 minutes into the hour."""
    hour, first, count = np.unique(t // HOUR, return_index=True, return_counts=True)
    first, hour = first[count == 12], hour[count == 12]
    rows = first[:, None] + np.arange(12)
    return dict(t=hour * HOUR, o=o[first], o5=o[first + 1], o15=o[first + 3], h=h[rows].max(1), l=l[rows].min(1),
                c=c[first + 11], v=(v * c)[rows].sum(1))


def fetch(url):
    try:
        with urllib.request.urlopen(url, timeout=180) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def save(kind, coin, table, column):
    t = np.array(table[column].cast("timestamp[s]")).astype("datetime64[s]").astype("int64")
    values = [np.array(table[name]).astype(float) for name in ("open", "high", "low", "close", "volume")]
    order = np.unique(t, return_index=True)[1]
    bars = hourly(t[order], *(x[order] for x in values))
    (FOLDER / kind).mkdir(parents=True, exist_ok=True)
    np.savez_compressed(FOLDER / kind / f"{coin}.npz", **bars)
    print(kind, coin, len(bars["t"]), flush=True)


def download_old(coin):
    from pyarrow import csv
    raw = fetch(OLD.format(coin))
    if raw:
        save("old", coin, csv.read_csv(io.BytesIO(raw)), "datetime")


def download_new(coin):
    import pyarrow as pa
    from pyarrow import parquet
    months = [(y, m) for y in range(2023, 2027) for m in range(1, 13)]
    parts = [parquet.read_table(io.BytesIO(raw), columns=["timestamp", "open", "high", "low", "close", "volume"])
             for raw in (fetch(NEW.format(coin, y, m)) for y, m in months) if raw]
    save("new", coin, pa.concat_tables(parts), "timestamp")


@njit(cache=True)
def ema(x, n):
    out, a = x.copy(), 2 / (n + 1)
    for i in range(1, len(x)):
        out[i] = a * x[i] + (1 - a) * out[i - 1]
    return out


def bars_of(hours, size):
    """Groups complete hours into bars of `size` hours aligned to UTC."""
    if size == 1:
        return hours
    slot, first, count = np.unique(hours["t"] // (HOUR * size), return_index=True, return_counts=True)
    first, slot = first[count == size], slot[count == size]
    rows = first[:, None] + np.arange(size)
    return dict(t=slot * HOUR * size, o=hours["o"][first], o5=hours["o5"][first], o15=hours["o15"][first],
                h=hours["h"][rows].max(1), l=hours["l"][rows].min(1), c=hours["c"][first + size - 1], v=hours["v"][rows].sum(1))


@njit(cache=True)
def trades(t, entry_open, o, h, l, c, signals, distance, reward, step, breakeven):
    """Entry bar, exit bar and gross return. A stop or a target ends the trade, nothing else does."""
    entries = []
    exits = []
    gross = []
    free, n = 0, len(c)
    for s in signals:
        e = s + 1
        if e < free or e >= n - 1 or t[e] - t[s] != step:
            continue
        price = entry_open[e]
        risk = distance[s]
        floor, goal, j = price - risk, price + reward * risk, e
        while True:
            if j == n - 1:
                sold = c[j]
                break
            if l[j] <= floor:
                sold = min(o[j], floor) if j > e else floor
                break
            if h[j] >= goal:
                sold = max(o[j], goal) if j > e else goal
                break
            if breakeven and h[j] >= price + risk:
                floor = max(floor, price)
            j += 1
        entries.append(e)
        exits.append(j)
        gross.append(sold / price - 1)
        free = j + 1
    return np.array(entries, np.int64), np.array(exits, np.int64), np.array(gross, np.float64)


def votes(bars, fast, slow):
    """The four signals: price over the fast average, fast over slow, MACD over its line, volume over its mean."""
    c, macd = bars["c"], ema(bars["c"], 12) - ema(bars["c"], 26)
    quick, long = ema(c, fast), ema(c, slow)
    return (c > quick) & (quick > long) & (macd > ema(macd, 9)) & (bars["v"] > ema(bars["v"], 20))


def coin_run(kind, coin, start, end, setting, entry="o", breakeven=False):
    size, (fast, slow), market, atr, reward = setting
    bars, btc = grouped(kind, coin, size), grouped(kind, "BTC", size)
    t, c = bars["t"], bars["c"]
    if len(t) < 400:
        return None
    agree = votes(bars, fast, slow)
    if market:
        up = btc["c"] > ema(btc["c"], slow)
        at = np.minimum(np.searchsorted(btc["t"], t), len(btc["t"]) - 1)
        agree &= up[at] & (btc["t"][at] == t)
    turned = agree & ~np.roll(agree, 1)
    dollars = np.convolve(bars["v"], np.ones(24 // size))[:len(t)]
    ready = (dollars >= LIQUIDITY) & (np.arange(len(t)) > max(300, slow)) & (t >= start) & (t < end)
    before = np.concatenate([c[:1], c[:-1]])
    span = np.maximum(bars["h"], before) - np.minimum(bars["l"], before)
    keep = t < end
    cut = {key: value[keep] for key, value in bars.items()}
    e, x, gross = trades(cut["t"], cut[entry], cut["o"], cut["h"], cut["l"], cut["c"], np.flatnonzero((turned & ready)[keep]),
                         ema(span, 14)[keep] * atr, reward, HOUR * size, breakeven)
    return cut["t"][e], cut["t"][x] + HOUR * size, gross


CACHE = {}


def grouped(kind, coin, size):
    key = kind, coin, size
    if key not in CACHE:
        with np.load(FOLDER / kind / f"{coin}.npz") as data:
            hours = {name: data[name] for name in data.files}
        CACHE[key] = bars_of(hours, size)
    return CACHE[key]


def coins_of(kind):
    return sorted(p.stem for p in (FOLDER / kind).glob("*.npz") if p.stem in LISTED and p.stem not in SKIPPED)


def run(period, setting, coins=None, **options):
    kind, start, end = PERIODS[period]
    rows = []
    for coin in coins or coins_of(kind):
        found = coin_run(kind, coin, seconds(start), seconds(end), setting, **options)
        if found and len(found[0]):
            rows.append((*found, np.full(len(found[0]), coin, "U12")))
    return tuple(np.concatenate(column) for column in zip(*rows)) if rows else None


def net(gross, cost):
    return (1 + gross) * (1 - cost) ** 2 - 1


def daily(times, values):
    _, index = np.unique(times // DAY, return_inverse=True)
    return np.bincount(index, values) / np.bincount(index)


def account(rows, cost, slots=10):
    """Total return and worst fall on closed trades, with at most `slots` equal parts open."""
    opened, closed, gross, _ = rows
    values, equity, busy, curve = net(gross, cost), 1., [], []
    for i in np.argsort(opened, kind="stable"):
        for end, stake, value in sorted(b for b in busy if b[0] <= opened[i]):
            equity += stake * value
            curve.append(equity)
        busy = [b for b in busy if b[0] > opened[i]]
        if len(busy) < slots:
            busy.append((closed[i], equity / slots, values[i]))
    for _, stake, value in sorted(busy):
        equity += stake * value
        curve.append(equity)
    curve = np.array([1., *curve])
    return equity - 1, (1 - curve / np.maximum.accumulate(curve)).max()


def btc_same_time(kind, rows):
    """What Bitcoin did, before costs, over the same hours as each trade."""
    btc = grouped(kind, "BTC", 1)
    last = len(btc["t"]) - 1
    start, end = (np.minimum(np.searchsorted(btc["t"], x), last) for x in rows[:2])
    return btc["o"][end] / btc["o"][start] - 1


def factor(values):
    return values[values > 0].sum() / max(-values[values < 0].sum(), 1e-12)


def losing_streak(rows, cost):
    longest = streak = 0
    for value in net(rows[2], cost)[np.argsort(rows[1], kind="stable")]:
        streak = streak + 1 if value < 0 else 0
        longest = max(longest, streak)
    return longest


def report(name, rows, cost):
    if rows is None:
        return f"{name}: işlem yok"
    values, rng = net(rows[2], cost), np.random.default_rng(1)
    days = daily(rows[0], values)
    low, high = np.percentile([rng.choice(days, len(days)).mean() for _ in range(2000)], [2.5, 97.5])
    total, fall = account(rows, cost)
    best = np.delete(days, days.argmax()).mean() if len(days) > 1 else np.nan
    return (f"{name}: {len(values)} işlem {len(days)} gün | maliyetsiz {rows[2].mean():+.2%} net {values.mean():+.2%} kazanan {np.mean(values > 0):.0%}"
            f" PF {factor(rows[2]):.2f}->{factor(values):.2f} üst üste zarar {losing_streak(rows, cost)} | gün {days.mean():+.2%} [{low:+.2%}, {high:+.2%}]"
            f" en iyi gün hariç {best:+.2%} | hesap {total:+.0%} düşüş {fall:.0%}")


def lower_end(rows, cost):
    days = daily(rows[0], net(rows[2], cost))
    return days.mean() - 1.96 * days.std(ddof=1) / np.sqrt(len(days))


def test(cost):
    names = list(PERIODS)
    scored = {setting: run(names[0], setting) for setting in SETTINGS}
    print(f"{len(coins_of('old'))} eski, {len(coins_of('new'))} yeni coin. 2021-2022'de {len(SETTINGS)} ayar:"
          f" maliyetsiz artıda {sum(r[2].mean() > 0 for r in scored.values())},"
          f" maliyetten sonra {sum(net(r[2], cost).mean() > 0 for r in scored.values())}\n")
    best = max(scored, key=lambda s: lower_end(scored[s], cost))
    print("Seçilen:", best)
    for name in names:
        print(report(name, run(name, best), cost))
    print("\nAynı süre BTC tutulsaydı, işlem başına maliyetsiz")
    for name in names:
        rows = run(name, best)
        print(f"{name}: kural {rows[2].mean():+.2%}, BTC {btc_same_time(PERIODS[name][0], rows).mean():+.2%}")
    print("\n72 ayarın sonraki dönemlerde maliyetten sonra artıda kalanı")
    for name in names[1:]:
        means = [net(r[2], cost).mean() for r in (run(name, s) for s in SETTINGS)]
        print(f"{name}: {sum(m > 0 for m in means)}, ortanca {np.median(means):+.2%}")
    print("\nAynı ayar, yalnızca büyük coinler")
    for name in names[:2]:
        print(report(name, run(name, best, [x for x in LARGE if x in coins_of("old")]), cost))
    print("\nDeğişiklikler")
    for name in names[:3]:
        rows = run(name, best)
        print(report(f"{name}, %1 maliyet", rows, .01))
        print(report(f"{name}, 5 dk geç", run(name, best, entry="o5"), cost))
        print(report(f"{name}, 15 dk geç", run(name, best, entry="o15"), cost))
        print(report(f"{name}, stop başabaşa çekilir", run(name, best, breakeven=True), cost))
        order = np.lexsort((rows[0], rows[3]))
        values, coin = net(rows[2], cost)[order], rows[3][order]
        after = np.concatenate([[False], (values[:-1] < 0) & (coin[1:] == coin[:-1])])
        print(f"    zarardan sonraki işlem {values[after].mean():+.2%}, diğerleri {values[~after].mean():+.2%}")
    print("\nCoin başına ayrı ayar (her coinin ilk dönemdeki en iyisi, en az 20 işlem)")
    pairs = [(names[0], names[1], coins_of("old")), (names[0], names[2], LARGE)]
    for first, later, coins in pairs:
        own, picks, before, after = [], 0, [], []
        for coin in coins:
            tried = {s: run(first, s, [coin]) for s in SETTINGS}
            tried = {s: r for s, r in tried.items() if r is not None and len(r[2]) >= 20}
            if not tried:
                continue
            pick = max(tried, key=lambda s: net(tried[s][2], cost).mean())
            result = run(later, pick, [coin])
            if result is None:
                continue
            picks += 1
            own.append(result)
            before.append(factor(net(tried[pick][2], cost)))
            after.append(factor(net(result[2], cost)))
        joined = tuple(np.concatenate(column) for column in zip(*own))
        print(f"{picks} coin, PF ortancası {np.median(before):.2f} -> {np.median(after):.2f}; sonra da PF>1.1: {np.mean(np.array(after) > 1.1):.0%}")
        print(report(f"{later}, coin başına", joined, cost))
        print(report(f"{later}, tek ayar", run(later, best, coins), cost), "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["download", "test"])
    parser.add_argument("kind", nargs="?", choices=["old", "new"], default="new")
    parser.add_argument("--cost", type=float, default=.003, help="fee plus spread per side")
    args = parser.parse_args()
    if args.command == "test":
        test(args.cost)
    else:
        coins = LARGE if args.kind == "new" else [coin for coin in LISTED if coin not in SKIPPED]
        with ThreadPoolExecutor(3) as pool:
            list(pool.map(download_new if args.kind == "new" else download_old, coins))
