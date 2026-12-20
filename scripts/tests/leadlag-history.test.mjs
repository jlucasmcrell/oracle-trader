// Tests for scripts/lib/leadlag-history.mjs on made-up fills. No files or network.
import assert from 'node:assert/strict'
import { dailyStats, fillNet, groupBy, isLeadLag, nyDay, oddFills, parseFills, runningTotals, settle, stretchOf, totals, yesPayout } from '../lib/leadlag-history.mjs'

let passed = 0
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`) }
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} vs ${b}`)
const T = (iso) => Date.parse(iso)
const fill = (o) => ({ side: 'buy', outcome: 'YES', shares: 1, price: 0.5, fee: 0.0175, orderId: 'o1', timestamp: T('2026-11-01T15:00:00Z'), marketId: 'KXBTC15M-26NOV011015-15', ...o })

test('only KX<COIN>15M markets count as lead-lag', () => {
  assert.equal(isLeadLag(fill()), true)
  assert.equal(isLeadLag(fill({ marketId: 'KXHYPE15M-26NOV011015-15' })), true)
  assert.equal(isLeadLag(fill({ marketId: 'KXBTCD-26NOV0117-T90000' })), false)
  assert.equal(isLeadLag(fill({ marketId: 'KXNFLGAME-26NOV01KCBUF-KC' })), false)
})

test('New York day is a fixed UTC-5 day', () => {
  assert.equal(nyDay(T('2026-12-20T04:59:59Z')), '2026-12-19')
  assert.equal(nyDay(T('2026-12-20T05:00:00Z')), '2026-12-20')
  assert.equal(nyDay(T('2026-09-07T04:30:00Z')), '2026-09-06')   // no daylight saving, on purpose
})

test('yesPayout reads binary results and finalized scalar values only', () => {
  assert.equal(yesPayout({ result: 'yes' }), 1)
  assert.equal(yesPayout({ result: 'no' }), 0)
  assert.equal(yesPayout({ result: '', status: 'finalized', settlement_value_dollars: '0.37' }), 0.37)
  assert.equal(yesPayout({ result: '', status: 'active', settlement_value_dollars: '0.37' }), null)
  assert.equal(yesPayout({ result: '', status: 'finalized', settlement_value_dollars: '' }), null)
  assert.equal(yesPayout({ status: 'open' }), null)
})

test('a winning YES buy pays $1 a contract less price and fee', () => {
  const x = fillNet(fill({ shares: 2, price: 0.4, fee: 0.0336 }), 1)
  close(x.cost, 0.8336); close(x.net, 2 - 0.8336); assert.equal(x.win, true)
})

test('a sell NO is a NO buy: it wins when YES pays 0', () => {
  const f = fill({ side: 'sell', outcome: 'NO', price: 0.3, fee: 0.0147 })
  close(fillNet(f, 0).net, 1 - 0.3147)
  close(fillNet(f, 1).net, -0.3147)
  assert.equal(fillNet(f, 1).win, false)
})

test('buying both legs of one market nets to $1 less what was paid', () => {
  const yes = fill({ price: 0.6, fee: 0 }), no = fill({ side: 'sell', outcome: 'NO', price: 0.3, fee: 0 })
  for (const y of [0, 1, 0.25]) close(fillNet(yes, y).net + fillNet(no, y).net, 1 - 0.9, `yes pays ${y}`)
})

test('unsettled markets are left out and counted', () => {
  const fs = [fill(), fill({ marketId: 'KXETH15M-26NOV011015-15', shares: 3, price: 0.2, fee: 0.01 })]
  const s = settle(fs, { 'KXBTC15M-26NOV011015-15': 1 })
  assert.equal(s.rows.length, 1); assert.equal(s.unsettled, 1); close(s.unsettledCost, 0.61)
  assert.equal(s.rows[0].coin, 'BTC'); assert.equal(s.rows[0].day, '2026-11-01')
})

