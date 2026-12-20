// Fixed design in docs/PREREGISTERED-leadlag-size-comparison.md. No live timers or order adapters.
import { createRequire } from 'node:module'
import { coinOf, isLeadLag } from './leadlag-history.mjs'
import { check, nyDate, reconciled, sum } from './profit-inputs.mjs'

export const START = Date.parse('2026-12-21T05:00:00Z')
export const END = Date.parse('2027-03-21T04:00:00Z')
export const DAYS = Array.from({ length: 90 }, (_, i) =>
  new Date(Date.UTC(2026, 11, 21 + i)).toISOString().slice(0, 10))
const inSample = t => t >= START && t < END
const weekend = date => [0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay())
const epsilon = 1e-7
const { kalshiModelFeeDollars, kalshiTakerRate, KALSHI_BALANCE_PRECISION } =
  createRequire(import.meta.url)('../../src/main/util/kalshiFee.ts')

// Consume only recorded liquidity, best price first for equal-millisecond executions.
export function replay(fills, limit, yesPaid) {
  const q = sum(fills, f => f.shares)
  const kept = Math.min(q, limit)
  let remaining = kept, rawFee = 0, premium = 0
  for (const f of [...fills].sort((a, b) => a.timestamp - b.timestamp || a.price - b.price)) {
    if (remaining <= epsilon) break
    const take = Math.min(f.shares, remaining)
    premium += take * f.price
    rawFee += kalshiModelFeeDollars(kalshiTakerRate(), f.price, take)
    remaining -= take
  }
  const fee = q <= limit + epsilon ? sum(fills, f => f.fee)
    : Math.ceil(rawFee / KALSHI_BALANCE_PRECISION - 1e-9) * KALSHI_BALANCE_PRECISION
  const spend = premium + fee
  const payout = fills[0].outcome === 'YES' ? yesPaid : 1 - yesPaid
  return { contracts: kept, fee, spend, net: kept * payout - spend }
}

function matchOrders({ fills, journal, signals, outcomes }) {
  const latest = new Map(), executed = new Map(), observedDates = new Set(), byOrder = new Map()
  for (const j of journal) {
    if (j.venue !== 'kalshi' || !(j.ref === 'leadlag' || isLeadLag(j))) continue
    check(j.clientOrderId && Number.isSafeInteger(j.requestedAt), 'Malformed order journal')
    if (!inSample(j.requestedAt)) continue
    check(j.ref === 'leadlag' && isLeadLag(j) && j.side === 'buy', 'Changed strategy or order convention')
    latest.set(j.clientOrderId, j)
  }
  let rejected = 0
  for (const j of latest.values()) {
    if (j.state === 'rejected') { rejected++; continue }
    check(j.state === 'acknowledged' && j.orderId && !byOrder.has(j.orderId), 'Pending or ambiguous journal entry')
    byOrder.set(j.orderId, { j, fills: [] })
  }
  for (const f of fills) {
    if (!byOrder.has(f.orderId)) {
      check(!inSample(f.timestamp) || (!isLeadLag(f) && f.strategyRef !== 'leadlag'), 'Unmatched venue fill')
      continue
    }
    const order = byOrder.get(f.orderId)
    check(f.marketId === order.j.marketId && f.outcome === order.j.outcome && f.strategyRef === 'leadlag' &&
      f.clientOrderId === order.j.clientOrderId, 'Fill does not match journal attribution')
    order.fills.push(f)
  }
  for (const s of signals) {
    const t = Date.parse(s.ts)
    check(Number.isFinite(t), 'Malformed dislocation timestamp')
    if (!inSample(t)) continue
    observedDates.add(nyDate(t))
    if (s.executed !== true) continue
    check(!executed.has(s.kalshiTicker), 'Multiple executed signals in one market')
    executed.set(s.kalshiTicker, s)
  }
  check(observedDates.size === DAYS.length, 'Missing daily dislocation coverage')
  const pairs = [], seats = new Map()
  for (const { j, fills: group } of byOrder.values()) {
    if (!group.length) continue // An IOC miss consumes no quantity in either arm.
    const signal = executed.get(j.marketId)
    const day = nyDate(j.requestedAt), wk = weekend(day), coin = coinOf(j)
    const q = sum(group, f => f.shares)
    check(signal && Number.isFinite(signal.filledContracts) &&
      Math.abs(q - signal.filledContracts) < epsilon, 'Missing, duplicate, or partial execution record')
    executed.delete(j.marketId)
    check(signal.underlying === coin && ['BTC', 'SOL', 'HYPE', 'ZEC', ...(wk ? ['ETH'] : [])].includes(coin) &&
      signal.suggestedAction === 'BUY_KALSHI_' + j.outcome && signal.clearsFees === true &&
      Number.isFinite(signal.dislocationCents) && signal.dislocationCents >= 6 && signal.dislocationCents < 12 &&
      Number.isFinite(signal.polyAgeMs) && signal.polyAgeMs >= 0 && signal.polyAgeMs <= 5000 &&
      q <= (wk ? 4 : 2) + epsilon,
    'Observed signal or quantity outside registered limits')
    const yes = signal.kalshiPrice
    check(Number.isFinite(yes) && yes > 0 && yes < 1, 'Missing entry quote')
    const limit = j.outcome === 'YES' ? Math.min(.99, +(yes + .01).toFixed(2))
      : 1 - Math.max(.01, +(yes - .01).toFixed(2))
    check(group.every(f => f.price <= limit + epsilon), 'Fill exceeded registered price limit')
    const delay = j.submittedAt - Date.parse(signal.ts)
    check(Number.isFinite(delay) && delay >= 0 && delay <= 2000, 'Signal submission deadline violation')
    const seat = j.marketId.slice(j.marketId.indexOf('-')) + j.outcome
    seats.set(seat, (seats.get(seat) ?? 0) + 1)
    check(seats.get(seat) <= 2, 'Direction concentration limit exceeded')
    const payout = outcomes[j.marketId]
    check(payout === 0 || payout === 1, 'Missing or non-binary settlement')
    const actual = replay(group, Infinity, payout)
    const capped = replay(group, wk ? 2 : 1, payout)
    pairs.push({ day, actual, capped })
  }
  check(!executed.size, 'Execution log has unmatched filled signals')
  return { pairs, acknowledged: byOrder.size, rejected, misses: byOrder.size - pairs.length }
}

