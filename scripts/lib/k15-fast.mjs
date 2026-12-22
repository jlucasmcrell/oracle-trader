// Grading for the instant-reaction paper test (docs/PREREGISTERED-polyus-k15-fast.md). Pure functions.

export const FAST_START = Date.parse('2026-12-23T05:00:00Z')
export const FAST_END = FAST_START + 28 * 86_400_000
export const DELAYS = [50, 100, 250, 500]
export const PRIMARY_DELAY = 100, PRIMARY_HORIZON = 10
const WEEK = 7 * 86_400_000

/** Tape lines -> attempts (each with its frames and marks), official outcomes and health rows. */
export function parseTape(lines) {
  const attempts = new Map(), outcomes = new Map(), health = []
  let bad = 0
  for (const line of lines) {
    if (!line) continue
    let r
    try { r = JSON.parse(line) } catch { bad++; continue }
    const key = `${r.slug}:${r.side}:${r.at}`
    if (r.event === 'attempt') { if (!attempts.has(key)) attempts.set(key, { ...r, frames: [], marks: {} }) }
    else if (r.event === 'frame') attempts.get(key)?.frames.push(r)
    else if (r.event === 'mark') { const a = attempts.get(key); if (a && !(r.h in a.marks)) a.marks[r.h] = r }
    else if (r.event === 'outcome') { if (!outcomes.has(r.slug)) outcomes.set(r.slug, r.result) }
    else if (r.event === 'health') health.push(r)
  }
  return { attempts: [...attempts.values()].sort((a, b) => a.at - b.at), outcomes, health, bad }
}

/** The primary population: the first gap per market and side. A restart mid-market can number a later gap 1 again, so the earliest wins. */
export function firstGaps(attempts) {
  const seen = new Set()
  return [...attempts].sort((a, b) => a.at - b.at).filter((a) => {
    const key = a.slug + ':' + a.side
    if (a.n !== 1 || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Would one contract have filled `delay` ms after the gap was seen? The book then is the last update at or before
 * that moment (the book at detection counts as update zero). The next update after it must exist and be usable:
 * that is the proof the feed was alive and nothing was missed. The recorder keeps the first update after its
 * 1.5-second watch for this reason.
 */
export function stateAt(a, delay) {
  const frames = [{ dt: 0, size: a.us?.size }, ...[...a.frames].sort((x, y) => x.dt - y.dt)]
  let last, next
  for (const f of frames) { if (f.dt <= delay) last = f; else { next = f; break } }
  if (!last || last.invalid || !next || next.invalid) return 'unknown'
  if (!Number.isFinite(last.size)) return 'unknown'
  if (last.size >= 1 - 1e-9) return 'fill'
  return last.size === 0 ? 'miss' : 'unknown'
}

/** Cents per contract if the buy is valued at a venue's mid `seconds` later, after the fee; null without a quote. */
export function scoreAt(a, seconds, venue = 'us') {
  const q = a.marks[seconds * 1000]?.[venue]
  if (!q || !(q.bid > 0 && q.bid < q.ask && q.ask < 1)) return null
  const mid = (q.bid + q.ask) / 2
  return 100 * ((a.side === 'YES' ? mid : 1 - mid) - a.limit) - a.fee
}

/** Cents per contract at the official result; null while unknown. */
export function finalScore(a, outcomes) {
  const result = outcomes.get(a.slug)
  if (result !== 0 && result !== 1) return null
  return 100 * ((result === (a.side === 'YES' ? 1 : 0) ? 1 : 0) - a.limit) - a.fee
}

/** Mean of [{day, c}] and a band at z standard errors, clustered by day. */
export function band(units, z = 1.96) {
  const n = units.length, days = new Set(units.map((u) => u.day)).size
  if (!n) return { n, days, mean: null, lo: null, hi: null }
  const mean = units.reduce((s, u) => s + u.c, 0) / n
  if (days < 2) return { n, days, mean, lo: null, hi: null }
  const byDay = new Map()
  for (const u of units) byDay.set(u.day, (byDay.get(u.day) ?? 0) + u.c - mean)
  const se = Math.sqrt((days / (days - 1)) * [...byDay.values()].reduce((s, v) => s + v * v, 0)) / n
  return { n, days, mean, lo: mean - z * se, hi: mean + z * se }
}

/**
 * One cell of the table: attempts graded at a delay and scored by `score(a)`. A miss is worth zero. An unknown
 * fill, or a fill with no score, is left out of the mean and counted.
 */
export function grade(attempts, delay, score, dayOf, z = 1.96) {
  const count = { fill: 0, miss: 0, unknown: 0, unscored: 0 }, units = [], fills = []
  for (const a of attempts) {
    const state = stateAt(a, delay)
    count[state]++
    if (state === 'unknown') continue
    if (state === 'miss') { units.push({ day: dayOf(a.at), c: 0 }); continue }
    const c = score(a)
    if (c === null) { count.unscored++; continue }
    units.push({ day: dayOf(a.at), c })
    fills.push({ day: dayOf(a.at), c })
  }
  return { ...count, attempts: attempts.length, perAttempt: band(units, z), perFill: band(fills, z) }
}

/** Which look this is (0 before December 30, then 1 to 4) and the band it must use. */
export function lookAt(now) {
  const look = Math.max(0, Math.min(4, Math.floor((now - FAST_START) / WEEK)))
  return { look, z: look >= 4 ? 1.96 : 2.576 }
}

/** The registered decision for the primary cell at this look. */
export function verdict(cell, look) {
  if (look < 1) return 'WAIT'
  const leftOut = cell.unknown + cell.unscored
  const enough = cell.attempts >= 150 && cell.fill >= 30 && leftOut <= 0.1 * cell.attempts
  const b = cell.perAttempt
  if (enough && b.lo !== null && b.lo > 0) return 'PASS'
  if (enough && b.hi !== null && b.hi < 0) return 'FAIL'
  return look >= 4 ? 'INCONCLUSIVE' : 'CONTINUE'
}
