"""Does buying less while a coin is jumpy improve the daily crypto modes? Idea: volatility cards by @RetroValix, 28 December 2026.

    python research/crypto_votes_test.py download old && python research/crypto_votes_test.py download new
    python research/crypto_sizing_test.py

Writes daily closes for the nine large coins, then lets Node replay the bot's own mode functions with a smaller buy:
part of the slot = min(1, target / the coin's daily volatility over 20 days). The target is chosen on 2019-2021 by return
per unit of risk and checked afterwards. A smaller buy always loses less in a losing mode, so each result is also compared
with buying the same average part every time.
"""
import json
import subprocess
from pathlib import Path

import numpy as np

import crypto_votes_test as base

SWITCH = base.seconds("2024-03-14")


def closes(coin):
    parts = []
    for kind in ("old", "new"):
        bars = base.grouped(kind, coin, 1)
        keep = (bars["t"] % base.DAY == base.DAY - base.HOUR) & ((bars["t"] < SWITCH) if kind == "old" else (bars["t"] >= SWITCH))
        parts += zip(bars["t"][keep] // base.DAY, bars["c"][keep])
    return [{"date": str(np.datetime64(int(day), "D")), "close": float(close)} for day, close in parts]


if __name__ == "__main__":
    path = base.FOLDER / "daily.json"
    path.write_text(json.dumps({coin: closes(coin) for coin in base.LARGE}))
    subprocess.run(["node", str(Path(__file__).with_suffix(".mjs")), str(path)], check=True)