test('missing fee counts as zero; torn and malformed lines are skipped', () => {
  const text = [JSON.stringify(fill({ fee: undefined })), '{"marketId":', JSON.stringify({ marketId: 'X' }), ''].join('\n')
  const fs = parseFills(text)
  assert.equal(fs.length, 1)
  close(fillNet(fs[0], 1).net, 0.5)
})

test('oddFills flags side/outcome pairs outside the convention', () => {
  assert.equal(oddFills([fill(), fill({ side: 'sell', outcome: 'NO' }), fill({ side: 'sell', outcome: 'YES' })]).length, 1)
})

test('totals count orders once and price cents per contract', () => {
  const { rows } = settle([fill({ orderId: 'a' }), fill({ orderId: 'a' }), fill({ orderId: 'b', outcome: 'NO', side: 'sell' })], { 'KXBTC15M-26NOV011015-15': 1 })
  const t = totals(rows)
  assert.equal(t.fills, 3); assert.equal(t.orders, 2); assert.equal(t.won, 2)
  close(t.net, 2 * 0.4825 - 0.5175); close(t.centsPerContract, (100 * t.net) / 3)
})

test('stretches switch at their start times', () => {
  assert.equal(stretchOf(T('2026-09-07T12:00:00Z')), 'old PC')
  assert.equal(stretchOf(T('2026-10-14T00:00:00Z')), 'restart on BEAST')
  assert.equal(stretchOf(T('2026-11-22T07:23:59Z')), 'entry filters')
  assert.equal(stretchOf(T('2026-11-22T07:24:00Z')), 'streak sizer')
  assert.equal(stretchOf(T('2027-03-01T00:00:00Z')), 'streak sizer')
})

// Three trading days: +1, -2, +0.5 (Nov 1, Nov 2, Nov 4); nothing on Nov 3.
const days = [['2026-11-01T15:00:00Z', 1], ['2026-11-02T15:00:00Z', 0], ['2026-11-04T15:00:00Z', 1]]
const mk = () => {
  const fs = [], res = {}
  days.forEach(([ts, y], i) => { const m = `KXBTC15M-D${i}-15`; res[m] = y; fs.push(fill({ marketId: m, timestamp: T(ts), shares: [2, 4, 1][i], price: 0.5, fee: 0, orderId: String(i) })) })
  fs.push(fill({ marketId: 'KXBTCD-X', timestamp: T('2026-11-03T15:00:00Z'), shares: 10, price: 0.1, fee: 0 }))
  res['KXBTCD-X'] = 0
  return settle(fs, res).rows
}

test('daily stats: mean, band, best, worst and deepest fall', () => {
  const s = dailyStats(mk().filter((r) => r.leadlag))
  assert.equal(s.days, 3); assert.equal(s.winningDays, 2)
  close(s.mean, -0.5 / 3)
  const sd = Math.sqrt(((1 + 0.5 / 3) ** 2 + (-2 + 0.5 / 3) ** 2 + (0.5 + 0.5 / 3) ** 2) / 2)
  close(s.band[1] - s.band[0], (2 * 1.96 * sd) / Math.sqrt(3))
  assert.deepEqual([s.best.day, s.worst.day, s.bottom], ['2026-11-01', '2026-11-02', '2026-11-02'])
  close(s.drawdown, 2)
})

test('running totals fill every calendar day and split lead-lag from the rest', () => {
  const c = runningTotals(mk())
  assert.deepEqual(c.map((r) => r.date), ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'])
  assert.deepEqual(c.map((r) => r.leadlag), [1, -1, -1, -0.5])
  assert.deepEqual(c.map((r) => r.other), [0, 0, -1, -1])
  assert.deepEqual(c.map((r) => r.actual), [1, -1, -2, -1.5])
  assert.deepEqual(runningTotals([]), [])
})

test('groupBy sorts by key', () => {
  assert.deepEqual(groupBy(mk(), (r) => r.day).map(([k]) => k), ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'])
})

console.log(`\n${passed} passed`)
