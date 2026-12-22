// Fast score for the Polymarket US 15-minute Bitcoin gap: each buy is valued at the market price a few seconds
// later instead of at the final $1-or-$0 result. That removes most of the luck, so far fewer buys are needed.
// Pure functions; scripts/polyus-k15-markout.mjs does the file reading.

export const HORIZONS = [10, 30, 60]

/** Polymarket US fee in whole cents for one contract at price p, ties to even (same as the execution gate). */
export function feeCents(p, coefficient) {
  const raw = 100 * coefficient * p * (1 - p)
  return raw % 2 === 0.5 ? Math.floor(raw) : Math.round(raw)
}

const twoSided = (r) => r.ub > 0 && r.ub < r.ua && r.ua < 1 && r.kb > 0 && r.kb < r.ka && r.ka < 1
/** What one contract of `side` costs to buy on Polymarket US in this row. */
export const priceFor = (r, side) => (side === 'YES' ? r.ua : 1 - r.ub)
/** What one contract of `side` is worth at a venue's mid in this row. */
export function valueFor(r, side, venue) {
  const mid = venue === 'us' ? (r.ub + r.ua) / 2 : (r.kb + r.ka) / 2
  return side === 'YES' ? mid : 1 - mid
}

/**
 * The 60-day test's entry rule on one market's quote rows ({at, ub, ua, kb, ka, end}, in time order): the first
 * row per side where Kalshi's mid beats the Polymarket US price by `minNet` cents after the fee, with at least
 * `minLeftMs` to go and a price strictly between 2c and 98c.
 */
export function findSignals(rows, { coefficient = 0.095, minNet = 4, minLeftMs = 60_000 } = {}) {
  const out = [], seen = new Set()
  for (let i = 0; i < rows.length && seen.size < 2; i++) {
    const r = rows[i]
    if (!twoSided(r) || r.end - r.at < minLeftMs) continue
    for (const side of ['YES', 'NO']) {
      if (seen.has(side)) continue
      const limit = priceFor(r, side)
      if (!(limit > 0.02 && limit < 0.98)) continue
      const fee = feeCents(limit, coefficient)
      if (100 * (valueFor(r, side, 'k') - limit) - fee < minNet - 1e-9) continue
      seen.add(side)
      out.push({ i, at: r.at, side, limit, fee })
    }
  }
  return out
}

/** The last row at or before time `at`, or null. */
export function rowAt(rows, at) {
  let lo = 0, hi = rows.length - 1, found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].at <= at) { found = mid; lo = mid + 1 } else hi = mid - 1
  }
  return found < 0 ? null : rows[found]
}

/**
 * Was the price still there at the next recorded change (2 seconds or more later)? true: an order would have
 * filled. false: the price moved away at some point before then, so a fast order may or may not have filled.
 * null: nothing was recorded afterwards.
 */
export function held(rows, signal) {
  const next = rows[signal.i + 1]
  return next ? priceFor(next, signal.side) <= signal.limit + 1e-9 : null
}

/**
 * Cents made per contract if the buy is valued at a venue's mid `seconds` later, after the fee. null when the
 * recorder shows no sign of life after that moment (`alive`), so a dead feed never reads as "nothing moved".
 */
export function markout(rows, entry, seconds, venue, alive = () => true) {
  const at = entry.at + seconds * 1000
  if (!alive(at)) return null
  const r = rowAt(rows, at)
  if (!r || !twoSided(r)) return null
  return 100 * (valueFor(r, entry.side, venue) - entry.limit) - entry.fee
}

/** True when some row was recorded in the `withinMs` after `at`. `times` is every row's time, ascending. */
export function aliveAfter(times, withinMs = 30_000) {
  return (at) => {
    let lo = 0, hi = times.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= at) lo = mid + 1; else hi = mid }
    return lo < times.length && times[lo] <= at + withinMs
  }
}

/** Mean of units [{day, c}] with a 95% band whose standard error is clustered by day. */
export function band(units) {
  const n = units.length, days = new Set(units.map((u) => u.day)).size
  if (!n) return { n, days, mean: null, lo: null, hi: null }
  const mean = units.reduce((s, u) => s + u.c, 0) / n
  if (days < 2) return { n, days, mean, lo: null, hi: null }
  const byDay = new Map()
  for (const u of units) byDay.set(u.day, (byDay.get(u.day) ?? 0) + u.c - mean)
  const se = Math.sqrt((days / (days - 1)) * [...byDay.values()].reduce((s, v) => s + v * v, 0)) / n
  return { n, days, mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se }
}
