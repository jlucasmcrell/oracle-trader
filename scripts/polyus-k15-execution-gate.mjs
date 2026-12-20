/** Read docs/PREREGISTERED-polyus-k15-execution.md before the one scheduled read. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from './lib/repo-root.mjs'
import { reports } from './lib/polyus-k15-reports.mjs'

const START = Date.parse('2026-12-21T05:00Z'), END = Date.parse('2027-02-19T05:00Z')
const WINDOW = 900_000, DAY = 86400_000
const base = join(process.env.APPDATA, 'oracle-trader')
const tape = join(base, 'polyus-k15-execution.jsonl')
const health = process.argv.includes('--health')
if (!health && Date.now() < END) {
  console.error('SEALED until 2027-02-19 00:00 New York. Only --health is available.')
  process.exit(2)
}
if (health) {
  const file = join(base, 'polyus-k15-execution-health.json')
  console.log(JSON.stringify({ start: new Date(START), end: new Date(END), health: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null }))
  process.exit(0)
}
const events = existsSync(tape) ? readFileSync(tape, 'utf8').split('\n').filter(Boolean) : []
const ci = process.argv.indexOf('--cost-cents')
const cost = ci > 0 && /^\d+$/.test(process.argv[ci + 1]) ? Number(process.argv[ci + 1]) : null
const windowAt = at => at - at % WINDOW
const dayAt = at => Math.floor((at - START) / DAY) // Entire trial falls in EST.
const slugAt = at => {
  const t = new Date(windowAt(at)).toISOString()
  return 'cpc-btc-updown-15m-' + t.slice(0, 10) + '-' + t.slice(11, 16).replace(':', '') + 'z'
}
const key = r => r.slug + ':' + r.side
function clockValid(clock, at) {
  return clock && Math.abs(clock.offsetMs) <= 10_000 && clock.uncertaintyMs >= 0 && clock.uncertaintyMs <= 80 &&
    clock.checkedAt <= at && at - clock.checkedAt <= 300_020
}
function freshExchange(clock, at, exchange) {
  if (!clockValid(clock, at)) return false
  const lag = at + clock.offsetMs - exchange
  return lag - clock.uncertaintyMs >= -100 && lag + clock.uncertaintyMs <= 1000
}
const fee = (p, coefficient) => {
  const raw = 100 * coefficient * p * (1 - p)
  return raw % 2 === .5 ? Math.floor(raw) : Math.round(raw)
}
const incident = message => { throw Error('Invalid K15 tape. ' + message) }
const covered = new Set(), attempts = new Map(), samples = new Map(), official = new Map()
const resolutions = []
for (const line of events) {
  const r = JSON.parse(line)
  if (r.event === 'outcome') { resolutions.push(r); continue }
  if (!(r.at >= START && r.at < END && r.slug === slugAt(r.at))) incident('Window mismatch')
  if (r.event === 'health') {
    if (r.paired === true) covered.add(windowAt(r.at))
    continue
  }
  if (!['YES', 'NO'].includes(r.side)) incident('Invalid side')
  if (r.event === 'attempt') {
    const { k, us, at, limit, side } = r
    const mid = (k.bid + k.ask) / 2
    if (!(k.end === windowAt(at) + WINDOW && k.end - at >= 60_000 && k.ticker.startsWith('KXBTC15M-') &&
      k.bid > 0 && k.bid < k.ask && k.ask < 1 && us.bid > 0 && us.bid < us.ask && us.ask < 1 &&
      [k.at, us.at].every(t => t <= at && at - t <= 500) && freshExchange(us.clock, us.at, us.exchange) &&
      limit > 0.02 && limit < 0.98 && Math.abs(limit - (side === 'YES' ? us.ask : 1 - us.bid)) < 1e-6 &&
      r.fee === fee(limit, 0.095) && 100 * ((side === 'YES' ? mid : 1 - mid) - limit) - r.fee >= 4 - 1e-9)) incident('Ineligible signal')
    // Restarts cannot replace an initial missing or adverse observation.
    if (!attempts.has(key(r))) attempts.set(key(r), r)
  } else if (r.event === 'sample') {
    if (attempts.get(key(r))?.at !== r.at) continue
    const id = key(r) + ':' + r.delay
    if (samples.has(id)) incident('Duplicate observation')
    samples.set(id, r)
  } else incident('Unknown event')
}

const signals = [...attempts.values()]
const ends = new Map(signals.map(a => [a.slug, a.k.end]))
function settle(r) {
  const end = ends.get(r.slug)
  if (!end || ![0, 1].includes(r.result) || !Number.isFinite(r.settled)) return
  if (r.report ? Math.abs(r.settled - end) > 120_000 : !(clockValid(r.clock, r.at) &&
    r.settled >= end && r.settled <= r.at + r.clock.offsetMs - r.clock.uncertaintyMs + 1000 && r.settled <= end + 3600_000)) return
  if (official.has(r.slug) && official.get(r.slug) !== r.result) incident('Conflicting US resolutions for ' + r.slug)
  official.set(r.slug, r.result)
}
for (const r of resolutions) settle(r)
const missing = new Map([...ends].filter(([slug]) => !official.has(slug)))
const dir = join(REPO, 'data', 'polyus-k15-execution', 'reports')
for (const r of await reports(missing, dir, process.argv.includes('--collect'))) settle(r)
const reconciliation = join(base, 'fill-reconciler-polymarket-us.json')
const state = existsSync(reconciliation) ? JSON.parse(readFileSync(reconciliation, 'utf8')) : {}
const reconciled = state.venue === 'polymarket-us' && state.completeness === 'ok' && !state.lastError &&
  state.lastRunAt >= END && state.lastRunAt <= Date.now()
const coveredDays = new Set([...covered].map(dayAt)).size
function observation(a, delay) {
  const r = samples.get(key(a) + ':' + delay)
  if (!r || !(r.timerMs >= delay && r.timerMs <= delay + 100 && Number.isFinite(r.ageMs) && r.ageMs >= 0 && r.ageMs <= 500 &&
    Math.abs((r.recorded - a.at) - r.timerMs) <= 20 && Math.abs((a.at + delay - r.received) - r.ageMs) <= 20 &&
    freshExchange(r.clock, r.received, r.exchange) && r.bid > 0 && r.bid < r.ask && r.ask < 1 &&
    Number.isFinite(r.size) && r.size >= 0)) return 'unknown'
  const price = a.side === 'YES' ? r.ask : 1 - r.bid
  if (r.size === 0 && price > a.limit + 1e-9) return 'miss'
  if (r.size >= 1 - 1e-9 && price <= a.limit + 1e-9) return 'fill'
  return 'unknown'
}
function band(net) {
  const n = net.length
  if (!n || cost === null) return null
  const total = net.reduce((s, c) => s + c, 0) - cost
  const byDay = new Map()
  for (const [i, c] of net.entries()) {
    const d = dayAt(signals[i].at)
    byDay.set(d, (byDay.get(d) ?? 0) + c - cost / n - total / n)
  }
  const g = byDay.size
  if (g < 2) return null
  const delta = 1.96 * Math.sqrt(g / (g - 1) * [...byDay.values()].reduce((s, c) => s + c * c, 0)) / n
  return { days: g, netCents: total, mean: total / n, lo: total / n - delta, hi: total / n + delta }
}

function evaluate(delay, coefficient) {
  const counts = { fill: 0, unknown: 0, miss: 0, unresolved: 0 }
  const pessimistic = [], optimistic = []
  for (const a of signals) {
    const status = observation(a, delay)
    counts[status]++
    const paid = a.limit * 100 + fee(a.limit, coefficient)
    const result = official.get(a.slug)
    if (status === 'fill' && result === undefined) counts.unresolved++
    const revenue = result === (a.side === 'YES' ? 1 : 0) ? 100 : 0
    const net = status === 'miss' ? 0 : revenue - paid
    pessimistic.push(status === 'unknown' ? -paid : net)
    optimistic.push(status === 'unknown' ? 100 - paid : net)
  }
  return { delay, coefficient, ...counts, lowerCase: counts.unresolved ? null : band(pessimistic),
    upperCase: counts.unresolved ? null : band(optimistic) }
}

const primary = evaluate(250, 0.095)
const sufficient = signals.length >= 500 && primary.fill >= 100 && primary.unknown <= signals.length * 0.05 &&
  coveredDays === 60 && covered.size >= 0.9 * (END - START) / WINDOW && primary.lowerCase?.days >= 30
const verdict = !Number.isSafeInteger(cost) || !reconciled || primary.unresolved ? 'PENDING' :
  !sufficient ? 'INCONCLUSIVE' : primary.lowerCase.lo > 0 ? 'PASS' : primary.upperCase.hi < 0 ? 'FAIL' : 'INCONCLUSIVE'
console.log(JSON.stringify({ verdict, attempts: signals.length, pairedWindows: covered.size, coveredDays,
  totalWindows: (END - START) / WINDOW, costCents: cost, reconciled, primary,
  diagnostics: [evaluate(100, 0.095), evaluate(500, 0.095), evaluate(250, 0.0695)] }, null, 2))
if (verdict === 'PENDING') {
  console.error('Requires --cost-cents <incremental total>, post-window complete US reconciliation and independent US results for every primary modeled fill. --collect adds public reports.')
  process.exitCode = 2
}
