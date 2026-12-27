"""Tests short-term crypto entry rules, some taken from public bots, on 5-minute candles.

    pip install numpy numba pyarrow
    python research/crypto_intraday_test.py download --coins BTC ETH SOL
    python research/crypto_intraday_test.py test --start 2023-01-01 --end 2024-03-14

A signal uses completed bars; the fill is the next bar's open. When one bar holds both the stop and the target, the
stop counts. Data: Oleg Shpagin's Kaggle set, re-uploaded under MIT at github.com/mdeacey/binance-crypto-coins-prices.
It ends in March 2024 and lacks some failed coins (LUNA for one), which flatters buying after a crash.
Only coins in packages/core/crypto/atlas-coins.json count, because Atlas cannot trade the others.
"""
import argparse
import io
import json
import urllib.request
from pathlib import Path

import numpy as np
from numba import njit
from numpy.lib.stride_tricks import sliding_window_view

FOLDER = Path("data/crypto-5m")  # data/ is ignored by Git.
URL = "https://raw.githubusercontent.com/mdeacey/binance-crypto-coins-prices/main/csv/{}USDT_M5.csv"
LISTED = json.loads((Path(__file__).parents[1] / "packages/core/crypto/atlas-coins.json").read_text())["symbols"]
# LIT is Litentry in this data but Lighter on Midas, USDC is a dollar coin and the rest barely trade any more.
SKIPPED = {"LIT", "USDC", "BAKE", "BNX", "MKR", "EOS"}


@njit(cache=True)
def roll_mean(x,n):
    o=np.full(len(x),np.nan);s=0.
    for i in range(len(x)):
        s+=x[i]
        if i>=n:s-=x[i-n]
        if i>=n-1:o[i]=s/n
    return o
@njit(cache=True)
def ema(x,n):
    o=x.copy();a=2/(n+1)
    for i in range(1,len(x)):o[i]=a*x[i]+(1-a)*o[i-1]
    return o
@njit(cache=True)
def rsi(c,n):
    o=np.full(len(c),50.);u=d=0.
    for i in range(1,len(c)):
        g=c[i]-c[i-1];u=(u*(n-1)+max(g,0))/n;d=(d*(n-1)+max(-g,0))/n
        if u+d>0:o[i]=100*u/(u+d)
    return o
def prev(x,n):
    o=np.full(len(x),np.nan);o[n:]=x[:-n];return o
@njit(cache=True)
def trades(t,o,h,l,c,sig,stop,tp,trail_at,trail,hold,cool,exit_line,use_exit,cascade):
    """Returns entry index, exit index, gross return. stop is a per-bar fraction."""
    E=[];X=[];R=[];i=0;n=len(c)
    while i<n-2:
        if not sig[i] or t[i+1]-t[i]!=300:i+=1;continue
        e=i+1;p=o[e];sl=p*(1-stop[i]);peak=p;left=1.;got=0.;hit=0;j=e
        while True:
            if t[j]-t[e]>hold*300+3600 or j==n-1: got+=left*(o[j]/p);left=0.;break
            if l[j]<=sl: got+=left*(min(o[j],sl)/p);left=0.;break
            if cascade:
                if hit==0 and h[j]>=p*1.05:got+=.4*max(1.05,o[j]/p if j>e else 1.05);left-=.4;hit=1
                if hit==1 and h[j]>=p*1.10:got+=.3*max(1.10,o[j]/p if j>e else 1.10);left-=.3;hit=2
                if hit==2 and h[j]>=p*1.20:got+=left*max(1.20,o[j]/p if j>e else 1.20);left=0.;break
            elif tp>0 and h[j]>=p*(1+tp): got+=left*max(1+tp,o[j]/p if j>e else 1+tp);left=0.;break
            peak=max(peak,h[j])
            if (cascade and hit==2 and trail>0) or (not cascade and trail>0 and peak>=p*(1+trail_at)): sl=max(sl,peak*(1-trail))
            if use_exit and c[j]>exit_line[j] and j+1<n: got+=left*(o[j+1]/p);left=0.;j+=1;break
            if j-e+1>=hold and j+1<n: got+=left*(o[j+1]/p);left=0.;j+=1;break
            j+=1
        E.append(e);X.append(j);R.append(got-1);i=j+cool
    return np.array(E,dtype=np.int64),np.array(X,dtype=np.int64),np.array(R,dtype=np.float64)
def feats(z):
    t,o,h,l,c,v=(z[k] for k in 'tohlcv');q=v*c;f={}
    f['r1']=c/prev(c,1)-1;f['r3']=c/prev(c,3)-1;f['r12']=c/prev(c,12)-1;f['r288']=c/prev(c,288)-1
    f['q24']=roll_mean(q,288)*288;b=roll_mean(q,20);f['v20']=q/np.maximum(prev(b,1),1e-9)
    hq=roll_mean(q,12)*12;f['vh']=hq/np.maximum(prev(f['q24'],12)/24,1e-9)
    f['rsi']=rsi(c,14);g=(c>o);f['g3']=g&np.roll(g,1)&np.roll(g,2)
    gv=roll_mean(q*g,5);f['buy']=gv/np.maximum(roll_mean(q,5),1e-9)
    pc=prev(c,1);tr=np.nanmax(np.stack([h-l,abs(h-pc),abs(l-pc)]),0);f['atr']=roll_mean(tr,14)/c
    m=roll_mean((h+l+c)/3,20);tp=(h+l+c)/3;sd=np.sqrt(np.maximum(roll_mean(tp**2,20)-m**2,0));f['mid']=m;f['low']=m-2*sd
    f['e50']=ema(c,50);f['vm30']=q/np.maximum(prev(roll_mean(q,30),1),1e-9)
    hh=np.full(len(c),np.nan);
    if len(c)>289:hh[288:]=sliding_window_view(h,288).max(1)[:-1]
    f['hh']=hh;f['ok']=np.concatenate([[False]*288,(t[288:]-t[:-288])==288*300])
    return f
