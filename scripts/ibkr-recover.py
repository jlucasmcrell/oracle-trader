"""Offline, one-file recovery for the 2026-10-30 IBKR paper ledger.
Only stages a candidate outside the live profile. Never opens the live ledger.
"""
import argparse
import hashlib
import json
import os
import re
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ARCHIVE = Path(r'C:\Oracle_Recovery\appdata-backups\pre-crash-20261030\state-20261030-162515.zip')
SNAPSHOT_HASH = 'bff4b738cf2833aaacfc1055406cbf4bc4786caeb44fa60dcc412d46c2b2c6de'
EVIDENCE_HASH = '09f5e050af42c82fc0e3e22fc33a62b12fb2759ae5f372615a58e66bd79400b4'
SCOPE = 'ibkr-spot-20261221'
PAPER = dict(enabled=True, mode='paper', liveStrategies=[], contracts=1,
             maxOpenPerStrategy=4, maxDailyLoss=10, maxLiveCost=1.5)
UNRESOLVED = {'ZFFCP_1126_102826X0X1126X3.4', 'UTHVT_1226_65000'}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def reconcile_gap(lines):
    # A settled position or pair appends a trade. A new fill without a close increases
    # the position count. The final snapshot's counters are unchanged at every scan.
    pattern = re.compile(rb'\[ibkr-lab\] paper; scan (\d+); \d+/\d+ fresh pairs; 0 pending; 58 paper positions; 228 closed')
    scans = []
    for line in lines:
        if b'2026-10-30T20:24:54' <= line[1:20] <= b'2026-10-30T21:06:25' and b'[ibkr-lab]' in line:
            match = pattern.search(line)
            check(match, 'Unexpected lab activity in the recovery interval')
            scans.append(int(match.group(1)))
    check(scans == list(range(25720, 25804)), 'Incomplete recovery scan sequence')


def settlements(records):
    pairs = defaultdict(dict)
    for row in records:
        expiry = datetime.fromisoformat(row['expiration_date'])
        check(expiry.tzinfo and expiry.date().isoformat() <= row['date'] <= '2026-12-11', 'Bad expiry')
        key = (row['event_contract'], row['date'], int(expiry.timestamp()*1000))
        side, value = row['subtype'], float(row['settlement_price'])
        check(side in ('YES', 'NO') and side not in pairs[key] and value in (0, 1), 'Invalid final')
        pairs[key][side] = int(value)
    out = {}
    for (contract, date, expiry), values in pairs.items():
        check(contract not in out and set(values)=={'YES','NO'} and sum(values.values())==1, 'Incomplete or conflicting result')
        out[contract] = values, date, expiry
    check(len(out)==44, 'Need 44 verified final pairs')
    return out


def validate(state, recovered):
    check(state['version']==1 and state['config']==PAPER and state['live']==[] and state['orders']==[], 'Not a clean one-contract paper ledger')
    check(len(state['positions'])==(2 if recovered else 58) and len(state['trades'])==(284 if recovered else 228), 'Unexpected ledger counts')
    check(state['scans']==(25803 if recovered else 25720), 'Wrong scan')
    rows = state['positions'] + state['trades']
    check(len({p['id'] for p in rows})==286, 'Duplicate trade or position')
    cash = {k:1000 for k in state['cash']}
    for t in state['trades']:
        check(abs((t['exit']-t['entry'])*t['quantity']-t['fees']-t['net'])<1e-7, 'Realized P&L discrepancy')
        cash[t['strategy']] += t['net']
    for p in state['positions']:
        cash[p['strategy']] -= p['entry']*p['quantity']+p['entryFee']
    check(all(abs(state['cash'][k]-v)<1e-7 for k,v in cash.items()), 'Cash reconciliation failed')
    if recovered:
        check(state['paperStudy']==SCOPE, 'Missing paper-only lock')
        check({p['market']['id'] for p in state['positions']}==UNRESOLVED, 'Unexpected outstanding positions')


def recover(state, finals):
    validate(state, False)
    left, delta = [], Counter()
    for p in state['positions']:
        m = p['market']
        if m['id'] not in finals:
            left.append(p)
            continue
        values, date, expiry = finals[m['id']]
        check(expiry==m['expiresAt'] and p['openedAt']<expiry, 'Expiry or entry mismatch')
        payout = values[p['outcome']]
        net = round((payout-p['entry'])*p['quantity']-p['entryFee'], 8)
        strategy = p['strategy']
        state['cash'][strategy] = round(state['cash'][strategy]+payout*p['quantity'], 8)
        delta[strategy] += round(100*net)
        # Use event expiry as the economic close time, not the unknown publication time.
        state['trades'].append(dict(id=p['id'], strategy=strategy, marketId=m['id'], question=m['question'],
            outcome=p['outcome'], quantity=p['quantity'], entry=p['entry'], exit=payout, fees=p['entryFee'],
            net=net, openedAt=p['openedAt'], closedAt=expiry, reason='Recovered ForecastEx final '+date+' (expiry time)'))
    check(delta=={'benchmark':-94,'fade':49,'calibration':-2,'weather-forecast':-35,'settle-control':-90,'spot-first':-10},
          'Settlement mismatch vs independent audit')
    state.update(positions=left, paperStudy=SCOPE, scans=25803,
                 lastScanAt=int(datetime(2026,10,30,21,6,25,189000,tzinfo=timezone.utc).timestamp()*1000),
                 discoveryAt=0, markets=[], quotes={}, histories={}, unlisted={}, seen={})
    for code in ('_quotes','_discovery'):
        state['notes'].pop(code,None)
    state['notes']['_recovery'] = 'Paper only. Restored scan 25720, verified through 25803. 56 public final settlements and 2 unresolved at recovery.'
    validate(state, True)
    return state


def stage(folder, archive, log):
    profile = (Path(os.environ['APPDATA'])/'oracle-trader').resolve()
    check(not folder.resolve().is_relative_to(profile), 'Stage outside live profile')
    with zipfile.ZipFile(archive) as z:
        raw = z.read('ibkr-lab.json')
    evidence = (folder/'settlement-evidence.json').read_bytes()
    check(sha(raw)==SNAPSHOT_HASH and sha(evidence)==EVIDENCE_HASH, 'Unexpected ledger snapshot or settlement evidence')
    with log.open('rb') as lines:
        reconcile_gap(lines)
    state = recover(json.loads(raw), settlements(json.loads(evidence)))
    blob = json.dumps(state, allow_nan=False, separators=(',',':'), ensure_ascii=False).encode()
    target = folder/'ibkr-lab.recovered.json'
    if not target.exists():
        with target.open('xb') as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
    check(target.read_bytes()==blob, 'Staged file differs. Refusing to replace it.')
    validate(json.loads(target.read_bytes()), True)
    print('Verified 84 scan records, 228 original + 56 recovered closes, 2 unresolved, no pending or live orders.')
    print(target, 'SHA256', sha(blob))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path,help='Audit folder holding settlement-evidence.json')
    parser.add_argument('--archive',type=Path,default=ARCHIVE)
    parser.add_argument('--log',type=Path,default=Path(os.environ['APPDATA'])/'oracle-trader/logs/main.log')
    args=parser.parse_args()
    stage(args.folder,args.archive,args.log)
