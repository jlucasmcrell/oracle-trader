// Pure accounting for scripts/leadlag-history.mjs: lead-lag's profit and loss from its first fill, rebuilt from
// Kalshi's own fill records and settled at Kalshi's published results. No file or network access here.
//
// Rules, as first run by hand on 2026-12-20 (the handoff's "Lead-lag from its first trade" section):
//   - A lead-lag fill is any fill on a KX<COIN>15M market. No other arm ever traded them: arms were tagged from
//     2026-10-14, and before that convergence traded the daily KX*D series and the 15-minute shadows placed nothing.
//   - Fill convention in fill-reconciler-kalshi.json.fills.jsonl: "buy YES" = bought YES at price, "sell NO" =
//     bought NO at price. Cost = shares x price + fee; each leg pays $1 a contract if it wins (a scalar settlement
//     pays its settlement value on YES and the rest on NO), so a later buy of the other leg as an exit nets out.
//   - Days are New York days on a fixed UTC-5 offset (no daylight saving), so September days start an hour late.
//     Kept fixed so reruns reproduce the recorded figures.

export const LEADLAG_MARKET = /^KX([A-Z]+)15M-/
export const NY_OFFSET_MS = 5 * 3600e3

/** The periods the handoff reports, by UTC start time. The last one is open-ended. */
export const STRETCHES = [
  { name: 'old PC', from: '2026-08-01T00:00:00Z' },
  { name: 'restart on BEAST', from: '2026-10-14T00:00:00Z' },
  { name: 'entry filters', from: '2026-10-23T00:00:00Z' },
  { name: 'streak sizer', from: '2026-11-22T07:24:00Z' },
]

export const nyDay = (ts) => new Date(ts - NY_OFFSET_MS).toISOString().slice(0, 10)
export const isLeadLag = (f) => LEADLAG_MARKET.test(f.marketId)
export const coinOf = (f) => f.marketId.match(LEADLAG_MARKET)?.[1] ?? null

/** Fills whose side/outcome pair is not one of the two the convention covers. */
export const oddFills = (fills) => fills.filter((f) => !((f.side === 'buy' && f.outcome === 'YES') || (f.side === 'sell' && f.outcome === 'NO')))

export function parseFills(text) {
  const out = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let f
    try { f = JSON.parse(line) } catch { continue }   // a torn last line
    if (f && typeof f.marketId === 'string' && Number.isFinite(f.shares) && Number.isFinite(f.price)) out.push(f)
  }
  return out
}

/** What one YES contract paid, from a Kalshi market object, or null while unsettled. */
export function yesPayout(m) {
  if (m.result === 'yes') return 1
  if (m.result === 'no') return 0
  const v = m.settlement_value_dollars
  if (v !== undefined && v !== null && v !== '' && /finalized|settled/.test(m.status ?? '')) return Number(v)
  return null
}

/** Net dollars on one fill given what YES paid, or null if the market has no result yet. */
export function fillNet(f, yesPays) {
  if (yesPays === undefined || yesPays === null) return null
  const fee = f.fee ?? 0
  const cost = f.shares * f.price + fee
  const paid = f.shares * (f.outcome === 'YES' ? yesPays : 1 - yesPays)
  return { cost, fee, net: paid - cost, win: paid > 0 }
}

/** Every fill priced against the results map: settled rows plus the count and stake of those still open. */
export function settle(fills, results) {
  const rows = []
  let unsettled = 0, unsettledCost = 0
  for (const f of fills) {
    const x = fillNet(f, results[f.marketId])
    if (!x) { unsettled++; unsettledCost += f.shares * f.price + (f.fee ?? 0); continue }
    rows.push({ ts: f.timestamp, day: nyDay(f.timestamp), leadlag: isLeadLag(f), coin: coinOf(f), q: f.shares, order: f.orderId, ...x })
  }
  rows.sort((a, b) => a.ts - b.ts)
  return { rows, unsettled, unsettledCost }
}

export function totals(rows) {
  const t = { fills: rows.length, orders: new Set(rows.map((r) => r.order)).size, contracts: 0, cost: 0, fees: 0, net: 0, won: 0 }
  for (const r of rows) { t.contracts += r.q; t.cost += r.cost; t.fees += r.fee; t.net += r.net; if (r.win) t.won++ }
  t.centsPerContract = t.contracts ? (100 * t.net) / t.contracts : 0
  return t
}

/** Group rows by key(row) into totals, sorted by key. */
export function groupBy(rows, key) {
  const g = new Map()
  for (const r of rows) { const k = key(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r) }
  return [...g].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, rs]) => [k, totals(rs)])
}

export const stretchOf = (ts, stretches = STRETCHES) => {
  let s = stretches[0]
  for (const x of stretches) if (ts >= Date.parse(x.from)) s = x
  return s.name
}

/** Trading days only: the daily mean, its 95% band (days as clusters), winning days, best, worst, deepest fall. */
export function dailyStats(rows) {
  const days = groupBy(rows, (r) => r.day)
  const n = days.length
  let cum = 0, peak = 0, drawdown = 0, bottom = null, best = null, worst = null
  for (const [d, x] of days) {
    cum += x.net
    peak = Math.max(peak, cum)
    if (peak - cum > drawdown) { drawdown = peak - cum; bottom = d }
    if (!best || x.net > best.net) best = { day: d, net: x.net }
    if (!worst || x.net < worst.net) worst = { day: d, net: x.net }
  }
  const mean = n ? cum / n : 0
  const sd = n > 1 ? Math.sqrt(days.reduce((s, [, x]) => s + (x.net - mean) ** 2, 0) / (n - 1)) : 0
  const half = n > 1 ? (1.96 * sd) / Math.sqrt(n) : 0
  return { days: n, winningDays: days.filter(([, x]) => x.net > 0).length, mean, band: [mean - half, mean + half], best, worst, drawdown, bottom }
}

const nextDay = (d) => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)

/** One row per calendar day from the first fill to the last: running totals for lead-lag, the rest, and both. */
export function runningTotals(rows) {
  if (!rows.length) return []
  const byDay = new Map()
  for (const r of rows) {
    const x = byDay.get(r.day) ?? { leadlag: 0, other: 0 }
    x[r.leadlag ? 'leadlag' : 'other'] += r.net
    byDay.set(r.day, x)
  }
  const out = []
  let a = 0, b = 0
  for (let d = rows[0].day, last = rows.at(-1).day; d <= last; d = nextDay(d)) {
    const x = byDay.get(d) ?? { leadlag: 0, other: 0 }
    a += x.leadlag; b += x.other
    out.push({ date: d, leadlag: +a.toFixed(2), other: +b.toFixed(2), actual: +(a + b).toFixed(2) })
  }
  return out
}
