// Fast score for the Polymarket US 15-minute Bitcoin gap. READ-ONLY, no network.
//
//   node scripts/polyus-k15-markout.mjs [--dir <userData>] [--since 2026-11-12T00:00:00Z]
//
// Method, fixed on 2026-12-22 before any number was computed (docs/PREREGISTERED-polyus-k15-execution.md):
//   Entry    the 60-day test's rule: first gap of 4c after the fee per market and side, 60 s or more to go.
//   Score    PRIMARY: Polymarket US mid 30 seconds later, minus price and fee. Also 10 s and 60 s, and Kalshi's mid.
//   Fills    quote history (2-second records): "every attempt fills" is the ceiling; "only prices that were still
//            there at the next record count, the rest are misses" is the cautious figure.
//            exact timing (the 60-day tape and the 24-hour account): the real quarter-second check, small sample.
//   Fee      9.5 x p(1-p) cents as in the 60-day test; the published 6.95 is shown beside it.
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { REPO } from './lib/repo-root.mjs'
import { HORIZONS, aliveAfter, band, feeCents, findSignals, held, markout } from './lib/k15-markout.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const DIR = arg('--dir', join(process.env.APPDATA ?? '', 'oracle-trader'))
const SINCE = Date.parse(arg('--since', '2026-11-12T00:00:00Z'))
const nyDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const json = (p) => { try { return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) } catch { return null } }

// ---- quote history
const markets = new Map(), times = []
let bad = 0
const quotes = join(DIR, 'polyus-k15-quotes.jsonl')
if (!existsSync(quotes)) { console.error('No quote history at ' + quotes); process.exit(2) }
for await (const line of createInterface({ input: createReadStream(quotes), crlfDelay: Infinity })) {
  if (!line) continue
  let r
  try { r = JSON.parse(line) } catch { bad++; continue }
  const at = Date.parse(r.ts)
  if (!(at >= SINCE) || typeof r.slug !== 'string') continue
  let m = markets.get(r.slug)
  if (!m) markets.set(r.slug, m = { ticker: r.t, rows: [] })
  m.rows.push({ at, ub: r.ub, ua: r.ua, kb: r.kb, ka: r.ka, end: r.end })
  times.push(at)
}
times.sort((a, b) => a - b)
const alive = aliveAfter(times)
const settled = json(join(REPO, 'data', 'polyus-k15', 'results.json')) ?? {}

function history(coefficient) {
  const units = []
  for (const [slug, m] of markets) {
    for (const s of findSignals(m.rows, { coefficient })) {
      const u = { slug, day: nyDay(s.at), held: held(m.rows, s), us: {}, k: {} }
      for (const h of HORIZONS) { u.us[h] = markout(m.rows, s, h, 'us', alive); u.k[h] = markout(m.rows, s, h, 'k', alive) }
      // Check only: where the feed went quiet (usually a market already pinned near $0 or $1), use the last quote.
      u.quiet = markout(m.rows, s, 30, 'us')
      const result = settled[m.ticker]
      if (result) u.final = 100 * (((result === 'yes') === (s.side === 'YES') ? 1 : 0) - s.limit) - s.fee
      units.push(u)
    }
  }
  const scored = (venue, h) => units.filter((u) => u[venue][h] !== null && u.held !== null)
  const out = { attempts: units.length, days: new Set(units.map((u) => u.day)).size, held: units.filter((u) => u.held).length,
    gone: units.filter((u) => u.held === false).length, final: band(units.filter((u) => u.final !== undefined).map((u) => ({ day: u.day, c: u.final }))), scores: {} }
  const all = units.filter((u) => u.quiet !== null && u.held !== null)
  out.quietIncluded = { everyAttemptFills: band(all.map((u) => ({ day: u.day, c: u.quiet }))), heldOnlyPerAttempt: band(all.map((u) => ({ day: u.day, c: u.held ? u.quiet : 0 }))),
    heldPerBuy: band(all.filter((u) => u.held).map((u) => ({ day: u.day, c: u.quiet }))) }
  for (const venue of ['us', 'k']) for (const h of HORIZONS) {
    const s = scored(venue, h)
    out.scores[venue + h] = {
      everyAttemptFills: band(s.map((u) => ({ day: u.day, c: u[venue][h] }))),
      heldOnlyPerAttempt: band(s.map((u) => ({ day: u.day, c: u.held ? u[venue][h] : 0 }))),
      heldPerBuy: band(s.filter((u) => u.held).map((u) => ({ day: u.day, c: u[venue][h] }))),
      gonePerAttempt: band(s.filter((u) => !u.held).map((u) => ({ day: u.day, c: u[venue][h] })))
    }
  }
  return out
}

