"""Build-queue 83 / 86 (weekly reading; first run 2026-09-14 from the scratchpad): settlement basis under lead-lag. GET-only, no orders, no keys.

Kalshi KX<COIN>15M settles on the 60 s average of the CF Benchmarks index; Polymarket's
<coin>-updown-15m-<epoch> on Chainlink's 60 s TWAP stream. Same window, different index.
Question: how often do matched windows resolve differently, and did any of OUR windows?

Usage: python scripts/backtests/leadlag_settlement_basis.py 7 [dump] [--output path] [--cached-kalshi]
Defaults to data/leadlag-basis/settlement_basis.json. The cached path skips Kalshi requests entirely.
"""
import argparse
import json
import sys
import time
import urllib.request
import urllib.parse
from datetime import datetime, timezone, timedelta
from pathlib import Path

COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE']
K = 'https://api.elections.kalshi.com/trade-api/v2'
G = 'https://gamma-api.polymarket.com'
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT = ROOT / 'data' / 'leadlag-basis' / 'settlement_basis.json'


def newest_dump():
    found = [p for pattern in ('k-*.json', 'kalshi-*.json') for p in (ROOT / 'tmp').glob(pattern)]
    if not found:
        raise SystemExit('no venue dump in tmp/; pass the path to a fresh local fills and settlements dump')
    return max(found, key=lambda p: p.stat().st_mtime)


def get(url):
    # Shared IP with the live process. No parallelism or retries including on 429.
    time.sleep(0.75)
    req = urllib.request.Request(url, headers={'User-Agent': 'oracle-trader-research/1.0'})
    with urllib.request.urlopen(req, timeout=25) as response:
        return json.load(response)


def kalshi_settled(coin, since, until):
    out, cursor = [], None
    seen = set()
    while True:
        q = {'series_ticker': f'KX{coin}15M', 'status': 'settled', 'limit': 1000,
             'min_close_ts': int(since.timestamp()), 'max_close_ts': int(until.timestamp())}
        if cursor:
            q['cursor'] = cursor
        data = get(f'{K}/markets?{urllib.parse.urlencode(q)}')
        for m in data['markets']:
            ct = datetime.fromisoformat(m['close_time'].replace('Z', '+00:00'))
            if since <= ct <= until and m.get('result') in ('yes', 'no'):
                if m['ticker'] in seen or not m['ticker'].startswith(f'KX{coin}15M-'):
                    raise ValueError(f"Unexpected Kalshi market {m['ticker']}")
                seen.add(m['ticker'])
                out.append({
                    'ticker': m['ticker'], 'open': m['open_time'], 'close': m['close_time'],
                    'result': m['result'], 'floor': m.get('floor_strike'), 'exp': m.get('expiration_value'),
                })
        cursor = data.get('cursor')
        if not cursor:
            break
    if not out:
        raise ValueError(f'No settled Kalshi markets for {coin}')
    return out


def poly_results(coin, markets):
    # Gamma accepts repeated slug parameters. Its result order need not match
    # the request. Match on BOTH the exact slug and end time, never list offset.
    slugs = {}
    for m in markets:
        epoch = int(datetime.fromisoformat(m['open'].replace('Z', '+00:00')).timestamp())
        slug = f'{coin.lower()}-updown-15m-{epoch}'
        if slug in slugs:
            raise ValueError(f'Duplicate open time {slug}')
        slugs[slug] = m
    out = {}
    keys = list(slugs)
    for i in range(0, len(keys), 100):
        batch = keys[i:i+100]
        query = urllib.parse.urlencode({'slug':batch, 'closed':'true', 'limit':100}, doseq=True)
        data = get(f'{G}/markets?{query}')
        if not isinstance(data, list):
            raise ValueError('Invalid Gamma response')
        for m in data:
            slug = m['slug']
            if slug not in batch or slug in out:
                raise ValueError(f'Unexpected Gamma market {slug}')
            close = datetime.fromisoformat(slugs[slug]['close'].replace('Z', '+00:00'))
            end = datetime.fromisoformat(m['endDate'].replace('Z', '+00:00'))
            out[slug] = poly_result(m) if end == close else {'status':'wrong-close'}
    return out


def poly_result(m):
    try:
        prices = json.loads(m.get('outcomePrices') or '[]')
        outcomes = json.loads(m.get('outcomes') or '[]')
    except Exception:
        return {'status': 'bad-json'}
    if len(prices) != 2 or outcomes != ['Up', 'Down']:
        return {'status': 'odd-shape', 'outcomes': outcomes, 'prices': prices}
    up, down = float(prices[0]), float(prices[1])
    firm = bool(m.get('closed')) or (m.get('umaResolutionStatus') == 'resolved')
    if up >= 0.999 and down <= 0.001:
        res = 'yes'
    elif down >= 0.999 and up <= 0.001:
        res = 'no'
    else:
        return {'status': 'unresolved', 'up': up, 'closed': m.get('closed'), 'uma': m.get('umaResolutionStatus')}
    return {'status': 'firm' if firm else 'priced', 'result': res, 'up': up, 'closed': m.get('closed'),
            'uma': m.get('umaResolutionStatus')}


