import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DAYS, START, END, grade, interval, replay } from '../lib/leadlag-size.mjs'
import { nyDate } from '../lib/profit-inputs.mjs'

const near = (v, expected) => assert.ok(Math.abs(v - expected) < 1e-8, v + ' != ' + expected)
const now = END + 600_000
function fixture(n = 1000, win = 1) {
  const data = {
    fills: [], signals: [], journal: [], outcomes: {},
    status: { lastSuccessAt: now, matchesReconciler: true, overlap: 'ok' },
    review: { from: DAYS[0], through: DAYS.at(-1), rulesUnchanged: true,
      safetyStopsRespected: true, coverageComplete: true },
    costs: { byDate: new Map(), summary: { knownUsd: 0, complete: true } }
  }
  for (let i = 0; i < n; i++) {
    const date = DAYS[i % 90], close = Date.parse(date + 'T16:00:00Z') + Math.floor(i / 90) * 900_000
    const t = close - 10_000, marketId = 'KXBTC15M-' + close
    const size = [0, 6].includes(new Date(date).getUTCDay()) ? 4 : 2
    const identity = { marketId, orderId: 'o' + i, clientOrderId: 'c' + i, venue: 'kalshi', side: 'buy', outcome: 'YES' }
    data.fills.push({ ...identity, id: 'fill:' + i, strategyRef: 'leadlag', price: .5, fee: .0175 * size,
      timestamp: t + 100, shares: size })
    data.signals.push({ ts: new Date(t).toISOString(), kalshiTicker: marketId, underlying: 'BTC',
      executed: true, filledContracts: size, suggestedAction: 'BUY_KALSHI_YES', clearsFees: true,
      kalshiPrice: .5, dislocationCents: 6, polyAgeMs: 500 })
    data.journal.push({ ...identity, ref: 'leadlag', state: 'acknowledged', requestedAt: t + 30, submittedAt: t + 50 })
    data.outcomes[marketId] = win
  }
  return data
}

test('90 Eastern dates span the spring forward and respect both midnight boundaries', () => {
  assert.equal(DAYS.length, 90)
  assert.equal(END - START, 2159 * 3600_000)
  assert.equal(nyDate(START - 1), '2026-12-20')
  assert.equal(nyDate(START), '2026-12-21')
  assert.equal(nyDate(END - 1), '2027-03-20')
  assert.equal(nyDate(END), '2027-03-21')
  assert.throws(() => grade(null, END - 1), /locked/)
})

test('CLI refuses an early read without opening the nonexistent app directory', () => {
  const cli = fileURLToPath(new URL('../leadlag-size-gate.mjs', import.meta.url))
  const before = 'data:text/javascript,Date.now=()=>' + (END - 1)
  const out = spawnSync(process.execPath, ['--import', before, cli, '--dir', cli + '.nonexistent'], { encoding: 'utf8' })
  assert.equal(out.status, 2)
  assert.equal(JSON.parse(out.stdout).verdict, 'LOCKED')
  assert.equal(JSON.parse(out.stdout).reason, undefined)
})

test('CLI grades only synthetic records inside the fixed window, after post-window reconciliation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'oracle-size-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const data = fixture()
  for (const timestamp of [START - 1, END]) {
    const marketId = 'KXBTC15M-' + timestamp
    const identity = { marketId, orderId: 'o' + timestamp, clientOrderId: 'c' + timestamp }
    data.fills.push({ ...data.fills[0], ...identity, id: 'fill:' + timestamp, timestamp })
    data.journal.push({ ...data.journal[0], ...identity, requestedAt: timestamp })
    data.signals.push({ ...data.signals[0], kalshiTicker: marketId, ts: new Date(timestamp).toISOString() })
    // No settlement on purpose. Accidentally selecting either boundary row must prevent a pass.
  }
  const json = (name, content) => writeFileSync(join(dir, name), JSON.stringify(content))
  const lines = (name, rows) => writeFileSync(join(dir, name), rows.map(r => JSON.stringify(r)).join('\n'))
  json('fill-reconciler-kalshi.json', {
    venue: 'kalshi', seenFillIds: data.fills.map(f => f.id.slice(5)), lastRunAt: now,
    ingested: data.fills.length, completeness: 'ok'
  })
  lines('fill-reconciler-kalshi.json.fills.jsonl', data.fills)
  lines('order-journal.jsonl', data.journal)
  lines('leadlag-dislocations.jsonl', data.signals)
  json('outcomes.json', data.outcomes)
  json('adjustments.json', { version: 1, expenses: [], sizeReview: data.review,
    expenseReview: { from: DAYS[0], through: DAYS.at(-1), complete: true } })
  const cli = fileURLToPath(new URL('../leadlag-size-gate.mjs', import.meta.url))
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,Date.now=()=>' + now, cli,
    '--dir', dir, '--ledger', join(dir, 'adjustments.json'), '--settlements', join(dir, 'outcomes.json')], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.primaryVerdict, 'PASS')
  assert.equal(report.settledOrders, 1000)
})

