import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readStudy } from '../ibkr-spot-gate'
import { IbkrLab } from '../../src/main/strategies/ibkrLab'
import { SPOT_START, SPOT_READ, SPOT_STUDY, studyWindow } from '../../src/main/strategies/ibkrStudy'
import { detectIbkrGateway } from '../../src/main/venues/ibkrGateway'

async function run() {
  const temp = mkdtempSync(join(tmpdir(),'ibkr-recovery-'))
  const path = join(temp,'paper.json')
  const clock=Date.now
  let now = SPOT_START-30000
  Date.now=()=>now
  try {
    assert.equal((await detectIbkrGateway(async p=>p===4002)).mode,'paper')
    assert.equal((await detectIbkrGateway(async()=>true)).port,4002)
    assert.equal((SPOT_READ-SPOT_START)/3600000,90*24-1)
    assert.deepEqual([SPOT_START-1,SPOT_START,SPOT_READ-1,SPOT_READ].map(studyWindow),[false,true,true,false])
    let loads=0
    assert.throws(()=>readStudy(()=>{loads++;throw Error()},SPOT_READ-1),/Sealed/)
    assert.equal(loads,0)
    const m={id:'CFBTC_12212612_79000',product:'CFBTC',direction:'above' as const,category:'Crypto',
      strike:79000,closeTime:now+3600000,expiresAt:now+3700000,question:'Bitcoin above 79000?',
      yes:{conId:1},no:{conId:2},rulesUrl:''}
    let gateway=false, calls=0, quotes=0, discoveries=0, settle=false
    const broker = new Proxy({}, {get(){calls++;throw Error('no broker allowed')}})
    const reader={quotes:async(ids:number[])=>{
      quotes++
      return ids.map(id=>({conId:id,ask:id===1?.42:.6,askAt:now,askSize:5,dataType:'live'}))
    }}
    const sources:any={
      gateway:async()=>gateway,discover:async()=>{discoveries++;return [m]},
      settlements:async()=>new Map(settle?[[m.id,1]]:[]),
      spot:async()=>({price:81000,annualVol:.55,at:now}),weather:async()=>undefined
    }
    const load=()=>new IbkrLab(path,reader as any,broker as any,broker as any,sources)
    const initial=(load() as any).state
    initial.paperStudy=SPOT_STUDY
    writeFileSync(path,JSON.stringify(initial))
    let lab=load()
    await assert.rejects(lab.configure({mode:'live',liveStrategies:['spot-first']}),/paper-only/)
    await assert.rejects(lab.configure({contracts:2}),/paper-only/)
    await lab.scan()
    assert.equal(discoveries,0)
    gateway=true
    await lab.scan()
    assert.equal(discoveries,1)
    const state=()=>JSON.parse(readFileSync(path,'utf8'))
    assert.equal(state().orders.length,0)
    now=SPOT_START
    await lab.scan()
    assert.deepEqual(state().orders.map((t:any)=>t.strategy).sort(),['settle-control','spot-first'])
    assert.equal(lab.status().orders.length,0)
    now+=30000
    lab=load()
    await lab.scan()
    assert.equal(state().positions.length,2)
    assert.equal(lab.status().positions.length,0)
    assert.equal(lab.status().strategies.find(x=>x.id==='spot-first')!.cash,1000)
    assert.equal(readStudy(state,SPOT_READ).verdict,'WAIT_FOR_SETTLEMENT')
    now=m.expiresAt+1
    settle=true
    gateway=false
    await lab.scan()
    assert.equal(state().trades.length,2)
    assert.equal(lab.status().trades.length,0)
    assert.equal(lab.status().strategies.some(r=>r.liveEligible),false)
    assert.equal(state().trades.find((t:any)=>t.strategy==='spot-first').net,.56)
    assert.equal(readStudy(state,SPOT_READ).verdict,'INCONCLUSIVE')
    assert.equal(calls,0)
    now=SPOT_READ
    gateway=true
    await lab.scan()
    assert.equal(quotes,3)
    const s=state()
    s.trades=[{id:'old',strategy:'spot-first',openedAt:SPOT_START-1,net:-800}]
    for(let i=0;i<40;i++){
      for(const strategy of ['spot-first','settle-control']){
        const exit=strategy==='spot-first'?i%2:1-i%2
        const entry=(strategy==='spot-first'?.09:.89)+(i%3)*.01
        const t=SPOT_START+i*86400000
        s.trades.push({strategy,id:strategy+i,openedAt:t,closedAt:t+60000,quantity:1,
          marketId:'CFBTC_'+i+'_75000',entry,exit,fees:.01,net:exit-entry-.01})
      }
    }
    const report=readStudy(()=>s,SPOT_READ)
    assert.equal(report.verdict,'PASS')
    assert.equal(report.spot?.closed,40)
    assert.equal(report.spotMinusControl?.meanCents,80)
    for (const row of s.trades.filter((t:any)=>t.strategy==='settle-control')){
      row.entry-=.8;row.net+=.8
    }
    assert.equal(readStudy(()=>s,SPOT_READ).verdict,'INCONCLUSIVE','A positive arm alone cannot pass')
    s.trades.push(s.trades[1])
    assert.throws(()=>readStudy(()=>s,SPOT_READ),/Invalid study trade/)
    s.config.mode='live'
    writeFileSync(path,JSON.stringify(s))
    const invalid=load()
    assert.match(invalid.status().lastError!,/paper-only/)
    await invalid.scan()
    assert.equal(calls,0)
    console.log('IBKR recovery, fixed dates, paper lock, control, independent settlement and sealed gate passed')
  } finally {
    Date.now=clock
    rmSync(temp,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
