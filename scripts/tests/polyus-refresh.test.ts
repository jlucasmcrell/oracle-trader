import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { PolymarketUsAdapter } from '../../src/main/venues/polymarketUs'
import { FillReconciler } from '../../src/main/store/fillReconciler'

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'oracle-us-recovery-'))
  try {
    const file = join(dir, 'checkpoint.json')
    const fill = { id: 'one', marketId: 'M', shares: 1, price: 0.40, side: 'buy', outcome: 'YES', timestamp: 1 }
    let release: (value: unknown[]) => void
    const stalled = new Promise<unknown[]>(resolve => { release = resolve })
    let calls = 0, published = 0
    const engine: any = { getExecutionMode: () => 'live', getAdapter: () => ({
      getFills: async () => (++calls === 2 ? stalled : calls === 4 ? [] : [fill])
    }) }
    const rec = new FillReconciler(engine, {recordMany: () => published++} as any, file, 'polymarket-us', () => {}, 15)
    await rec.run()
    await Promise.all([rec.run(), rec.run()])
    assert.match(rec.status().lastError!, /exceeded/)
    assert.equal(calls, 2)
    await rec.run()
    assert.equal(rec.status().lastError, undefined)
    assert.equal(rec.status().runs, 2)
    release!([{ ...fill, id: 'late' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(published, 1)
    assert.equal(readFileSync(file + '.fills.jsonl','utf8').trim().split('\n').length, 1)
    await rec.run()
    assert.match(rec.status().lastError!, /empty activity history/)
    assert.equal(rec.status().runs, 2)

    const us: any = new PolymarketUsAdapter()
    let headerCalls = 0
    us.authHeaders = () => ({ number: ++headerCalls })
    us.api = { get: async (_path: string, make: () => any) => [make().number, make().number] }
    assert.deepEqual(await us.authGet('/test'), [1, 2])
    const report = join(dir,'summary.json')
    us.setLedgerSummaryFile(report)
    us.getAccount = async () => ({balance: 10, userId: 'private-id'})
    us.getPositions = async () => []
    us.activities = async () => [{type:'ACTIVITY_TYPE_ACCOUNT_DEPOSIT', accountBalanceChange:{
      transactionId:'private-transaction',status:'ACCOUNT_BALANCE_CHANGE_STATUS_COMPLETED',amount:{value:'10',currency:'USD'}}}]
    assert.equal((await us.getAccountPnl()).available,true)
    const saved = readFileSync(report,'utf8')
    assert.equal(JSON.parse(saved).funding,10)
    assert.equal(JSON.parse(saved).pnl.source,'cash-ledger')
    assert.doesNotMatch(saved,/private-/)
    us.getAccount = async () => ({balance: 8})
    assert.equal((await us.getAccountPnl()).available,false)
    assert.equal(readFileSync(report,'utf8'),saved)
    const deposit = (await us.activities())[0]
    const close = { marketSlug:'M', side:'POSITION_RESOLUTION_SIDE_NEUTRAL', updateTime:'2026-09-27T09:02:00Z',
      beforePosition:{netPositionDecimal:'-1',cost:{value:'0.9300'},realized:{value:'0'}},
      afterPosition:{netPositionDecimal:'0',realized:{value:'-0.4300'}} }
    us.activities = async () => [deposit, {positionResolution:close}, {trade:{
      id:'1', marketSlug:'M', createTime:'2026-09-27T09:00:00Z', isAggressor:true,
      aggressorExecution:{order:{intent:'ORDER_INTENT_BUY_SHORT'},lastShares:'1',lastPx:{value:'0.07'}}
    }}]
    us.getAccount = async () => ({balance:9.57})
    us.requireAuth = () => {}
    assert.deepEqual(await us.getSettlements(),[])
    const neutral = await us.getAccountPnl()
    assert.ok(neutral.available && Math.abs(neutral.realizedPnl + 0.43) < 1e-6)
    close.afterPosition.realized.value = '-0.42'
    assert.match((await us.getAccountPnl()).unavailableReason, /neutral settlement/)
    close.side = 'UNKNOWN'
    assert.match((await us.getAccountPnl()).unavailableReason, /Unsupported settlement/)
    console.log('US refresh passed: stalled read, late completion, empty page, signing, verified summary and failed replay')
  } finally { rmSync(dir, { recursive:true, force:true }) }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
