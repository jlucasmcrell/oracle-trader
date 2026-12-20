// Lead-lag from its first fill to today, next to every other Kalshi strategy and the account as a whole.
// READ-ONLY on the app's data: it reads the fill reconciler's records and fetches public Kalshi market results.
// The accounting rules are in scripts/lib/leadlag-history.mjs.
//
//   node scripts/leadlag-history.mjs              report, and write the daily running totals
//   node scripts/leadlag-history.mjs --offline    use only results already cached (no network)
//   node scripts/leadlag-history.mjs --dir <app data folder> --out <folder>
//
// Defaults: fills from %APPDATA%\oracle-trader, output and the settlement cache in data/leadlag-history/.
// Writes running-totals.json and running-totals.csv (date, leadlag, other, actual: running dollars per New York day).
// Markets that settled before Kalshi's historical cutoff (2026-10-24) are only served by /historical/markets, so a
// ticker the live endpoint doesn't settle is asked for there. Only settled results are cached.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO } from './lib/repo-root.mjs'
import { dailyStats, groupBy, oddFills, parseFills, runningTotals, settle, stretchOf, totals, yesPayout } from './lib/leadlag-history.mjs'

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt }
const DIR = arg('--dir', join(process.env.APPDATA ?? '', 'oracle-trader'))
const OUT = arg('--out', join(REPO, 'data', 'leadlag-history'))
const OFFLINE = process.argv.includes('--offline')
const API = 'https://api.elections.kalshi.com/trade-api/v2'
const CACHE = join(OUT, 'settlements.json')
const FILLS = join(DIR, 'fill-reconciler-kalshi.json.fills.jsonl')

if (!existsSync(FILLS)) { console.error(`no fill records at ${FILLS} (pass --dir)`); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const fills = parseFills(readFileSync(FILLS, 'utf8'))
const odd = oddFills(fills)
if (odd.length) console.log(`warning: ${odd.length} fills with an unexpected side/outcome pair, e.g. ${JSON.stringify(odd[0])}`)

const results = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failedBatches = 0
if (!OFFLINE) {
  for (const path of ['markets', 'historical/markets']) {
    const need = [...new Set(fills.map((f) => f.marketId))].filter((t) => results[t] === undefined)
    if (need.length) process.stdout.write(`asking /${path} for ${need.length} markets `)
    for (let i = 0; i < need.length; i += 50) {
      const batch = need.slice(i, i + 50)
      let ok = false
      for (let attempt = 0; attempt < 4 && !ok; attempt++) {
        const r = await fetch(`${API}/${path}?limit=100&tickers=${batch.map(encodeURIComponent).join(',')}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
        if (r?.ok) {
          for (const m of (await r.json()).markets ?? []) { const p = yesPayout(m); if (p !== null) results[m.ticker] = p }
          ok = true
        } else await sleep((r?.status === 429 ? 10_000 : 3000) * (attempt + 1))
      }
      if (!ok) failedBatches++
      if (i % 1000 === 0) process.stdout.write('.')
      await sleep(700)
    }
    if (need.length) console.log('')
  }
  writeFileSync(CACHE, JSON.stringify(results))
}

const { rows, unsettled, unsettledCost } = settle(fills, results)
const ll = rows.filter((r) => r.leadlag), other = rows.filter((r) => !r.leadlag)
const usd = (x) => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2)
const line = (t) => `${String(t.fills).padStart(5)} fills ${t.contracts.toFixed(0).padStart(6)} contracts  net ${usd(t.net).padStart(9)}  ${t.centsPerContract.toFixed(2).padStart(6)}c/contract`

console.log(`\n${fills.length} fills read, ${rows.length} settled, ${unsettled} not settled yet (${usd(unsettledCost)} in)${failedBatches ? `, ${failedBatches} result batches failed: rerun` : ''}`)
if (!ll.length) { console.log('no settled lead-lag fills'); process.exit(0) }
const t = totals(ll)
console.log(`\nLEAD-LAG ${ll[0].day} to ${ll.at(-1).day}`)
console.log(`  ${t.fills} fills, ${t.orders} orders, ${t.contracts.toFixed(1)} contracts, ${usd(t.cost)} in, fees ${usd(t.fees)}`)
console.log(`  NET ${usd(t.net)}  (${t.centsPerContract.toFixed(2)}c a contract, ${((100 * t.won) / t.fills).toFixed(1)}% of fills won)`)
const s = dailyStats(ll)
console.log(`  ${s.days} trading days, ${s.winningDays} won; mean ${usd(s.mean)} a day, 95% band ${usd(s.band[0])} to ${usd(s.band[1])}`)
console.log(`  best day ${s.best.day} ${usd(s.best.net)}, worst ${s.worst.day} ${usd(s.worst.net)}, deepest fall ${usd(s.drawdown)} (bottom ${s.bottom})`)
console.log('\n  by stretch:')
const order = new Map()
for (const r of ll) { const k = stretchOf(r.ts); if (!order.has(k)) order.set(k, [r.day, r.day]); order.get(k)[1] = r.day }
for (const [k, x] of groupBy(ll, (r) => stretchOf(r.ts)).sort(([a], [b]) => order.get(a)[0].localeCompare(order.get(b)[0]))) console.log(`    ${`${k}, ${order.get(k).join(' to ')}`.padEnd(42)} ${line(x)}`)
console.log('\n  by month (New York days):')
let run = 0
for (const [k, x] of groupBy(ll, (r) => r.day.slice(0, 7))) { run += x.net; console.log(`    ${k}  ${line(x)}  running ${usd(run)}`) }
console.log('\n  by coin:')
for (const [k, x] of groupBy(ll, (r) => r.coin).sort((a, b) => b[1].net - a[1].net)) console.log(`    ${k.padEnd(5)} ${line(x)}`)

if (other.length) {
  const o = totals(other)
  console.log(`\nEVERYTHING ELSE ON KALSHI ${other[0].day} to ${other.at(-1).day}`)
  console.log(`  ${o.fills} fills, ${o.contracts.toFixed(1)} contracts, ${usd(o.cost)} in, fees ${usd(o.fees)}, NET ${usd(o.net)}`)
}
const curve = runningTotals(rows)
const end = curve.at(-1)
console.log(`\nACCOUNT (both): ${usd(end.actual)} on ${end.date}; lead-lag ${usd(end.leadlag)}, everything else ${usd(end.other)}`)
console.log('(Kalshi only. Polymarket US and interest are not counted.)')

writeFileSync(join(OUT, 'running-totals.json'), JSON.stringify(curve))
writeFileSync(join(OUT, 'running-totals.csv'), 'date,leadlag,other,actual\n' + curve.map((r) => `${r.date},${r.leadlag},${r.other},${r.actual}`).join('\n') + '\n')
console.log(`\nwrote ${curve.length} days to ${join(OUT, 'running-totals.json')} and .csv`)