def cached_kalshi(dump, days):
    """Collector covers five series. Add only locally settled, traded windows elsewhere.
    Reconstruct each 15-minute open from its UTC close, checking the exchange ticker.
    This path never calls Kalshi and ends at the latest complete collector interval.
    """
    records = {}
    covered = ('BTC','ETH','SOL','XRP','DOGE')
    latest = {}
    now = datetime.now(timezone.utc)
    for path in sorted((ROOT/'data'/'btc-collector').glob('????-??-??.jsonl')):
        if path.stem < (now-timedelta(days=days+2)).date().isoformat():
            continue
        with path.open('rb') as stream:
            for line in stream:
                if b'"settled"' not in line[:70] or b'15M' not in line[:140]:
                    continue
                row = json.loads(line)
                if row['coin'] not in covered or row['result'] not in ('yes','no'):
                    continue
                close = datetime.fromisoformat(row['close'].replace('Z','+00:00'))
                if close>now:
                    continue
                records[row['t']] = (row['coin'],close,row['result'],row['strike'],row['expiration_value'])
                latest[row['coin']] = max(latest.get(row['coin'],close),close)
    if set(latest)!=set(covered):
        raise ValueError('Missing collector series')
    until = min(latest.values())
    since = until-timedelta(days=days)
    owned = {s['ticker']:s['market_result'] for s in dump['settlements'] if '15M-' in s.get('ticker','')}
    for fill in dump['fills']:
        t = fill['market_ticker']
        if t not in owned:
            continue
        coin = t.split('15M-')[0][2:]
        ts = datetime.fromisoformat(fill['created_time'].replace('Z','+00:00'))
        close = datetime.fromtimestamp((int(ts.timestamp())//900+1)*900, timezone.utc)
        if not since < close <= until:
            continue
        if t not in {f"KX{coin}15M-{(close-timedelta(hours=h)):%y%b%d%H%M}-{close:%M}".upper() for h in (4,5)}:
            raise ValueError(f'Ticker does not match fill time: {t}')
        if t in records and records[t][1:3]!=(close,owned[t]):
            raise ValueError(f'Collector mismatch: {t}')
        records.setdefault(t,(coin,close,owned[t],None,None))
    by_coin = {}
    for t,(coin,close,result,floor,exp) in sorted(records.items()):
        if since < close <= until:
            by_coin.setdefault(coin,[]).append(dict(ticker=t,open=(close-timedelta(minutes=15)).isoformat(),
                close=close.isoformat(),result=result,floor=floor,exp=exp))
    return since,until,by_coin


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('days', type=float, nargs='?', default=3)
    cli.add_argument('dump', type=Path, nargs='?')
    cli.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    cli.add_argument('--supplemental-zec', action='store_true', help='Separate ZEC-only coverage check outside the registered seven coins')
    cli.add_argument('--cached-kalshi', action='store_true', help='Only local Kalshi collector and owned results. Gamma GETs only.')
    args = cli.parse_args()
    if args.days <= 0:
        cli.error('days must be positive')
    if args.supplemental_zec and args.output.resolve() == DEFAULT_OUTPUT.resolve():
        cli.error('Use a separate --output path for the supplemental sample')
    until = datetime.now(timezone.utc)
    since = until - timedelta(days=args.days)
    path = args.dump or newest_dump()
    print(f'venue dump: {path}', file=sys.stderr)
    dump = json.loads(path.read_text(encoding='utf-8'))
    cached = {}
    if args.cached_kalshi:
        since,until,cached=cached_kalshi(dump,args.days)
        print('Kalshi local only: BTC, ETH, SOL, XRP, DOGE market base. Other coins include owned windows only.', flush=True)
    ours = {}
    for s in dump.get('settlements', []):
        t = s.get('ticker', '')
        if '15M-' in t:
            ours[t] = s
    print(f'our settled 15M tickers in dump: {len(ours)}')

    rows, agree, disagree, unresolved, nomarket = [], 0, 0, 0, 0
    per_coin = {}
    for coin in (['ZEC'] if args.supplemental_zec else COINS):
        ks = cached.get(coin,[]) if args.cached_kalshi else kalshi_settled(coin, since, until)
        print(f'{coin}: {len(ks)} settled Kalshi windows in the last {args.days:g} days', flush=True)
        results = poly_results(coin, ks)
        c = per_coin.setdefault(coin, {'n': 0, 'agree': 0, 'disagree': 0, 'unresolved': 0, 'nomarket': 0})
        for m in ks:
            if m['result'] not in ('yes', 'no'):
                continue
            epoch = int(datetime.fromisoformat(m['open'].replace('Z', '+00:00')).timestamp())
            p = results.get(f'{coin.lower()}-updown-15m-{epoch}', {'status':'no-market'})
            if m['ticker'] in ours and ours[m['ticker']].get('market_result') not in (None,m['result']):
                raise ValueError(f"Kalshi result differs from the local dump for {m['ticker']}")
            row = {'coin': coin, 'ticker': m['ticker'], 'epoch': epoch, 'close': m['close'], 'kalshi': m['result'],
                   'floor': m['floor'], 'exp': m['exp'], 'poly': p, 'ours': m['ticker'] in ours}
            if m['ticker'] in ours:
                o = ours[m['ticker']]
                row['our_settlement'] = {k: o.get(k) for k in ('yes_count_fp', 'no_count_fp', 'yes_total_cost_dollars',
                                                                'no_total_cost_dollars', 'revenue', 'fee_cost', 'market_result')}
            rows.append(row)
            c['n'] += 1
            if p.get('status') == 'firm':
                if p['result'] == m['result']:
                    agree += 1
                    c['agree'] += 1
                else:
                    disagree += 1
                    c['disagree'] += 1
                    row['DISAGREE'] = True
                    print(f"  DISAGREE {coin} {m['ticker']} kalshi={m['result']} poly={p['result']} ({p['status']}) floor={m['floor']} exp={m['exp']}", flush=True)
            elif p.get('status') == 'no-market':
                nomarket += 1
                c['nomarket'] += 1
            else:
                unresolved += 1
                c['unresolved'] += 1
    n = agree + disagree
    if not n or not any(r['ours'] and r['poly'].get('status')=='firm' for r in rows):
        raise SystemExit('No matched windows or no matched own fills. Check dump and response coverage.')
    args.output.parent.mkdir(parents=True,exist_ok=True)
    payload = {'at': until.isoformat(), 'since': since.isoformat(), 'days':args.days, 'per_coin':per_coin, 'rows':rows,
               'kalshi_source':'collector + traded windows elsewhere' if args.cached_kalshi else 'public API'}
    args.output.write_text(json.dumps(payload,indent=1),encoding='utf-8')
    print('\n== SUMMARY ==')
    if args.cached_kalshi and not args.supplemental_zec:
        base = [r for r in rows if r['floor'] is not None and r['poly'].get('status')=='firm']
        print(f"Five-coin market base only: {sum(1 for r in base if r.get('DISAGREE'))}/{len(base)} disagreements. "
              "Combined sample below adds owned windows separately available from the dump.")
    print(f'matched windows with both results: {n}; agree {agree}; DISAGREE {disagree} ({(disagree / n * 100) if n else 0:.2f}%); '
          f'poly unresolved {unresolved}; poly no-market {nomarket}')
    for coin, c in per_coin.items():
        print(f"  {coin:5s} n={c['n']:4d} agree={c['agree']:4d} disagree={c['disagree']:3d} unresolved={c['unresolved']:3d} nomarket={c['nomarket']:3d}")
    ours_rows = [r for r in rows if r['ours'] and r['poly'].get('status')=='firm']
    ours_dis = [r for r in ours_rows if r.get('DISAGREE')]
    print(f'our windows in the sample: {len(ours_rows)}; of which disagreeing: {len(ours_dis)}')
    for r in ours_dis:
        print('  OURS-DISAGREE', r['ticker'], r['kalshi'], r['poly'].get('result'), r.get('our_settlement'))
    # near-boundary population: how close did the index land to the strike?
    near = []
    for r in rows:
        if r['poly'].get('status') != 'firm':
            continue
        try:
            f, e = float(r['floor']), float(r['exp'])
            if f > 0:
                near.append((abs(e - f) / f * 1e4, r))
        except Exception:
            pass
    near.sort(key=lambda x: x[0])
    print(f'settlement distance from strike (bps), matched windows: n={len(near)}; '
          f'<=1bp: {sum(1 for d, _ in near if d <= 1)}; <=2bp: {sum(1 for d, _ in near if d <= 2)}; <=5bp: {sum(1 for d, _ in near if d <= 5)}')
    dis_bps = [d for d, r in near if r.get('DISAGREE')]
    if dis_bps:
        print('  disagreeing windows landed within (bps):', ', '.join(f'{d:.1f}' for d in sorted(dis_bps)))


if __name__ == '__main__':
    main()
