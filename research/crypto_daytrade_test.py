"""Looks for a long-only day-trading rule that survives Atlas costs: buy a short dip or the bottom of a range, sell the same day.

    pip install numpy numba
    python research/crypto_daytrade_test.py choose FOLDER --start 2021-01-01 --end 2023-01-01 --save chosen.json
    python research/crypto_daytrade_test.py check FOLDER --start 2023-01-01 --end 2024-03-14 --rules chosen.json

FOLDER holds one COIN.npz per coin with 5-minute bars: t (open time, unix seconds), o, h, l, c, v (coins, not dollars).
`crypto_intraday_test.py download` writes that format.

Fixed before any result was seen: the signals, the exits, and what counts as a pass. A signal uses completed bars and is
filled at the next bar's open. A target counts only when a bar closes above it, and is sold at the next open, because the
bot polls and has no resting order. The stop comes first inside a bar. The best setting of each family is picked on the
first period by the lower end of its daily interval, then checked on later periods without changes.

BOT_RULE was added afterwards: the chosen VWAP rule without volume, because Yahoo's 5-minute crypto volume is
unreliable. It lost money on Yahoo's last 60 days and was not added to the bot. `check` without --rules replays it.
"""
import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import numpy as np
from numba import njit

LISTED = json.loads((Path(__file__).parents[1] / "packages/core/crypto/atlas-coins.json").read_text())["coins"]
# LIT is another coin in the old data; dollar and gold coins do not swing.
SKIPPED = {"LIT", "USDC", "TUSD", "USDP", "FDUSD", "DAI", "PAXG", "XAUT"}
DAY, STEP, WARMUP = 86400, 300, 9 * 86400
LIQUIDITY = 5e6  # Dollars traded over the last 24 hours.
MIN_TRADES, MIN_DAYS = 200, 60
EXITS = [(target, hold, stop) for target in (0, .02, .04) for hold in (12, 48, 288) for stop in (.04, .10)]

BOT_RULE = ("Dip Tepkisi", "24 sa ortalama -%8", 0, 288, .10)


@njit(cache=True)
def mean(x, n):
    out, total = np.full(len(x), np.nan), 0.
    for i in range(len(x)):
        total += x[i]
        if i >= n:
            total -= x[i - n]
        if i >= n - 1:
            out[i] = total / n
    return out


@njit(cache=True)
def ema(x, n):
    out, a = x.copy(), 2 / (n + 1)
    for i in range(1, len(x)):
        out[i] = a * x[i] + (1 - a) * out[i - 1]
    return out


@njit(cache=True)
def rsi(c, n):
    out, up, down = np.full(len(c), 50.), 0., 0.
    for i in range(1, len(c)):
        change = c[i] - c[i - 1]
        up, down = (up * (n - 1) + max(change, 0)) / n, (down * (n - 1) + max(-change, 0)) / n
        if up + down > 0:
            out[i] = 100 * up / (up + down)
    return out


@njit(cache=True)
def extreme(x, n, sign):
    """Highest (sign 1) or lowest (sign -1) value of the last n bars."""
    out, queue, head, tail = np.full(len(x), np.nan), np.zeros(len(x), np.int64), 0, 0
    for i in range(len(x)):
        while tail > head and sign * x[queue[tail - 1]] <= sign * x[i]:
            tail -= 1
        queue[tail] = i
        tail += 1
        if queue[head] <= i - n:
            head += 1
        if i >= n - 1:
            out[i] = x[queue[head]]
    return out


@njit(cache=True)
def trades(t, o, l, c, signals, target, hold, stop, delay):
    """Entry bars and gross returns, one open trade per coin."""
    entries = []
    gross = []
    free, n = 0, len(c)
    for s in signals:
        e = s + 1 + delay
        if s < free or e >= n - 1 or t[e] - t[s] != (1 + delay) * STEP:
            continue
        price, floor, j = o[e], o[e] * (1 - stop), e
        while True:
            if j == n - 1 or j - e >= hold or t[j] - t[e] >= hold * STEP:
                sold = o[j]
                break
            if l[j] <= floor:
                sold = min(o[j], floor)
                break
            if target > 0 and c[j] >= price * (1 + target):
                j += 1
                sold = o[j]
                break
            j += 1
        entries.append(e)
        gross.append(sold / price - 1)
        free = j
    return np.array(entries, np.int64), np.array(gross, np.float64)