// ---- exact timing: the 60-day tape's quarter-second check, and the 24-hour account's
function clockValid(clock, at) {
  return clock && Math.abs(clock.offsetMs) <= 10_000 && clock.uncertaintyMs >= 0 && clock.uncertaintyMs <= 80 && clock.checkedAt <= at && at - clock.checkedAt <= 300_020
}
function freshExchange(clock, at, exchange) {
  if (!clockValid(clock, at)) return false
  const lag = at + clock.offsetMs - exchange
  return lag - clock.uncertaintyMs >= -100 && lag + clock.uncertaintyMs <= 1000
}
function observation(a, r, delay) {
  if (!r || !(r.timerMs >= delay && r.timerMs <= delay + 100 && Number.isFinite(r.ageMs) && r.ageMs >= 0 && r.ageMs <= 500 &&
    Math.abs((r.recorded - a.at) - r.timerMs) <= 20 && Math.abs((a.at + delay - r.received) - r.ageMs) <= 20 &&
    freshExchange(r.clock, r.received, r.exchange) && r.bid > 0 && r.bid < r.ask && r.ask < 1 && Number.isFinite(r.size) && r.size >= 0)) return 'unknown'
  const price = a.side === 'YES' ? r.ask : 1 - r.bid
  if (r.size === 0 && price > a.limit + 1e-9) return 'miss'
  if (r.size >= 1 - 1e-9 && price <= a.limit + 1e-9) return 'fill'
  return 'unknown'
}
function exact() {
  const attempts = new Map(), samples = new Map(), outcomes = new Map()
  const tape = join(DIR, 'polyus-k15-execution.jsonl')
  for (const line of existsSync(tape) ? readFileSync(tape, 'utf8').split('\n') : []) {
    if (!line) continue
    let r
    try { r = JSON.parse(line) } catch { continue }
    const key = r.slug + ':' + r.side
    if (r.event === 'attempt' && !attempts.has(key)) attempts.set(key, { source: '60-day', slug: r.slug, side: r.side, at: r.at, limit: r.limit, fee: r.fee })
    else if (r.event === 'sample' && attempts.get(key)?.at === r.at) samples.set(key + ':' + r.delay, r)
    else if (r.event === 'outcome') outcomes.set(r.slug, r.result)
  }
  for (const [key, a] of attempts) for (const d of [100, 250, 500]) a['s' + d] = observation(a, samples.get(key + ':' + d), d)
  for (const a of attempts.values()) a.status = a.s250
  const day = json(join(DIR, 'polyus-btc-day.json'))
  for (const a of day?.attempts ?? []) {
    const key = a.slug + ':' + a.side
    if (attempts.has(key) || !['fill', 'miss', 'unknown'].includes(a.status)) continue
    attempts.set(key, { source: '24-hour', slug: a.slug, side: a.side, at: a.at, limit: a.limit, fee: Math.round(a.fee * 100), status: a.status })
    if (a.result === 0 || a.result === 1) outcomes.set(a.slug, a.result)
  }
  const list = [...attempts.values()].sort((a, b) => a.at - b.at)
  for (const a of list) {
    const rows = markets.get(a.slug)?.rows ?? []
    a.us30 = a.status === 'fill' ? markout(rows, a, 30, 'us', alive) : null
    a.k30 = a.status === 'fill' ? markout(rows, a, 30, 'k', alive) : null
    const result = outcomes.get(a.slug)
    if (a.status === 'fill' && result !== undefined) a.final = 100 * ((result === (a.side === 'YES' ? 1 : 0) ? 1 : 0) - a.limit) - a.fee
  }
  const count = (s) => list.filter((a) => a.status === s).length
  const known = list.filter((a) => a.status === 'miss' || (a.status === 'fill' && a.us30 !== null))
  return { attempts: list.length, fills: count('fill'), misses: count('miss'), unknown: count('unknown'),
    bySource: Object.fromEntries(['60-day', '24-hour'].map((s) => [s, ['fill', 'miss', 'unknown'].map((st) => list.filter((a) => a.source === s && a.status === st).length)])),
    delays: Object.fromEntries([100, 250, 500].map((d) => [d, ['fill', 'miss', 'unknown'].map((st) => list.filter((a) => a['s' + d] === st).length)])),
    perAttempt: band(known.map((a) => ({ day: nyDay(a.at), c: a.status === 'fill' ? a.us30 : 0 }))),
    perBuy: band(list.filter((a) => a.us30 !== null).map((a) => ({ day: nyDay(a.at), c: a.us30 }))),
    perBuyKalshi: band(list.filter((a) => a.k30 !== null).map((a) => ({ day: nyDay(a.at), c: a.k30 }))),
    perBuyFinal: band(list.filter((a) => a.final !== undefined).map((a) => ({ day: nyDay(a.at), c: a.final }))),
    buys: list.filter((a) => a.status === 'fill').map((a) => ({ source: a.source, at: new Date(a.at).toISOString(), side: a.side, limit: a.limit, fee: a.fee, us30: a.us30, k30: a.k30, final: a.final ?? null })) }
}