test('fractional NO executions consume only the earliest observed quantity and round the reduced fee once', () => {
  const fills = [{ timestamp: 200, shares: .9, price: .42, outcome: 'NO', fee: .0155 },
    { timestamp: 100, shares: .3, price: .41, outcome: 'NO', fee: .0051 }]
  const r = replay(fills, 1, 0)
  near(r.fee, Math.ceil(700 * (.3 * .41 * .59 + .7 * .42 * .58)) / 10000)
  near(r.net, 1 - .3 * .41 - .7 * .42 - r.fee)
  near(replay(fills, 2, 1).fee, .0206)
  near(replay(fills, 2, 1).contracts, 1.2)
  near(replay([fills[0]], 1, 0).fee, .0155)
})

test('paired day block resampling is deterministic and retains all zero days', () => {
  const values = [9, ...Array(89).fill(0)]
  assert.deepEqual(interval(values), interval(values))
  assert.deepEqual(interval(Array(90).fill(0)), [0, 0])
  assert.equal(interval(values)[0], 0)
})

test('1,000 complete orders with weekday and weekend caps, cancelled attempts, and a single cost charged to each scenario', () => {
  const data = fixture()
  data.journal.push({ ...data.journal[0], clientOrderId: 'miss', orderId: 'miss' },
    { ...data.journal[1], clientOrderId: 'refused', orderId: undefined, state: 'rejected' })
  data.costs.byDate.set(DAYS[0], .25)
  data.costs.summary.knownUsd = .25
  const r = grade(data, now)
  assert.equal(r.primaryVerdict, 'PASS')
  assert.equal(r.cappedPaper.verdict, 'PASS')
  assert.equal(r.affected, 1000)
  assert.equal(r.misses, 1)
  assert.equal(r.rejected, 1)
  assert.equal(r.actual.contracts, r.cappedPaper.contracts * 2)
  assert.equal(r.cappedMinusActual.comparison, 'ACTUAL_HIGHER')
  near(r.cappedMinusActual.net, r.cappedPaper.netAfterExpenses - r.actual.netAfterExpenses)
  near(r.actual.netAfterVenueFees - r.actual.netAfterExpenses, .25)
  near(r.cappedPaper.netAfterVenueFees - r.cappedPaper.netAfterExpenses, .25)
})

test('reduction in losses is insufficient for an absolute profitability pass', () => {
  const r = grade(fixture(1000, 0), now)
  assert.equal(r.primaryVerdict, 'FAIL')
  assert.equal(r.cappedPaper.verdict, 'FAIL')
  assert.equal(r.cappedMinusActual.comparison, 'CAPPED_HIGHER')
  near(r.actual.maxDayEndDrawdown, -r.actual.netAfterExpenses)
})

test('missing orders, safety override, changed rules, stale reconciliation or missing cost review block a verdict', () => {
  assert.throws(() => grade(fixture(999), now), /1,000/)
  for (const change of [
    d => { d.review.rulesUnchanged = false }, d => { d.review.coverageComplete = false },
    d => { d.review.safetyStopsRespected = false }, d => { d.costs.summary.complete = false },
    d => { d.status.lastSuccessAt = END - 1 }, d => { d.status.matchesReconciler = false },
    d => { d.journal[0].state = 'pending' }, d => { d.journal[0].submittedAt += 2300 },
    d => { d.signals[0].filledContracts = .5 }, d => { d.signals[0].polyAgeMs = 5001 },
    d => { d.signals[0].dislocationCents = 12 }, d => { d.signals.pop() }, d => { d.fills[0].price = .52 },
    d => { d.signals.push(d.signals[0]) }, d => { d.fills.pop() },
    d => { delete d.outcomes[d.fills[0].marketId] }, d => { d.fills[0].clientOrderId = 'wrong' }
  ]) {
    const data = fixture()
    change(data)
    assert.throws(() => grade(data, now), String(change))
  }
})
