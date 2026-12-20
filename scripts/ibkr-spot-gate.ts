/** Read-only fixed-window gate. No timezone override, production clock always Date.now(). */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IBKR_MIN_LOSSES, IBKR_LOSS_WAIVER_TRADES } from '../src/main/strategies/ibkrLab'
import { SPOT_READ, SPOT_STUDY, studyArm, studyWindow, validateStudy } from '../src/main/strategies/ibkrStudy'
import type { IbkrLabState, IbkrLabTrade } from '../src/shared/ibkrLab'

const critical = (g: number) => g <= 2 ? 12.706 : g === 3 ? 4.303 : g <= 5 ? 3.182 : g <= 10 ? 2.776 : g <= 30 ? 2.262 : 1.96
const day = (t: number) => new Date(t).toISOString().slice(0,10)
const round = (n: number) => Math.round(n*10000)/10000

// Each daily influence is the deviation of that day's total from its expected
// total under the pooled per-contract mean, divided by total size. Subtract
// same-day influences before squaring to retain cross-arm covariance.
function sample(rows: IbkrLabTrade[]) {
  const count = rows.length
  const net = rows.reduce((n,t) => n+t.net, 0)
  const mean = count ? 100*net/count : 0
  const influence = new Map<string,number>()
  for (const t of rows) {
    const d = day(t.closedAt)
    influence.set(d,(influence.get(d) ?? 0)+(100*t.net-mean)/count)
  }
  const events = new Set(rows.map(t=>t.marketId.split('_').slice(0,-1).join('_'))).size
  return { count, events, days:influence.size, losses:rows.filter(t=>t.net<0).length,
    net:round(net), mean, influence }
}

function band(mean: number, scores: number[]) {
  const n=scores.length
  const se = n<2 ? 0 : Math.sqrt(n/(n-1)*scores.reduce((s,x)=>s+x*x,0))
  return { meanCents:n ? round(mean) : null,
    lowerCents:se>1e-10 ? round(mean-critical(n)*se) : null,
    upperCents:se>1e-10 ? round(mean+critical(n)*se) : null }
}

function score(x: ReturnType<typeof sample>) {
  return {closed:x.count,events:x.events,days:x.days,losses:x.losses,netDollars:x.net,
    ...band(x.mean,[...x.influence.values()])}
}

export function readStudy(load: ()=>IbkrLabState, now=Date.now()) {
  if (now < SPOT_READ) throw new Error('Sealed until 2027-03-21 00:00 New York time')
  const s=load()
  if (s.paperStudy!==SPOT_STUDY) throw new Error('Expected the recovered IBKR paper cohort')
  validateStudy(s)
  const unresolved=s.positions.filter(p=>studyWindow(p.openedAt)).length
  if (unresolved) return {verdict:'WAIT_FOR_SETTLEMENT',unresolved}
  const trades=s.trades.filter(t=>studyWindow(t.openedAt))
  if (new Set(trades.map(t=>t.id)).size!==trades.length || trades.some(t=>
      !studyArm(t.strategy)||!/^CF(BTC|ETH|SOL|XRP)_/.test(t.marketId)||t.quantity!==1||t.paired||
      ![0,1].includes(t.exit)||t.fees!==.01||!Number.isFinite(t.net)||!(t.entry>0&&t.entry<1)||
      Math.abs(t.exit-t.entry-t.fees-t.net)>1e-7||!(t.closedAt>=t.openedAt&&t.closedAt<=now)))
    throw new Error('Invalid study trade. Check duplicates, timing, outcome, quantity and fee.')
  const a=sample(trades.filter(t=>t.strategy==='spot-first'))
  const b=sample(trades.filter(t=>t.strategy==='settle-control'))
  const days=new Set([...a.influence.keys(),...b.influence.keys()])
  const comparison=a.count&&b.count ? band(a.mean-b.mean,[...days].map(d=>
    (a.influence.get(d)??0)-(b.influence.get(d)??0))) : null
  const spot=score(a), control=score(b)
  const missing:string[]=[]
  for (const [name,x] of [['spot-first',a],['settle-control',b]] as const) {
    if (x.count<30 || x.events<10 || x.days<3) missing.push(name+' needs 30 closes, 10 event groups and 3 UTC closing days')
  }
  if (a.losses<IBKR_MIN_LOSSES&&a.count<IBKR_LOSS_WAIVER_TRADES) missing.push('Spot-first needs 15 losses or 250 closes')
  if (spot.lowerCents===null||comparison?.lowerCents==null) missing.push('Insufficient dispersion')
  const verdict=missing.length?'INCONCLUSIVE':
    spot.lowerCents!>0&&comparison!.lowerCents!>0?'PASS':
    spot.upperCents!<0||comparison!.upperCents!<0?'FAIL':'INCONCLUSIVE'
  return {verdict,paperOnly:true,missing,spot,control,spotMinusControl:comparison,
    cappedDays:Object.fromEntries(['spot-first','settle-control'].map(k=>[k,(s.cappedDays?.[k]??[]).filter(d=>days.has(d))]))}
}

// The repository runner loads this file through require(), so require.main is the runner.
if (process.argv[2]?.replaceAll('\\','/').endsWith('ibkr-spot-gate.ts')) {
  try {
    const result=readStudy(()=>JSON.parse(readFileSync(join(process.env.APPDATA!,'oracle-trader','ibkr-lab.json'),'utf8')))
    console.log(JSON.stringify(result,null,2))
    if(result.verdict==='WAIT_FOR_SETTLEMENT')process.exitCode=2
  } catch(e) {console.error(String(e));process.exitCode=2}
}