def back(x, n):
    out = np.full(len(x), np.nan)
    out[n:] = x[:-n]
    return out


def signals(bars, btc_hour):
    """family -> setting -> boolean signal per bar."""
    t, o, h, l, c, v = (bars[key] for key in "tohlcv")
    dollars = mean(v * c, 288) * 288
    whole = np.zeros(len(t), bool)
    whole[288:] = t[288:] - t[:-288] == DAY
    ready = whole & (dollars >= LIQUIDITY)
    ready[:2016] = False
    rising = c > o
    change = {n: c / back(c, n) - 1 for n in (3, 12, 48, 288)}
    week = c > ema(c, 2016)
    high, low = extreme(h, 288, 1), extreme(l, 288, -1)
    width, place = high / low - 1, (c - low) / np.maximum(high - low, 1e-12)
    vwap = c / (mean(v * c, 288) / np.maximum(mean(v, 288), 1e-12)) - 1
    strength = rsi(c, 14)

    def band(n):
        # Scaled by the last 24-hour mean so small prices keep their precision.
        scaled = c / c[0]
        middle = mean(scaled, n)
        return (scaled - middle) / np.sqrt(np.maximum(mean(scaled ** 2, n) - middle ** 2, 1e-18))
    short, long = band(20), band(240)

    found = {
        "Düşüşten dönüş": {f"{n * 5} dk'da -%{x}": (change[n] <= -x / 100) & rising
                           for n, xs in ((3, (2, 4, 6)), (12, (3, 5, 8)), (48, (5, 8, 12))) for x in xs},
        "Yalnız düşen coin": {f"1 saatte -%{x}, BTC sakin": (change[12] <= -x / 100) & (btc_hour > -.005) & rising for x in (3, 5, 8)},
        "Hafif panik": {f"BTC -%{b}, coin -%{x}": (btc_hour <= -b / 100) & (change[12] <= -x / 100) & rising
                        for b, x in ((1, 3), (1, 5), (2, 5))},
        "RSI/Bollinger dibi": {
            **{f"RSI<{x}, yükselen hafta": (strength < x) & week for x in (20, 25)},
            **{f"{name} bant -{x}{', yükselen hafta' if up else ''}": (z <= -x) & rising & (week | (not up))
               for name, z in (("100 dk", short), ("20 sa", long)) for x in (2, 3) for up in (False, True)}},
        "Yatay bant dibi": {f"24 sa bant >=%{x}": (width >= x / 100) & (place <= .1) & (abs(change[288]) <= .03) & rising for x in (5, 8, 12)},
        "VWAP'tan sapma": {f"24 sa VWAP -%{x}{', yükselen hafta' if up else ''}": (vwap <= -x / 100) & rising & (week | (not up))
                           for x in (3, 5, 8) for up in (False, True)},
        "Güçlü coinde geri çekilme": {f"24 sa +%{d}, 1 saatte -%{x}": (change[288] >= d / 100) & (change[12] <= -x / 100) & rising
                                      for d in (5, 10) for x in (2, 3, 5)},
        BOT_RULE[0]: {BOT_RULE[1]: (c / mean(c, 288) - 1 <= -.08) & rising},
    }
    return {(family, name): np.flatnonzero(ready & hit) for family, group in found.items() for name, hit in group.items()}


def load(folder, coin, start, end):
    with np.load(Path(folder) / f"{coin}.npz") as data:
        t = data["t"]
        inside = slice(*np.searchsorted(t, [start - WARMUP, end]))
        return {key: data[key][inside] for key in "tohlcv"}


def coin_trades(folder, start, end, delay, wanted, coin):
    bars, btc = load(folder, coin, start, end), load(folder, "BTC", start, end)
    if len(bars["t"]) < 4032:
        return coin, {}
    at = np.minimum(np.searchsorted(btc["t"], bars["t"]), len(btc["t"]) - 1)
    hour = btc["c"] / back(btc["c"], 12) - 1
    btc_hour = np.where(btc["t"][at] == bars["t"], hour[at], np.nan)
    found = {}
    for (family, name), hits in signals(bars, btc_hour).items():
        hits = hits[bars["t"][hits] >= start]
        for rule in EXITS:
            key = (family, name, *rule)
            if wanted is None or key in wanted:
                entry, gross = trades(*(bars[k] for k in "tolc"), hits, *rule, delay)
                found[key] = (bars["t"][entry], gross)
    return coin, found


