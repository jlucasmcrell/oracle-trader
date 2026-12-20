from unittest.mock import patch
import sys, pathlib, urllib.error
from urllib.parse import urlparse,parse_qs
from datetime import datetime,timezone
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[2]/'scripts'/'backtests'))
import leadlag_settlement_basis as sb

def dt(t):
    return datetime.fromtimestamp(t,timezone.utc).isoformat()
markets=[dict(open=dt(k*900),close=dt((k+1)*900)) for k in range(201)]
def gamma(url):
    assert urlparse(url).netloc=='gamma-api.polymarket.com'
    query=parse_qs(urlparse(url).query)
    batch=query['slug']
    assert len(batch)<=100 and query['closed']==['true']
    return [dict(slug=slug,endDate=dt(900+int(slug.rsplit('-',1)[1])),outcomes='["Up","Down"]',
        outcomePrices='["1","0"]',closed=True) for slug in reversed(batch)]
with patch.object(sb,'get',side_effect=gamma) as fetch:
    out=sb.poly_results('BTC',markets)
    assert fetch.call_count==3 and len(out)==201 and all(v['status']=='firm' for v in out.values())
with patch.object(sb,'get',return_value=[dict(slug='btc-updown-15m-0',endDate=dt(0))]):
    assert sb.poly_results('BTC',markets[:1])['btc-updown-15m-0']['status']=='wrong-close'
with patch.object(sb.time,'sleep'),patch.object(sb.urllib.request,'urlopen',side_effect=urllib.error.HTTPError('x',429,'limit',{},None)) as calls:
    try:
        sb.poly_results('BTC',markets)
    except urllib.error.HTTPError as e:
        assert e.code==429 and calls.call_count==1
    else:
        raise AssertionError('Expected 429')
print('Passed 201 reversed slugs in 3 requests, end-time mismatch, HTTP 429 immediate stop')
