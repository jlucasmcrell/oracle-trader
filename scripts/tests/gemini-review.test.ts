import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { operationsPacket, reviewOperations, REVIEW_MODEL } from '../../src/main/intelligence/operationsReview'
import { NightlyReview } from '../../src/main/intelligence/nightlyReview'

async function test() {
  const dir = mkdtempSync(join(tmpdir(), 'operations-test-'))
  const set = (name: string, value: unknown) => writeFileSync(join(dir,name+'.json'),JSON.stringify(value))
  const original = globalThis.fetch
  // The process exits after this suite, real credentials are never used in the assertions.
  process.env.GEMINI_API_KEY = 'ordinary'
  process.env.OPENROUTER_API_KEY = 'router'
  delete process.env.GEMINI_FREE_API_KEY
  try {
    let count = 0, code = 200, answer: object = {summary:'Two checks need attention.'}
    const at = Date.now()
    set('kalshi-auto',{state:{lastScanAt:at,openTrades:[{pnl:485.81}]},config:{private:'sensitive'}})
    set('leadlag',{lastScanAt:at-300001})
    set('fill-reconciler-kalshi',{lastRunAt:at,lastError:'sensitive error'})
    set('fill-reconciler-polymarket-us',{lastRunAt:at,completeness:'partial'})
    set('polyus-ledger-summary',{at,pnl:{source:'cash-ledger',available:true,realizedPnl:485.81}})
    set('ibkr-lab',{lastScanAt:at,trades:[{memo:'sensitive'}]})
    const p=await operationsPacket(dir, at)
    assert.deepEqual(p,{scanner:'current',leadLagScanner:'stale',kalshiSync:'error',usSync:'error',
      usCashCheck:'current',gatewaySync:'unknown',paperScanner:'current'})
    globalThis.fetch = async (url, options) => {
      count++
      assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
      assert.equal(options?.redirect,'error')
      assert.equal(new Headers(options?.headers).get('Authorization'),'Bearer free-only')
      const body = JSON.parse(options?.body as string)
      assert.equal(body.model,REVIEW_MODEL)
      assert.deepEqual(JSON.parse(body.messages[1].content),p)
      assert.doesNotMatch(String(options?.body),/sensitive|485\.81|free-only|router/)
      return Response.json({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}, {status:code})
    }
    await assert.rejects(reviewOperations(p),/GEMINI_FREE_API_KEY/)
    assert.equal(count,0)
    process.env.GEMINI_FREE_API_KEY = 'free-only'
    const packet = {...p,secret:'sensitive'}
    const logs: any[] = []
    const result = await reviewOperations(packet,row=>logs.push(row))
    assert.equal(logs.length,1)
    assert.equal(logs[0].reportedCostUsd,null)
    assert.deepEqual(result.healthFlags,['leadLagScanner','kalshiSync','usSync','gatewaySync'])
    await assert.rejects(reviewOperations({...p,scanner:'sensitive' as any}),/Invalid operational status/)
    assert.equal(count,1)
    code=429
    await assert.rejects(reviewOperations(packet,()=>{}),/HTTP 429/)
    assert.equal(count,2)
    code=200
    answer={summary:'look good',parameterProposals:[{key:'amountPerTrade',value:100}]}
    await assert.rejects(reviewOperations(packet,()=>{}),/Invalid Gemini/)
    assert.equal(count,3)
    answer={summary:'Review completed.'}
    const review = new NightlyReview(()=>({nightlyReviewEnabled:true,nightlyReviewHourUtc:0}),dir,()=>{})
    await review.runIfDue()
    await review.runIfDue()
    const saved=JSON.parse(readFileSync(join(dir,'reviews/latest.json'),'utf8'))
    assert.equal(count,4)
    assert.equal(saved.summary,'Review completed.')
    assert.deepEqual(saved.applied,[])
    assert.deepEqual(saved.parameterProposals,[])
    assert.equal(saved.model,REVIEW_MODEL)
    console.log('Gemini operations review passed: isolated key, strict payload, no fallback, usage tracking, no changes')
  } finally {
    globalThis.fetch = original
    rmSync(dir,{recursive:true,force:true})
  }
}
test().catch(e=>{console.error(e);process.exitCode=1})