const result = { at: new Date().toISOString(), since: new Date(SINCE).toISOString(), rows: times.length, markets: markets.size, badLines: bad,
  first: new Date(times[0]).toISOString(), last: new Date(times.at(-1)).toISOString(), primary: 'us30',
  history: { fee095: history(0.095), fee0695: history(0.0695) }, exact: exact() }
const out = join(REPO, 'data', 'polyus-k15-markout')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'results.json'), JSON.stringify(result, null, 1))

const f = (b) => b.mean === null ? 'n/a' : `${b.mean >= 0 ? '+' : ''}${b.mean.toFixed(2)}c` + (b.lo === null ? '' : ` [${b.lo.toFixed(2)}, ${b.hi.toFixed(2)}]`) + ` n=${b.n}/${b.days}d`
console.log(`${result.rows} quote rows, ${result.markets} markets, ${result.first.slice(0, 10)} to ${result.last.slice(0, 16)}Z, ${bad} unreadable lines`)
for (const [name, h] of Object.entries(result.history)) {
  console.log(`\nQUOTE HISTORY, fee ${name === 'fee095' ? '9.5' : '6.95'}: ${h.attempts} attempts on ${h.days} days; price still there at the next record ${h.held}, gone ${h.gone}`)
  console.log(`  held to the final result at the displayed price (old method): ${f(h.final)}`)
  console.log(`  us30 with quiet-feed cases valued at the last quote: every attempt fills ${f(h.quietIncluded.everyAttemptFills)} | held only, per attempt ${f(h.quietIncluded.heldOnlyPerAttempt)} | per held buy ${f(h.quietIncluded.heldPerBuy)}`)
  for (const [key, s] of Object.entries(h.scores))
    console.log(`  ${key.padEnd(5)} every attempt fills ${f(s.everyAttemptFills)} | held only, per attempt ${f(s.heldOnlyPerAttempt)} | per held buy ${f(s.heldPerBuy)} | gone ones ${f(s.gonePerAttempt)}`)
}
const e = result.exact
console.log(`\nEXACT TIMING: ${e.attempts} attempts: ${e.fills} buys, ${e.misses} misses, ${e.unknown} unclear. By source [buy, miss, unclear]: ${JSON.stringify(e.bySource)}`)
console.log(`  60-day tape by delay [buy, miss, unclear]: ${JSON.stringify(e.delays)}`)
console.log(`  30 s later on Polymarket US: per attempt ${f(e.perAttempt)} | per buy ${f(e.perBuy)} | per buy at Kalshi's mid ${f(e.perBuyKalshi)} | per buy at the final result ${f(e.perBuyFinal)}`)
for (const b of e.buys) console.log(`  ${b.source.padEnd(7)} ${b.at.slice(0, 19)}Z ${b.side.padEnd(3)} @${b.limit.toFixed(2)} fee ${b.fee}c  30s: US ${b.us30?.toFixed(1) ?? '-'}c  Kalshi ${b.k30?.toFixed(1) ?? '-'}c  final ${b.final?.toFixed(0) ?? '-'}c`)
