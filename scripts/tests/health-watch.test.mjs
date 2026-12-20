import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeRouterUsage, checkRuntime, probeStatus, shouldReviveStatus } from '../lib/health-watch.mjs'
import { TASK_WATCH } from '../lib/task-watch.mjs'

const dir = fs.mkdtempSync(join(tmpdir(),'oracle-health-'))
const now = Date.parse('2027-01-05T17:00:00Z')
const put = (file, obj) => {
  const target = join(dir,file)
  fs.mkdirSync(join(target,'..'),{recursive:true})
  fs.writeFileSync(target, JSON.stringify(obj))
  fs.utimesSync(target, now/1000, now/1000)
}
const examine = () => checkRuntime({dir,repo:dir,backupDir:dir,now,gateway:'up'}).findings.map(f=>f.key)
try {
  const usage = {providerHost:'openrouter.ai',timestamp:now,caller:'nightly-review'}
  const log = 'model-usage/2027-01-05.jsonl'
  assert.equal(activeRouterUsage(dir,now),false)
  put(log,usage)
  assert.equal(activeRouterUsage(dir,now),false)
  put(log,{...usage,caller:'hunch'})
  assert.equal(activeRouterUsage(dir,now),true)
  assert.equal(activeRouterUsage(dir,now+8*86400_000),false)
  fs.writeFileSync(join(dir,log),'broken')
  assert.equal(activeRouterUsage(dir,now),true)
  assert.ok(examine().includes('ibkr-invalid'))
  put('kalshi-auto.json',{config:{enabled:true,liveArmed:true,leadLagLiveEnabled:true},state:{lastScanAt:now}})
  put('leadlag.json',{lastScanAt:now})
  put('docs/reads.json',{reads:[{id:'a',due:'2027-01-06'},{id:'b',due:'2026-01-01',done:'2026-01-02'}]})
  put('data/cull-gate/report-20270101.txt','completed')
  put('ibkr-lab.json',{config:{enabled:true,mode:'paper',liveStrategies:[]},trades:[],positions:[],live:[],orders:[],cash:{},lastScanAt:now})
  put('polyus-ledger-summary.json',{at:now,pnl:{available:true,source:'cash-ledger'}})
  put('polyus-k15-execution-health.json',{at:now,lastDepthAt:now,lastPairedAt:now})
  put('status.json',{at:now/1000,ok:true})
  for(const v of ['ibkr','kalshi','polymarket-us']) put('fill-reconciler-'+v+'.json',{lastRunAt:now})
  assert.deepEqual(examine(),[])
  put('leadlag.json',{lastScanAt:now-300000})
  put('fill-reconciler-polymarket-us.json',{lastRunAt:now-900000,completeness:'partial'})
  put('status.json',{at:now/1000,ok:false})
  put('polyus-k15-execution-health.json',{at:now,lastDepthAt:now})
  put('docs/reads.json',{reads:[{id:'ready',due:'2027-01-05'}]})
  fs.writeFileSync(join(dir,'ibkr-lab.json'),Buffer.alloc(1024))
  fs.utimesSync(join(dir,'data/cull-gate/report-20270101.txt'),1,1)
  const flags=examine()
  for(const key of ['leadlag-scan','fills-polymarket-us','fill-error-polymarket-us','backup-failed','k15-pair','reads-due','ibkr-invalid','weekly-cull'])
    assert.ok(flags.includes(key),key)
  assert.ok(!TASK_WATCH.some(([k])=>['lategame-stale','newmarkets-stale'].includes(k)))
  assert.equal(await probeStatus(async()=>({status:401}),now),'protected')
  assert.equal(await probeStatus(async()=>({ok:true,json:async()=>({at:new Date(now).toISOString(),app:{},liveArms:[]})}),now),'ok')
  assert.equal(await probeStatus(async()=>({ok:true,json:async()=>({})}),now),'invalid')
  assert.equal(await probeStatus(async()=>{throw {cause:{code:'ECONNREFUSED'}}},now),'absent')
  assert.ok(shouldReviveStatus('absent',[],0,now))
  for (const args of [['absent',[1],0],['absent',undefined,0],['absent',[],now-5000],['invalid',[],0],['protected',[],0]]) {
    assert.equal(shouldReviveStatus(...args,now),false)
  }
  console.log('Monitoring passed with healthy, stalled, corrupt, retired and duplicate-process cases')
} finally { fs.rmSync(dir,{recursive:true,force:true}) }