def collect(folder, start, end, delay=0, wanted=None):
    """rule -> (entry times, gross returns, coins) over all coins."""
    coins = sorted(p.stem for p in Path(folder).glob("*.npz") if p.stem in LISTED and p.stem not in SKIPPED)
    parts = {}
    with ProcessPoolExecutor() as pool:
        for coin, found in pool.map(partial(coin_trades, folder, start, end, delay, wanted), coins):
            for key, (times, gross) in found.items():
                parts.setdefault(key, []).append((times, gross, np.full(len(times), coin, dtype="U12")))
    return {key: tuple(np.concatenate(column) for column in zip(*rows)) for key, rows in parts.items()}


def net(gross, cost):
    return (1 + gross) * (1 - cost) ** 2 - 1


def by_day(times, values):
    days, index = np.unique(times // DAY, return_inverse=True)
    return days, np.bincount(index, values) / np.bincount(index)


def interval(daily):
    rng = np.random.default_rng(1)
    return np.percentile([rng.choice(daily, len(daily)).mean() for _ in range(2000)], [2.5, 97.5])


def account(times, values, hold, slots=10):
    """Total return and worst fall with `slots` equal parts; a slot is busy for the full holding time."""
    equity, peak, worst, open_until = 1., 1., 0., []
    for i in np.argsort(times, kind="stable"):
        open_until = [end for end in open_until if end > times[i]]
        if len(open_until) < slots:
            open_until.append(times[i] + hold * STEP)
            equity *= 1 + values[i] / slots
            peak = max(peak, equity)
            worst = max(worst, 1 - equity / peak)
    return equity - 1, worst


def label(key):
    family, name, target, hold, stop = key
    return f"{family} | {name} | hedef {f'%{target:.0%}'.rstrip('%') if target else 'yok'}, {hold / 12:.0f} sa, stop %{stop * 100:.0f}"


def report(key, rows, cost):
    times, gross, _ = rows
    if len(times) < 2:
        return f"{label(key)}\n    işlem yok"
    values = net(gross, cost)
    days, daily = by_day(times, values)
    low, high = interval(daily)
    total, worst = account(times, values, key[3])
    rest = np.delete(daily, daily.argmax()).mean() if len(daily) > 1 else np.nan
    return (f"{label(key)}\n    {len(values)} işlem, {len(days)} gün | maliyetsiz {gross.mean():+.2%} net {values.mean():+.2%}"
            f" kazanan {np.mean(values > 0):.0%} | gün ort. {daily.mean():+.2%} [{low:+.2%}, {high:+.2%}] en iyi gün hariç {rest:+.2%}"
            f" | 10 parça hesap {total:+.0%}, düşüş {worst:.0%}")


def choose(args, start, end):
    found, best, tried, gains = collect(args.folder, start, end), {}, 0, 0
    found = {key: rows for key, rows in found.items() if key[0] != BOT_RULE[0]}
    for key, (times, gross, _) in found.items():
        if len(times) < MIN_TRADES:
            continue
        days, daily = by_day(times, net(gross, args.cost))
        if len(days) < MIN_DAYS:
            continue
        tried += 1
        gains += daily.mean() > 0
        score = daily.mean() - 1.96 * daily.std(ddof=1) / np.sqrt(len(daily))
        if key[0] not in best or score > best[key[0]][0]:
            best[key[0]] = (score, key)
    print(f"{len(found)} ayar, {tried} tanesinde yeterli işlem, {gains} tanesi maliyetten sonra artıda\n")
    for _, key in best.values():
        print(report(key, found[key], args.cost))
    if args.save:
        Path(args.save).write_text(json.dumps([key for _, key in best.values()], ensure_ascii=False, indent=1))


def check(args, start, end):
    wanted = {tuple(key) for key in json.loads(Path(args.rules).read_text())} if args.rules else {BOT_RULE}
    found = collect(args.folder, start, end, args.delay, wanted)
    for key in sorted(wanted):
        print(report(key, found[key], args.cost))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["choose", "check"])
    parser.add_argument("folder")
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--cost", type=float, default=.003, help="fee plus spread per side")
    parser.add_argument("--delay", type=int, default=0, help="extra 5-minute bars before the buy")
    parser.add_argument("--save")
    parser.add_argument("--rules")
    args = parser.parse_args()
    period = [int(np.datetime64(day, "s").astype("int64")) for day in (args.start, args.end)]
    (choose if args.command == "choose" else check)(args, *period)
