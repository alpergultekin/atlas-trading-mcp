"""Tests the Donchian channel on hourly bars, after an X post by @MrRakun35 (29 December 2026).

    pip install numpy numba
    python research/crypto_donchian_test.py download
    python research/crypto_donchian_test.py test

Rule: buy when an hourly close is above the highest high of the previous N hours, sell when a close is below the lowest
low of the previous M hours. Fills are at the next hour's open. Atlas cannot sell short, so the bot's version is long only;
the long and short version is shown only to compare with the post.
Fixed before any result was seen: the 54 settings, the periods, and picking the setting with the best return divided by
worst fall in 2020-2022. Each coin gets an equal part of the money and trades it alone.
Data: Binance's public archive (data.binance.vision), 5-minute spot candles, read from its Amazon S3 address.
"""
import argparse
import io
import itertools
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
from numba import njit

FOLDER = Path("data/crypto-donchian")  # data/ is ignored by Git.
URL = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/spot/{0}/klines/{1}USDT/5m/{1}USDT-5m-{2}.zip"
POST = ["BTC", "ETH", "SOL"]
LARGE = [*POST, "BNB", "XRP", "TRX", "DOGE", "ADA", "BCH"]
HOUR, YEAR = 3600, 365.25 * 24
# Entry channel in hours, exit channel as a part of it, and whether Bitcoin must be over its 50-day average.
SETTINGS = list(itertools.product((24, 48, 72, 120, 168, 240, 336, 480, 720), (1, .5, .25), (False, True)))
CHOOSE = ("2020-01-01", "2023-01-01")
PERIODS = {"2020-2022 (seçim)": CHOOSE, "2023-2024": ("2023-01-01", "2025-01-01"),
           "2025 - Aralık 2026": ("2025-01-01", "2026-12-29"), "Son 1 yıl": ("2025-12-29", "2026-12-29")}


def seconds(day):
    return int(np.datetime64(day, "s").astype("int64"))


def fetch(job, tries=4):
    try:
        with urllib.request.urlopen(URL.format(*job), timeout=60) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise
    except OSError:
        if tries == 1:
            raise
        return fetch(job, tries - 1)
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        text = archive.read(archive.namelist()[0]).decode()
    rows = [line.split(",")[:5] for line in text.splitlines() if line[:1].isdigit()]
    table = np.array(rows, float)
    table[:, 0] //= np.where(table[:, 0] > 1e14, 1e6, 1e3)  # microseconds since 2025, milliseconds before
    return table