// Circular block bootstrap of paired calendar days, including zero-order days and operating charges.
export function interval(values) {
  let seed = 20261220
  const draws = new Float64Array(20_000)
  for (let i = 0; i < draws.length; i++) {
    let total = 0
    for (let start = 0; start < values.length; start += 7) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const at = Math.floor(seed * values.length / 4294967296)
      for (let j = 0; j < 7 && start + j < values.length; j++) total += values[(at + j) % values.length]
    }
    draws[i] = total / values.length
  }
  draws.sort()
  return [draws[Math.floor((draws.length - 1) * .025)], draws[Math.floor((draws.length - 1) * .975)]]
}

function account(pairs, arm, costs) {
  const daily = new Map(DAYS.map(d => [d, -(costs.byDate.get(d) ?? 0)]))
  for (const p of pairs) daily.set(p.day, daily.get(p.day) + p[arm].net)
  const values = [...daily.values()]
  let net = 0, peak = 0, drawdown = 0
  for (const value of values) {
    net += value
    peak = Math.max(peak, net)
    drawdown = Math.max(drawdown, peak - net)
  }
  const ci = interval(values)
  return {
    values,
    summary: {
      contracts: sum(pairs, p => p[arm].contracts), spendIncludingFees: sum(pairs, p => p[arm].spend),
      fees: sum(pairs, p => p[arm].fee), netAfterVenueFees: sum(pairs, p => p[arm].net),
      expenses: costs.summary.knownUsd, netAfterExpenses: net, maxDayEndDrawdown: drawdown,
      dailyMean: net / DAYS.length, dailyMean95: ci,
      verdict: net > 0 && ci[0] > 0 ? 'PASS' : ci[1] < 0 ? 'FAIL' : 'INCONCLUSIVE'
    }
  }
}

export function grade(data, now) {
  check(now >= END, 'Read locked until 2027-03-21 00:00 America/New_York')
  const review = data.review
  check(review?.from === DAYS[0] && review.through === DAYS.at(-1) && review.rulesUnchanged === true &&
    review.coverageComplete === true && review.safetyStopsRespected === true,
  'Missing full-window review, coverage gap, changed rules, or stop override')
  check(data.costs.summary.complete, 'Unconfirmed incremental expenses')
  check(reconciled(data.status, now) && data.status.lastSuccessAt >= END, 'Incomplete, stale or pre-close reconciliation')
  const { pairs, ...counts } = matchOrders(data)
  check(pairs.length >= 1000, 'Fewer than 1,000 settled orders')
  const actual = account(pairs, 'actual', data.costs)
  const capped = account(pairs, 'capped', data.costs)
  const delta = capped.values.map((value, i) => value - actual.values[i])
  const ci = interval(delta)
  const affected = pairs.filter(p => p.actual.contracts - p.capped.contracts > epsilon).length
  return {
    from: DAYS[0], through: DAYS.at(-1), days: DAYS.length, ...counts, settledOrders: pairs.length,
    affected, unit: 'USD', primaryVerdict: actual.summary.verdict, actual: actual.summary,
    cappedPaper: capped.summary,
    cappedMinusActual: {
      net: sum(delta, v => v), dailyMean: sum(delta, v => v) / DAYS.length, dailyMean95: ci,
      comparison: ci[0] > 0 ? 'CAPPED_HIGHER' : ci[1] < 0 ? 'ACTUAL_HIGHER' : 'INCONCLUSIVE'
    },
    action: 'Research result only. No trading or sizing changes.'
  }
}