def rules(z,f,liq):
    c=z['c'];n=len(c);k=lambda x:np.full(n,x);base=f['ok']&(f['q24']>=liq)
    S=lambda s,stop,tp=0.,ta=0.,tr=0.,hold=288,cool=6,line=None,cas=False:dict(sig=np.nan_to_num(s).astype(bool)&base,stop=stop,tp=tp,ta=ta,tr=tr,hold=hold,cool=cool,line=line,cas=cas)
    at=np.clip(np.nan_to_num(f['atr'],nan=.02),.002,.15)
    return {
     'BVT +3%/5m (tp6 sl3)':S(f['r1']>=.03,k(.03),.06),
     'BVT config (+10%/5m, iz süren)':S(f['r1']>=.10,k(.05),0,.008,.004),
     'pump-scanner (hacim5x +3% kademeli)':S((f['v20']>=5)&(f['r3']>=.03)&f['g3']&(f['rsi']>=60)&(f['rsi']<=85)&(f['buy']>=.65)&(abs(f['r288'])>=.10),1.5*at,tr=.03,cas=True),
     'pump-dump-finder (+20%/1s hacim6x)':S((f['r12']>=.20)&(f['vh']>=6)&(f['r1']>=.01),k(.10),.15,hold=72,cool=12),
     'Kırılım 24s + hacim5x':S((c>f['hh'])&(f['v20']>=5)&(f['r1']>=.01),2.5*at,0,.02,.03,hold=576),
     'ClucMay dip alımı':S((c<f['e50'])&(c<.985*f['low'])&(f['vm30']<20),k(.05),.01,line=f['mid'],hold=288),
     'Çöküş, tek coin de olur':S((f['r12']<=-.10)&(c>z['o']),k(.30),hold=288),
     'Panik alımı (BTC -%2, coin -%10)':S((f['r12']<=-.10)&(c>z['o'])&(f['btc']<=-.02),k(.30),hold=288)}


def load(coin, start, end):
    data = np.load(FOLDER / f"{coin}.npz")
    inside = (data["t"] >= start - 3 * 86400) & (data["t"] < end)
    return {key: data[key][inside] for key in "tohlcv"}


def download(coins):
    from pyarrow import csv
    FOLDER.mkdir(parents=True, exist_ok=True)
    for coin in coins:
        with urllib.request.urlopen(URL.format(coin), timeout=120) as response:
            table = csv.read_csv(io.BytesIO(response.read()))
        time = np.array(table["datetime"].cast("timestamp[s]")).astype("datetime64[s]").astype("int64")
        np.savez_compressed(FOLDER / f"{coin}.npz", t=time, **{
            name[0]: np.array(table[name]).astype(float) for name in ("open", "high", "low", "close", "volume")})
        print(coin, len(time))


def summary(rows, cost):
    if not rows:
        return "işlem yok"
    net = (1 + np.array([gross for _, gross in rows])) * (1 - cost) ** 2 - 1
    days = np.array([time // 86400 for time, _ in rows])
    daily = np.array([net[days == day].mean() for day in np.unique(days)])
    rng = np.random.default_rng(1)
    low, high = np.percentile([daily[rng.integers(0, len(daily), len(daily))].mean() for _ in range(2000)], [2.5, 97.5])
    return (f"{len(net):6d} işlem {len(daily):4d} gün | işlem başına {net.mean():+.2%} kazanan {np.mean(net > 0):.0%}"
            f" | gün ortalaması {daily.mean():+.2%} [{low:+.2%}, {high:+.2%}]")


def test(start, end, liquidity, cost):
    btc = load("BTC", start, end)
    btc_hour = btc["c"] / prev(btc["c"], 12) - 1
    found = {}
    for path in sorted(FOLDER.glob("*.npz")):
        if path.stem not in LISTED or path.stem in SKIPPED:
            continue
        bars = load(path.stem, start, end)
        if len(bars["t"]) < 1000:
            continue
        values = feats(bars)
        at = np.clip(np.searchsorted(btc["t"], bars["t"]), 0, len(btc["t"]) - 1)
        values["btc"] = np.where(btc["t"][at] == bars["t"], btc_hour[at], np.nan)
        for name, r in rules(bars, values, liquidity).items():
            line = bars["c"] if r["line"] is None else r["line"]
            entry, _, gross = trades(*(bars[k] for k in "tohlc"), r["sig"], r["stop"], r["tp"], r["ta"], r["tr"], r["hold"],
                                     r["cool"], line, r["line"] is not None, r["cas"])
            found.setdefault(name, []).extend((bars["t"][i], g) for i, g in zip(entry, gross) if bars["t"][i] >= start)
    for name, rows in found.items():
        print(f"{name:38s}", summary(rows, cost))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["download", "test"])
    parser.add_argument("--coins", nargs="+", default=["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "LTC", "LINK", "AVAX"])
    parser.add_argument("--start", default="2023-01-01")
    parser.add_argument("--end", default="2024-03-14")
    parser.add_argument("--liquidity", type=float, default=5e6, help="least dollar volume over the last 24 hours")
    parser.add_argument("--cost", type=float, default=.003, help="fee plus spread per side")
    args = parser.parse_args()
    if args.command == "download":
        download(args.coins)
    else:
        test(*(int(np.datetime64(day, "s").astype("int64")) for day in (args.start, args.end)), args.liquidity, args.cost)