def download(coin):
    months = [("monthly", coin, f"{y}-{m:02d}") for y in range(2019, 2027) for m in range(1, 13) if (y, m) < (2026, 12)]
    days = [("daily", coin, f"2026-12-{d:02d}") for d in range(1, 29)]
    with ThreadPoolExecutor(8) as pool:
        table = np.concatenate([x for x in pool.map(fetch, months + days) if x is not None])
    table = table[np.unique(table[:, 0], return_index=True)[1]]
    t, o, h, l, c = table.T
    hour, first, count = np.unique(t // HOUR, return_index=True, return_counts=True)
    first, hour = first[count == 12], hour[count == 12]
    rows = first[:, None] + np.arange(12)
    FOLDER.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(FOLDER / f"{coin}.npz", t=hour.astype("int64") * HOUR, o=o[first], o5=o[first + 1], o15=o[first + 3],
                        h=h[rows].max(1), l=l[rows].min(1), c=c[first + 11])
    print(coin, len(hour), np.datetime64(int(hour[0]) * HOUR, "s"), np.datetime64(int(hour[-1]) * HOUR, "s"),
          "eksik saat", int(hour[-1] - hour[0] + 1 - len(hour)), flush=True)


CACHE = {}


def load(coin):
    if coin not in CACHE:
        with np.load(FOLDER / f"{coin}.npz") as data:
            CACHE[coin] = {name: data[name] for name in data.files}
    return CACHE[coin]


@lru_cache(None)
def before(coin, name, n):
    """Highest high or lowest low of the n bars before each bar."""
    x, kind = load(coin)[name], "max" if name == "h" else "min"
    out = np.full(len(x), np.nan)
    if len(x) > n:
        window = np.lib.stride_tricks.sliding_window_view(x, n)[:-1]
        out[n:] = window.max(1) if kind == "max" else window.min(1)
    return out


@lru_cache(None)
def market_up(coin, days=50):
    """Bitcoin's last completed daily close is over its 50-day average (EMA), as in the bot's daily modes."""
    t, btc = load(coin)["t"], load("BTC")
    day, last = np.unique(btc["t"][::-1] // 86400, return_index=True)
    close = btc["c"][::-1][last]
    average = close.copy()
    for i in range(1, len(close)):
        average[i] += (average[i - 1] - close[i]) * (1 - 2 / (days + 1))
    at = np.searchsorted(day, (t + HOUR) // 86400) - 1  # the day that has ended when this hour closes
    return (at >= days) & (close > average)[np.maximum(at, 0)]


@njit(cache=True)
def simulate(c, fill, up, down, exit_low, exit_high, allowed, first, last, cost, short):
    """Equity at each close from bar `first` to `last`, and the net return, entry and exit bar of every trade."""
    equity, side, price, base, start = 1., 0, 0., 1., 1.
    curve = np.ones(last - first)
    results, entries, exits = [], [], []
    for i in range(first, last):
        s = i - 1  # the signal comes from the bar that has just closed
        if side == 1 and (c[s] < exit_low[s] or not allowed[s]) or side == -1 and c[s] > exit_high[s]:
            equity = base * (1 + side * (fill[i] / price - 1)) * (1 - cost)
            results.append(equity / start - 1)
            exits.append(i)
            side = 0
        if side == 0:
            want = 1 if c[s] > up[s] and allowed[s] else -1 if short and c[s] < down[s] else 0
            if want:
                start = equity
                side, price, base = want, fill[i], equity * (1 - cost)
                entries.append(i)
        curve[i - first] = equity if side == 0 else base * (1 + side * (c[i] / price - 1))
    if side:
        curve[-1] *= 1 - cost
        results.append(curve[-1] / start - 1)
        exits.append(last - 1)
    return curve, np.array(results, np.float64), np.array(entries, np.int64), np.array(exits, np.int64)


def coin_run(coin, period, setting, cost, fill="o", short=False):
    entry, part, market = setting
    x, leave = load(coin), max(2, int(entry * part))
    first, last = np.searchsorted(x["t"], [seconds(day) for day in period])
    first = max(first, entry + 1)
    if last - first < 24 * 30:
        return None
    allowed = market_up(coin) if market else np.ones(len(x["t"]), bool)
    curve, results, e, _ = simulate(x["c"], x[fill], before(coin, "h", entry), before(coin, "l", entry),
                                    before(coin, "l", leave), before(coin, "h", leave), allowed, first, last, cost, short)
    return x["t"][first:last], curve, results, x["t"][e]


def daily_mode(coin, period, cost, entry=55, leave=20):
    """The bot's own Kripto Kırılım rule on the same prices: daily closes, 55 in, 20 out, Bitcoin over its EMA50."""
    x = load(coin)
    first, last = np.searchsorted(x["t"], [seconds(day) for day in period])
    n = len(x["t"])
    _, back = np.unique(x["t"][::-1] // 86400, return_index=True)
    ends = n - 1 - back  # the last hour of each day
    up, low, never = np.full(n, np.inf), np.full(n, -np.inf), np.full(n, np.inf)
    window = np.lib.stride_tricks.sliding_window_view
    up[ends[entry:]] = window(x["c"][ends], entry)[:-1].max(1)
    low[ends[leave:]] = window(x["c"][ends], leave)[:-1].min(1)
    first = max(first, ends[entry] + 1)
    if last - first < 720:
        return None
    curve, results, e, _ = simulate(x["c"], x["o"], up, low, low, never, market_up(coin), first, last, cost, False)
    return x["t"][first:last], curve, results, x["t"][e]


def compare(name, one, other):
    """Monthly return of `one` minus `other`, with a 95% interval."""
    size = 730
    gap = [np.diff(np.log(np.append(1, curve[size - 1::size]))) for curve in (one, other)]
    gap, rng = gap[0] - gap[1], np.random.default_rng(1)
    low, high = np.percentile([rng.choice(gap, len(gap)).mean() for _ in range(5000)], [2.5, 97.5])
    print(f"  {name}: Donchian eksi Kırılım, ayda {gap.mean():+.2%} [{low:+.2%}, {high:+.2%}], {len(gap)} ay")


def join(period, runs):
    """Equal parts on one hourly clock; a coin without data yet is held as cash."""
    clock = np.arange(seconds(period[0]), seconds(period[1]), HOUR)
    total = np.zeros(len(clock))
    for run in runs:
        if run is None:
            total += 1
            continue
        at = np.searchsorted(run[0], clock, side="right") - 1
        total += np.where(at < 0, 1., run[1][np.maximum(at, 0)])
    return total / len(runs)


def measure(curve):
    fall = (1 - curve / np.maximum.accumulate(np.append(1, curve))[1:]).max()
    return curve[-1] - 1, curve[-1] ** (YEAR / len(curve)) - 1, fall


def book(period, setting, cost, coins=POST, **options):
    runs = [coin_run(coin, period, setting, cost, **options) for coin in coins]
    done = [run for run in runs if run]
    return (join(period, runs), np.concatenate([r[2] for r in done]), np.concatenate([r[3] for r in done]))


def hold(period, coins, cost):
    runs = []
    for coin in coins:
        x = load(coin)
        first, last = np.searchsorted(x["t"], [seconds(day) for day in period])
        runs.append((x["t"][first:last], x["c"][first:last] / x["o"][first] * (1 - cost) ** 2) if last - first > 720 else None)
    return join(period, runs)


def line(name, found):
    curve, results, opened = found
    total, yearly, fall = measure(curve)
    text = f"{name}: hesap {total:+.0%} yıllık {yearly:+.1%} düşüş {fall:.0%}"
    if len(results):
        _, index = np.unique(opened // 86400, return_inverse=True)
        days = np.bincount(index, results) / np.bincount(index)
        rng = np.random.default_rng(1)
        low, high = np.percentile([rng.choice(days, len(days)).mean() for _ in range(2000)], [2.5, 97.5])
        text += (f" | {len(results)} işlem, işlem başına {results.mean():+.2%}, kazanan {np.mean(results > 0):.0%}"
                 f" | gün {days.mean():+.2%} [{low:+.2%}, {high:+.2%}], en iyi gün hariç {np.delete(days, days.argmax()).mean():+.2%}")
    return text


def score(period, setting, cost, **options):
    _, yearly, fall = measure(book(period, setting, cost, **options)[0])
    return yearly / max(fall, .01)


def test(cost):
    print("Gönderideki iddia: 2020'den bugüne, BTC, ETH, SOL, 54 ayarın kaçı artıda ve ortanca toplam getiri")
    whole = ("2020-01-01", "2026-12-29")
    for short in (False, True):
        for fee in (0, .001, cost):
            for coin in POST:
                totals = [coin_run(coin, whole, s, fee, short=short)[1][-1] - 1 for s in SETTINGS if not s[2]]
                print(f"  {'al ve açığa sat' if short else 'yalnız al'}, maliyet {fee:.2%}, {coin}: "
                      f"{sum(x > 0 for x in totals)}/{len(totals)}, ortanca {np.median(totals):+.0%}")
    print("  tutmak:", ", ".join(f"{c} {hold(whole, [c], cost)[-1] - 1:+.0%}" for c in POST))
    ranked = sorted(SETTINGS, key=lambda s: score(CHOOSE, s, cost), reverse=True)
    best = ranked[0]
    print("\nSeçilen ayar:", best, "sonrakiler:", ranked[1:5])
    for name, period in PERIODS.items():
        print(line(name, book(period, best, cost)))
        for label, coins in (("BTC tutmak", ["BTC"]), ("üçünü tutmak", POST)):
            total, yearly, fall = measure(hold(period, coins, cost))
            print(f"    {label}: {total:+.0%} yıllık {yearly:+.1%} düşüş {fall:.0%}")
        every = [measure(book(period, s, cost)[0]) for s in SETTINGS]
        print(f"    54 ayar: artıda {sum(x[0] > 0 for x in every)}, ortanca {np.median([x[0] for x in every]):+.0%}")
    print("\nCoin coin, seçilen ayar")
    for name, period in PERIODS.items():
        print(f"  {name}: " + ", ".join(f"{c} {measure(coin_run(c, period, best, cost)[1])[0]:+.0%}" for c in POST))
    print("\nDeğişiklikler")
    for name, period in list(PERIODS.items())[1:]:
        print(line(f"{name}, maliyetsiz", book(period, best, 0)))
        print(line(f"{name}, %1 maliyet", book(period, best, .01)))
        print(line(f"{name}, 5 dk geç", book(period, best, cost, fill="o5")))
        print(line(f"{name}, 15 dk geç", book(period, best, cost, fill="o15")))
        print(line(f"{name}, 9 büyük coin", book(period, best, cost, coins=LARGE)))
    print("\nBottaki Kırılım kuralı, aynı fiyat ve aynı coinler")
    for coins in (POST, LARGE):
        for name, period in [*PERIODS.items(), ("2023 - Aralık 2026", ("2023-01-01", "2026-12-29"))]:
            runs = [daily_mode(coin, period, cost) for coin in coins]
            done = [run for run in runs if run]
            own = join(period, runs), np.concatenate([r[2] for r in done]), np.concatenate([r[3] for r in done])
            print(line(f"{name}, {len(coins)} coin", own))
            compare("fark", book(period, best, cost, coins=coins)[0], own[0])
            if name.startswith("2023 -"):
                print(line("  aynı süre Donchian", book(period, best, cost, coins=coins)))
    print("\nHer yıl, o yıla kadarki verinin en iyi ayarı")
    grown = 1.
    for year in range(2022, 2027):
        pick = max(SETTINGS, key=lambda s: score(("2020-01-01", f"{year}-01-01"), s, cost))
        period = (f"{year}-01-01", f"{year + 1}-01-01" if year < 2026 else "2026-12-29")
        found = book(period, pick, cost)
        grown *= found[0][-1]
        print(line(f"  {year} {pick}", found), f"| BTC tutmak {hold(period, ['BTC'], cost)[-1] - 1:+.0%}")
    print(f"  toplam {grown - 1:+.0%}, BTC tutmak {hold(('2022-01-01', '2026-12-29'), ['BTC'], cost)[-1] - 1:+.0%}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["download", "test"])
    parser.add_argument("coins", nargs="*", help="only download these")
    parser.add_argument("--cost", type=float, default=.003, help="fee plus spread per side")
    args = parser.parse_args()
    if args.command == "test":
        test(args.cost)
    else:
        for name in args.coins or LARGE:
            download(name)
