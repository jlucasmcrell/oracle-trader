import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { adjustments, costs } from '../lib/profit-inputs.mjs'
import { polyResult, profitReport } from '../lib/profit-report.mjs'

const now = Date.parse('2026-12-20T13:00:00Z')
const stamp = Date.parse('2026-09-05T12:00:00Z')
const cash = {
  at: now - 6 * 3600_000, balance: 37, openPositions: 0, funding: 60,
  pnl: { available: true, source: 'cash-ledger', fills: 509, fees: 0, realizedPnl: -23, openCostBasis: 0, cashDifference: 0 }
}
const statement = {
  through: '2026-12-20', complete: true, currency: 'USD', fills: 509, openPositions: 0,
  funding: [{ id: 'deposit', kind: 'deposit', usd: 41 }, { id: 'withdraw', kind: 'withdrawal', usd: -1 },
    { id: 'credit', kind: 'bonus', usd: 20 }], closingCash: 37, realizedAfterFees: -23
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'oracle-profit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const save = (name, data) => writeFileSync(join(dir, name), Array.isArray(data)
    ? data.map(x => JSON.stringify(x)).join('\n') : JSON.stringify(data))
  const archives = {}
  for (const venue of ['kalshi', 'polymarket-us']) {
    const kalshi = venue === 'kalshi'
    const fills = Array.from({ length: kalshi ? 2 : 509 }, (_, i) => ({
      id: 'fill:' + i, orderId: 'ord' + i, venue, timestamp: stamp + i,
      marketId: (kalshi ? 'KXBTC15M-' : 'poly-') + i, shares: 1, price: .4, outcome: 'YES', side: 'buy', fee: kalshi ? .01 : 0
    }))
    const state = { venue, lastRunAt: now, completeness: 'ok', ingested: fills.length, seenFillIds: fills.map((_, i) => String(i)) }
    const file = 'fill-reconciler-' + venue + '.json'
    save(file, state)
    save(file + '.fills.jsonl', fills)
    archives[venue] = { fills, status: { matchesReconciler: true, overlap: 'ok', lastSuccessAt: now } }
  }
  save('settlements.json', { 'KXBTC15M-0': 1 })
  const usage = { requestId: 'known', timestamp: now, reportedCostUsd: .05 }
  mkdirSync(join(dir, 'model-usage'))
  save('model-usage/2026-12-20.jsonl', [usage, usage, { requestId: 'unknown', timestamp: now, reportedCostUsd: null }])
  const book = { version: 1, expenses: [{ id: 'bill', date: '2026-12-20', category: 'electricity', usd: .07 }] }
  save('ledger.json', book)
  return {
    save, book, poly: archives['polymarket-us'],
    files: { dir, settlements: join(dir, 'settlements.json'), ledger: join(dir, 'ledger.json') }
  }
}

test('unsettled cost kept apart, unknowns exposed, repeated provider rows counted once, absent statement stays null', t => {
  const { files } = fixture(t)
  const r = profitReport(files, now)
  assert.equal(r.kalshi.unsettled, 1)
  assert.equal(r.kalshi.unsettledCost, .4 + .01)
  assert.equal(r.kalshi.settled.net, .59)
  assert.equal(r.expenses.modelCalls, 2)
  assert.equal(r.expenses.unpricedCalls, 1)
  assert.equal(r.expenses.knownUsd, .05 + .07)
  assert.equal(r.combinedKalshiAndPolyRealized.afterKnownExpensesUsd, null)
})

test('reconciled cash ledger supersedes a matching statement exactly once and no venue fee is deducted twice', t => {
  const { files, save, book } = fixture(t)
  save('polyus-ledger-summary.json', cash)
  save('ledger.json', { ...book, polyUsStatement: statement })
  let r = profitReport(files, now)
  assert.equal(r.polymarketUs.selected.source, 'cash-ledger')
  assert.equal(r.combinedKalshiAndPolyRealized.afterKnownExpensesUsd, .59 - 23 - .12)
  assert.equal(r.combinedKalshiAndPolyRealized.afterAllIncrementalExpensesUsd, null)
  save('ledger.json', { ...book, expenseReview: { from: '2026-09-05', through: '2026-12-20', complete: true } })
  r = profitReport(files, now)
  assert.equal(r.combinedKalshiAndPolyRealized.afterAllIncrementalExpensesUsd, .59 - 23 - .12)
})

test('reject stale, pending, partial, old, future, wrong-source or mismatched snapshots', t => {
  const { poly } = fixture(t)
  for (const change of [
    s => { s.at = now - 8 * 3600_000 }, s => { s.at = now + 1 },
    s => { s.pnl.fills-- }, s => { s.pnl.available = false }, s => { s.pnl.source = 'account-cash' },
    s => { s.pnl.cashDifference = .01 }, s => { s.balance++ }, s => { s.pnl.fees++ },
    s => { s.pnl.openCostBasis = 1 }, (_, a) => { a.status.lastSuccessAt -= 16 * 60_000 },
    (_, a) => { a.status.matchesReconciler = false }, (_, a) => { a.status.recentError = true },
    (_, a) => { a.fills.at(-1).timestamp = now }, (_, a) => { a.status.overlap = 'partial' }
  ]) {
    const s = structuredClone(cash), a = structuredClone(poly)
    change(s, a)
    assert.equal(polyResult(a, s, undefined, now).selected, null, String(change))
  }
})

test('open inventory adds cost basis back once for realized P&L', t => {
  const { poly } = fixture(t)
  const s = { ...cash, balance: 35, openPositions: 2, pnl: { ...cash.pnl, openCostBasis: 2 } }
  assert.equal(polyResult(poly, s, undefined, now).selected.netUsd, -23)
})

test('manual cash funding bridge rejects inconsistent arithmetic, conflicting totals, or duplicate transfer IDs', t => {
  const { poly } = fixture(t)
  assert.equal(polyResult(poly, null, statement, now).selected.netUsd, -23)
  assert.throws(() => polyResult(poly, null, { ...statement, closingCash: 35 }, now), /cash/)
  assert.throws(() => polyResult(poly, cash, { ...statement, closingCash: 36, realizedAfterFees: -24 }, now), /conflicts/)
  assert.throws(() => polyResult(poly, null, { ...statement, funding: statement.funding.concat(statement.funding) }, now), /duplicate/)
})

test('duplicates, torn archives, invalid payouts, conflicting usage and unknown expense categories cannot become profit', t => {
  const { files, save, book } = fixture(t)
  save('ledger.json', { ...book, expenses: [...book.expenses, ...book.expenses] })
  assert.throws(() => adjustments(files.ledger), /duplicate/)
  save('ledger.json', { ...book, expenses: [{ ...book.expenses[0], category: 'trading-fees' }] })
  assert.throws(() => adjustments(files.ledger), /expense/)
  save('ledger.json', book)
  save('settlements.json', { 'KXBTC15M-0': 2 })
  assert.throws(() => profitReport(files, now), /settlement/)
  save('model-usage/2026-12-21.jsonl', [{ requestId: 'known', timestamp: now, reportedCostUsd: .06 }])
  assert.throws(() => costs(files.dir, book, '2026-12-20', '2026-12-20'), /Conflicting/)
  writeFileSync(join(files.dir, 'fill-reconciler-kalshi.json.fills.jsonl'), '{')
  assert.throws(() => profitReport(files, now), /Invalid JSON/)
})
